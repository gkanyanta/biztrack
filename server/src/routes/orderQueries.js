const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const { sanitizeString } = require('../middleware/validate');

// The office asking a consultant what is happening with an order, usually one still unpaid, and
// the consultant answering. (mirrored in api/index.js)
//
// One thread per order at a time. It is addressed to the order's consultant, and nobody else but
// the office can read or answer it. Its status says whose turn it is: "open" waits on the
// consultant, "answered" waits on the office. The office closes it when it has what it needs, and
// writing on a closed thread opens it again.

const OQ_MAX_MESSAGE = 1000;
const OQ_IS_OFFICE = (user) => user.role === 'admin' || user.role === 'superadmin';

const OQ_INCLUDE = {
  consultant: { select: { id: true, name: true } },
  sale: {
    select: {
      id: true, orderNumber: true, date: true, customerName: true, totalPrice: true, amountPaid: true,
      paymentStatus: true, paymentType: true, status: true, customer: { select: { name: true } },
    },
  },
  messages: { orderBy: { createdAt: 'asc' } },
};

function oq_view(q) {
  const total = parseFloat(q.sale.totalPrice);
  const paid = parseFloat(q.sale.amountPaid);
  const last = q.messages[q.messages.length - 1] || null;
  return {
    id: q.id, status: q.status, saleId: q.saleId, consultant: q.consultant,
    createdAt: q.createdAt, updatedAt: q.updatedAt, closedAt: q.closedAt,
    order: {
      id: q.sale.id, orderNumber: q.sale.orderNumber, date: q.sale.date,
      customerName: q.sale.customerName || q.sale.customer?.name || 'Unknown',
      totalPrice: total, amountPaid: paid, balance: Math.round((total - paid) * 100) / 100,
      paymentStatus: q.sale.paymentStatus, paymentType: q.sale.paymentType, status: q.sale.status,
    },
    messages: q.messages.map(m => ({ id: m.id, authorId: m.authorId, authorName: m.authorName, authorRole: m.authorRole, message: m.message, createdAt: m.createdAt })),
    lastMessage: last ? { authorName: last.authorName, authorRole: last.authorRole, message: last.message, createdAt: last.createdAt } : null,
  };
}

// Who may see a thread: the office, or the consultant it is addressed to. Anyone else is shown
// nothing, as though it did not exist.
function oq_scope(user) {
  if (OQ_IS_OFFICE(user)) return { companyId: user.companyId };
  // The sales supervisor follows up every consultant's queries.
  if (user.role === 'consultant' && user.isSupervisor) return { companyId: user.companyId };
  if (user.role === 'consultant' && user.consultantId) return { companyId: user.companyId, consultantId: user.consultantId };
  return null;
}

// The supervisor's own orders are hers to answer like any consultant's. Everyone else's she only
// follows up, so the two are counted and listed apart: ?scope=mine or ?scope=team.
const OQ_IS_SUPERVISOR = (user) => user.role === 'consultant' && !!user.isSupervisor;
function oq_scopeFilter(user, requested) {
  if (!OQ_IS_SUPERVISOR(user)) return {};
  if (requested === 'mine') return { consultantId: user.consultantId };
  if (requested === 'team') return { consultantId: { not: user.consultantId } };
  return {};
}

function oq_message(body) {
  const text = sanitizeString(String(body?.message || '').trim(), OQ_MAX_MESSAGE);
  return text ? { text } : { error: 'Write a message' };
}

// role: 'admin' for the office, 'consultant' for the consultant the thread is addressed to, and
// 'supervisor' for the sales supervisor writing on a colleague's thread.
async function oq_author(prisma, user, role) {
  const u = await prisma.user.findFirst({ where: { id: user.id, companyId: user.companyId }, select: { name: true, username: true } });
  return { authorId: user.id, authorName: u?.name || u?.username || 'Unknown', authorRole: role || (OQ_IS_OFFICE(user) ? 'admin' : 'consultant') };
}

router.use(authenticate);

// How many threads wait on whoever is asking, for the menu badge and the dashboard alert.
router.get('/summary', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const scope = oq_scope(req.user);
    if (!scope) return res.status(403).json({ error: 'Not available for your role' });
    const tally = async (extra) => {
      const groups = await prisma.orderQuery.groupBy({ by: ['status'], where: { ...scope, ...extra, status: { in: ['open', 'answered'] } }, _count: { _all: true } });
      return (st) => groups.find(g => g.status === st)?._count._all || 0;
    };
    const office = OQ_IS_OFFICE(req.user);
    // A supervisor's own count is only her own orders: the badge and the dashboard alert mean
    // "you have to answer these", which is never true of a colleague's question.
    const count = await tally(oq_scopeFilter(req.user, 'mine'));
    const body = { waitingOnYou: office ? count('answered') : count('open'), waitingOnThem: office ? count('open') : count('answered') };
    if (OQ_IS_SUPERVISOR(req.user)) {
      const team = await tally(oq_scopeFilter(req.user, 'team'));
      body.team = { waitingOnConsultants: team('open'), waitingOnOffice: team('answered') };
    }
    res.json(body);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// status: open | answered | closed | active (open and answered, the default) | all
router.get('/', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const scope = oq_scope(req.user);
    if (!scope) return res.status(403).json({ error: 'Not available for your role' });
    const status = req.query.status || 'active';
    const where = { ...scope, ...oq_scopeFilter(req.user, req.query.scope) };
    if (status === 'active') where.status = { in: ['open', 'answered'] };
    else if (['open', 'answered', 'closed'].includes(status)) where.status = status;
    if (req.query.saleId) where.saleId = String(req.query.saleId);
    const queries = await prisma.orderQuery.findMany({ where, include: OQ_INCLUDE, orderBy: { updatedAt: 'desc' }, take: 200 });
    res.json(queries.map(oq_view));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// The office asks about an order. If the order already has a thread that is not closed, the
// question goes on the end of it rather than starting a second one.
router.post('/', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    // The office asks, and so does the sales supervisor about a colleague's order.
    const supervisor = OQ_IS_SUPERVISOR(req.user);
    if (!OQ_IS_OFFICE(req.user) && !supervisor) return res.status(403).json({ error: 'Only the office or the sales supervisor can raise a query' });
    const companyId = req.user.companyId;
    const msg = oq_message(req.body);
    if (msg.error) return res.status(400).json({ error: msg.error });
    const sale = await prisma.sale.findFirst({ where: { id: String(req.body.saleId || ''), companyId }, select: { id: true, consultantId: true } });
    if (!sale) return res.status(404).json({ error: 'Order not found' });
    if (!sale.consultantId) return res.status(400).json({ error: 'This order has no consultant to ask' });
    if (supervisor && sale.consultantId === req.user.consultantId) return res.status(400).json({ error: 'This is your own order' });
    const author = await oq_author(prisma, req.user, supervisor ? 'supervisor' : undefined);

    const query = await prisma.$transaction(async (tx) => {
      const existing = await tx.orderQuery.findFirst({ where: { companyId, saleId: sale.id, status: { not: 'closed' } } });
      const q = existing
        ? await tx.orderQuery.update({ where: { id: existing.id }, data: { status: 'open' } })
        : await tx.orderQuery.create({ data: { saleId: sale.id, consultantId: sale.consultantId, raisedById: req.user.id, companyId } });
      await tx.orderQueryMessage.create({ data: { queryId: q.id, ...author, message: msg.text } });
      return tx.orderQuery.findUnique({ where: { id: q.id }, include: OQ_INCLUDE });
    });
    res.status(201).json(oq_view(query));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// A reply. From the consultant it hands the turn to the office; from the office, back to the
// consultant, reopening the thread if it had been closed.
router.post('/:id/messages', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const scope = oq_scope(req.user);
    if (!scope) return res.status(403).json({ error: 'Not available for your role' });
    const msg = oq_message(req.body);
    if (msg.error) return res.status(400).json({ error: msg.error });
    const existing = await prisma.orderQuery.findFirst({ where: { id: req.params.id, ...scope } });
    if (!existing) return res.status(404).json({ error: 'Query not found' });
    const office = OQ_IS_OFFICE(req.user);
    if (!office && existing.status === 'closed') return res.status(400).json({ error: 'This query has been closed' });
    // The supervisor following up on a colleague's thread adds to it without taking the turn:
    // it still waits on whoever it waited on, and her message is marked as the supervisor's.
    const followUp = !office && existing.consultantId !== req.user.consultantId;
    const author = await oq_author(prisma, req.user, followUp ? 'supervisor' : undefined);
    const query = await prisma.$transaction(async (tx) => {
      await tx.orderQueryMessage.create({ data: { queryId: existing.id, ...author, message: msg.text } });
      await tx.orderQuery.update({ where: { id: existing.id }, data: followUp ? { updatedAt: new Date() } : { status: office ? 'open' : 'answered', closedAt: null } });
      return tx.orderQuery.findUnique({ where: { id: existing.id }, include: OQ_INCLUDE });
    });
    res.json(oq_view(query));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.post('/:id/close', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    // The supervisor closes queries on colleagues' orders, never one about her own.
    const supervisor = OQ_IS_SUPERVISOR(req.user);
    if (!OQ_IS_OFFICE(req.user) && !supervisor) return res.status(403).json({ error: 'Only the office or the sales supervisor can close a query' });
    const done = await prisma.orderQuery.updateMany({
      where: { id: req.params.id, companyId: req.user.companyId, status: { not: 'closed' }, ...(supervisor && { consultantId: { not: req.user.consultantId } }) },
      data: { status: 'closed', closedAt: new Date() },
    });
    if (!done.count) return res.status(404).json({ error: 'No open query to close' });
    const query = await prisma.orderQuery.findUnique({ where: { id: req.params.id }, include: OQ_INCLUDE });
    res.json(oq_view(query));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

module.exports = router;
