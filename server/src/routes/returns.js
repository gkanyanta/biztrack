const router = require('express').Router();
const { authenticate } = require('../middleware/auth');
const { sanitizeString } = require('../middleware/validate');
const { getConsultantPayPeriod } = require('../utils/payPeriod');
const { zra_recordSale, zra_afterSave } = require('../utils/zra');

// Returns: goods coming back from a customer. (mirrored in api/index.js)
//
// A return takes all of an order back, which cancels it, or some of its lines, which come off the
// order so revenue, commission and targets count only what the customer kept. The goods go back
// into the stock they came from when they can be sold again, or into the product's damaged count
// when they cannot. Money given back to the customer is a refund on the order (a negative
// payment), and when the consultant carries the cost a recovery is put on their payslip and
// linked to the return.
//
// The office records returns. The sales supervisor records them too, within RET_WINDOW_DAYS of
// delivery; an older one goes to the office as a request. A consultant asks for one on their own
// order, and it waits as "requested" until the office or the supervisor completes or rejects it.

router.use(authenticate);

const RET_WINDOW_DAYS = 14;
const RET_REASONS = { faulty: 'Faulty', wrong_item: 'Wrong item sent', changed_mind: 'Customer changed their mind', failed_delivery: 'Failed delivery', other: 'Other' };
const RET_CONDITIONS = ['sellable', 'damaged'];
// Who carries the cost unless the person recording the return says otherwise.
const RET_DEFAULT_BEARER = { faulty: 'business', wrong_item: 'business', changed_mind: 'consultant', failed_delivery: 'consultant', other: 'business' };
const RET_RETURNABLE_STATUSES = ['Shipped', 'Delivered'];
const RET_DAMAGED_OUTCOMES = { written_off: 'Damaged stock written off', returned_to_supplier: 'Damaged stock sent back to the supplier' };

const ret_r2 = (n) => Math.round(n * 100) / 100;
const ret_num = (v) => parseFloat(v || 0) || 0;
const ret_isOffice = (user) => user.role === 'admin' || user.role === 'superadmin';
const ret_isSupervisor = (user) => user.role === 'consultant' && !!user.isSupervisor;

const RET_INCLUDE = {
  items: { include: { product: { select: { id: true, name: true, sku: true, variantLabel: true } } } },
  sale: { select: { id: true, orderNumber: true, customerName: true, consultantId: true, status: true, consultant: { select: { id: true, name: true } } } },
  requestedBy: { select: { id: true, name: true } },
  recordedBy: { select: { id: true, name: true } },
  recovery: { select: { id: true, period: true, amount: true } },
};

function ret_view(r) {
  return {
    id: r.id, saleId: r.saleId, kind: r.kind, status: r.status, reason: r.reason, reasonLabel: RET_REASONS[r.reason] || r.reason,
    note: r.note, condition: r.condition, value: ret_num(r.value),
    refundAmount: ret_num(r.refundAmount), refundMethod: r.refundMethod, refundReference: r.refundReference,
    costBearer: r.costBearer, recoveryAmount: ret_num(r.recoveryAmount), returnFare: ret_num(r.returnFare), recovery: r.recovery ? { ...r.recovery, amount: ret_num(r.recovery.amount) } : null,
    rejectionReason: r.rejectionReason, requestedBy: r.requestedBy, recordedBy: r.recordedBy,
    createdAt: r.createdAt, completedAt: r.completedAt,
    order: r.sale ? { id: r.sale.id, orderNumber: r.sale.orderNumber, customerName: r.sale.customerName, status: r.sale.status, consultant: r.sale.consultant } : undefined,
    items: (r.items || []).map(i => ({
      id: i.id, saleItemId: i.saleItemId, productId: i.productId, qty: i.qty, unitPrice: ret_num(i.unitPrice),
      name: [i.product?.name, i.product?.variantLabel].filter(Boolean).join(' - '),
    })),
  };
}

// When the goods reached the customer: the 14-day window counts from here.
const ret_deliveredOn = (sale) => new Date(sale.delivery?.deliveredAt || sale.date);
const ret_withinWindow = (sale) => Date.now() - ret_deliveredOn(sale).getTime() <= RET_WINDOW_DAYS * 864e5;

// What was asked for, checked against the order's lines: [{ saleItem, qty }].
function ret_lines(sale, requested) {
  if (!Array.isArray(requested) || !requested.length) return { error: 'Choose what is coming back' };
  const lines = [];
  for (const r of requested) {
    const item = sale.items.find(i => i.id === r.saleItemId);
    const qty = parseInt(r.qty, 10);
    if (!item) return { error: 'One of the items is not on this order any more' };
    if (!Number.isInteger(qty) || qty <= 0) return { error: 'Quantities must be whole numbers above zero' };
    if (lines.some(l => l.saleItem.id === item.id)) return { error: 'An item is listed twice' };
    if (qty > item.qty) return { error: `Only ${item.qty} of ${item.product?.name || 'that item'} are on the order` };
    lines.push({ saleItem: item, qty });
  }
  return { lines };
}

// The details the person completing a return decides: condition, refund, who carries the cost.
function ret_terms(body, sale, reason, lines) {
  const condition = body.condition;
  if (!RET_CONDITIONS.includes(condition)) return { error: 'Say whether the goods can be sold again or are damaged' };
  const refundAmount = body.refundAmount === undefined || body.refundAmount === '' ? 0 : ret_r2(parseFloat(body.refundAmount));
  if (!Number.isFinite(refundAmount) || refundAmount < 0) return { error: 'The refund must be zero or more' };
  if (refundAmount > ret_r2(ret_num(sale.amountPaid)) + 0.001) return { error: `The customer has paid ${ret_num(sale.amountPaid).toFixed(2)} on this order, so no more than that can be refunded` };
  const value = ret_r2(lines.reduce((s, l) => s + l.qty * ret_num(l.saleItem.unitPrice), 0));
  const full = ret_isFull(sale, lines);
  const ceiling = full ? ret_num(sale.totalPrice) : value;
  if (refundAmount > ceiling + 0.001) return { error: `The refund cannot be more than the ${ceiling.toFixed(2)} the returned goods were sold for` };
  const returnFare = body.returnFare === undefined || body.returnFare === '' || body.returnFare === null ? 0 : ret_r2(parseFloat(body.returnFare));
  if (!Number.isFinite(returnFare) || returnFare < 0) return { error: 'The return fare must be zero or more' };
  const costBearer = body.costBearer || RET_DEFAULT_BEARER[reason];
  if (!['business', 'consultant'].includes(costBearer)) return { error: 'Choose who carries the cost: the business or the consultant' };
  let recoveryAmount = 0;
  if (costBearer === 'consultant') {
    if (!sale.consultantId) return { error: 'This order has no consultant to carry the cost' };
    recoveryAmount = body.recoveryAmount === undefined || body.recoveryAmount === '' ? ret_r2(ret_num(sale.shippingCost) + returnFare) : ret_r2(parseFloat(body.recoveryAmount));
    if (!Number.isFinite(recoveryAmount) || recoveryAmount < 0) return { error: 'The amount for the consultant must be zero or more' };
  }
  return {
    condition, refundAmount, value, full, costBearer, recoveryAmount, returnFare,
    refundMethod: refundAmount > 0 ? (sanitizeString(String(body.refundMethod || ''), 50) || null) : null,
    refundReference: refundAmount > 0 ? (sanitizeString(String(body.refundReference || ''), 100) || null) : null,
  };
}

const ret_isFull = (sale, lines) => sale.items.every(i => lines.some(l => l.saleItem.id === i.id && l.qty === i.qty));

// The pay cycle still open for adjustments: the running one, or the one after the last finalised.
async function ret_openPeriod(tx, companyId) {
  const company = await tx.company.findUnique({ where: { id: companyId }, select: { consultantPayDay: true } });
  let label = getConsultantPayPeriod(new Date(), company?.consultantPayDay || 11).label;
  const last = await tx.payRun.findFirst({ where: { companyId }, orderBy: { period: 'desc' }, select: { period: true } });
  if (last && last.period >= label) {
    const [y, m] = last.period.split('-').map(Number);
    const d = new Date(Date.UTC(y, m, 1));
    label = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  return label;
}

// Goods back into stock: sellable to where they came from, damaged into the product's damaged count.
async function ret_restock(tx, sale, line, condition, companyId) {
  const { saleItem, qty } = line;
  if (condition === 'damaged') {
    await tx.product.update({ where: { id: saleItem.productId }, data: { damagedStock: { increment: qty } } });
    await tx.stockLog.create({ data: { productId: saleItem.productId, change: 0, damagedChange: qty, reason: `Returned damaged (${sale.orderNumber})`, saleId: sale.id, companyId } });
    return;
  }
  // Back where it was taken from. A line with no source named was drawn from the consultant's own
  // stock when they had enough, and from the main store otherwise; the stock log says which.
  let sourceId = saleItem.stockSourceConsultantId || null;
  if (!sourceId && sale.consultantId) {
    const fromConsultant = await tx.stockLog.findFirst({ where: { saleId: sale.id, productId: saleItem.productId, reason: 'Sale (consultant stock)' }, select: { id: true } });
    if (fromConsultant) sourceId = sale.consultantId;
  }
  if (sourceId) {
    await tx.consultantStock.upsert({
      where: { consultantId_productId: { consultantId: sourceId, productId: saleItem.productId } },
      update: { qty: { increment: qty } },
      create: { consultantId: sourceId, productId: saleItem.productId, qty, companyId },
    });
    const consultant = await tx.consultant.findUnique({ where: { id: sourceId }, select: { name: true } });
    await tx.stockLog.create({ data: { productId: saleItem.productId, change: qty, reason: `Returned (${sale.orderNumber}) to ${consultant?.name || 'consultant'}`, saleId: sale.id, companyId } });
    return;
  }
  await tx.product.update({ where: { id: saleItem.productId }, data: { stock: { increment: qty } } });
  await tx.stockLog.create({ data: { productId: saleItem.productId, change: qty, reason: `Returned (${sale.orderNumber})`, saleId: sale.id, companyId } });
}

// Everything a completed return does, inside one transaction. `sale` is read inside it, locked.
async function ret_apply(tx, { sale, lines, terms, reason, user, companyId }) {
  for (const line of lines) await ret_restock(tx, sale, line, terms.condition, companyId);

  let wroteFiscal = false;
  if (terms.full) {
    await tx.sale.update({ where: { id: sale.id }, data: { status: 'Cancelled' } });
    await tx.orderStatusLog.create({ data: { saleId: sale.id, fromStatus: sale.status, toStatus: 'Cancelled', byUserId: user.id, companyId } });
    // An invoiced sale returned in full is cancelled at ZRA with a credit note.
    wroteFiscal = await zra_recordSale(tx, companyId, sale.id);
  } else {
    let itemsTotal = 0;
    for (const item of sale.items) {
      const back = lines.find(l => l.saleItem.id === item.id);
      const keep = item.qty - (back ? back.qty : 0);
      if (keep <= 0) { await tx.saleItem.delete({ where: { id: item.id } }); continue; }
      const lineTotal = ret_r2(keep * ret_num(item.unitPrice));
      itemsTotal += lineTotal;
      if (back) await tx.saleItem.update({ where: { id: item.id }, data: { qty: keep, totalPrice: lineTotal } });
    }
    const shipping = ret_num(sale.shippingCharge);
    const discount = Math.min(ret_num(sale.discount), itemsTotal + shipping);
    await tx.sale.update({ where: { id: sale.id }, data: { totalPrice: ret_r2(itemsTotal + shipping - discount), discount } });
  }

  // The money: a refund is a negative payment on the order, and the payment status follows what
  // is now owed (nothing, for a cancelled order).
  if (terms.refundAmount > 0) {
    await tx.creditPayment.create({ data: {
      saleId: sale.id, amount: -terms.refundAmount, paymentMethod: terms.refundMethod, reference: terms.refundReference,
      notes: `Refund: ${(RET_REASONS[reason] || reason).toLowerCase()}`, companyId,
    } });
  }
  const paid = ret_r2(ret_num(sale.amountPaid) - terms.refundAmount);
  const due = terms.full ? 0 : ret_num((await tx.sale.findUnique({ where: { id: sale.id }, select: { totalPrice: true } })).totalPrice);
  const paymentStatus = paid >= due - 0.001 ? (paid > 0 || due <= 0 ? 'Paid' : 'Unpaid') : paid > 0 ? 'Partial' : 'Unpaid';
  await tx.sale.update({ where: { id: sale.id }, data: { amountPaid: paid, paymentStatus } });

  let recoveryId = null;
  if (terms.costBearer === 'consultant' && terms.recoveryAmount > 0) {
    const recovery = await tx.payAdjustment.create({ data: {
      consultantId: sale.consultantId, staffId: null, period: await ret_openPeriod(tx, companyId), kind: 'recovery',
      amount: terms.recoveryAmount, reason: `Return: ${(RET_REASONS[reason] || reason).toLowerCase()}`, saleId: sale.id, refundable: false, companyId,
    } });
    recoveryId = recovery.id;
  }
  return { wroteFiscal, recoveryId };
}

// The order, read and locked inside the transaction so two returns cannot take the same goods.
async function ret_lockSale(tx, saleId, companyId) {
  await tx.$queryRaw`SELECT id FROM "Sale" WHERE id = ${saleId} FOR UPDATE`;
  return tx.sale.findFirst({ where: { id: saleId, companyId }, include: { items: { include: { product: { select: { name: true } } } }, delivery: { select: { deliveredAt: true } }, fiscalDocuments: { select: { kind: true } } } });
}

function ret_checkSale(sale, lines) {
  if (!RET_RETURNABLE_STATUSES.includes(sale.status)) return `Only shipped or delivered orders can be returned; this one is ${sale.status}. Cancel it instead.`;
  // A partial return changes the order's figures, which a ZRA invoice fixes.
  if (!ret_isFull(sale, lines) && sale.fiscalDocuments.some(d => d.kind === 'invoice')) {
    return 'This order has a ZRA Smart Invoice, so part of it cannot be returned yet. Return all of it (BizTrack sends ZRA a credit note) and record what the customer kept as a new sale.';
  }
  return null;
}

class RetProblem extends Error {}

// ---- routes ----

// Returns to look at: the office and the supervisor see all; a consultant sees their own orders'.
router.get('/', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const where = { companyId };
    if (req.query.status) where.status = String(req.query.status);
    if (req.query.saleId) where.saleId = String(req.query.saleId);
    if (!ret_isOffice(req.user) && !ret_isSupervisor(req.user)) {
      if (req.user.role !== 'consultant') return res.status(403).json({ error: 'Not available for your role' });
      where.sale = { consultantId: req.user.consultantId };
    }
    const rows = await prisma.saleReturn.findMany({ where, include: RET_INCLUDE, orderBy: { createdAt: 'desc' }, take: 200 });
    res.json(rows.map(ret_view));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// Record a return (office, supervisor) or ask for one (consultant).
router.post('/', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const office = ret_isOffice(req.user), supervisor = ret_isSupervisor(req.user);
    if (!office && req.user.role !== 'consultant') return res.status(403).json({ error: 'Not available for your role' });
    const reason = req.body.reason;
    if (!RET_REASONS[reason]) return res.status(400).json({ error: 'Choose why the goods are coming back' });
    const note = sanitizeString(String(req.body.note || '').trim(), 500) || null;
    if (reason === 'other' && !note) return res.status(400).json({ error: 'Say what happened' });

    const result = await prisma.$transaction(async (tx) => {
      const sale = await ret_lockSale(tx, String(req.body.saleId || ''), companyId);
      if (!sale) throw new RetProblem('Order not found');
      if (!office && !supervisor && sale.consultantId !== req.user.consultantId) throw new RetProblem('Order not found');
      const { lines, error } = ret_lines(sale, req.body.items);
      if (error) throw new RetProblem(error);
      const refusal = ret_checkSale(sale, lines);
      if (refusal) throw new RetProblem(refusal);
      const waiting = await tx.saleReturn.count({ where: { saleId: sale.id, status: 'requested' } });
      if (waiting) throw new RetProblem('A return is already waiting on this order. Complete or reject it first.');

      const value = ret_r2(lines.reduce((s, l) => s + l.qty * ret_num(l.saleItem.unitPrice), 0));
      const base = {
        saleId: sale.id, kind: ret_isFull(sale, lines) ? 'full' : 'partial', reason, note, value, companyId,
        requestedById: req.user.id,
        items: { create: lines.map(l => ({ saleItemId: l.saleItem.id, productId: l.saleItem.productId, qty: l.qty, unitPrice: l.saleItem.unitPrice, stockSourceConsultantId: l.saleItem.stockSourceConsultantId })) },
      };

      // The office completes it now; the supervisor too, inside the window. Anyone else asks.
      const completesNow = office || (supervisor && ret_withinWindow(sale));
      if (!completesNow) {
        const condition = RET_CONDITIONS.includes(req.body.condition) ? req.body.condition : 'sellable';
        const r = await tx.saleReturn.create({ data: { ...base, status: 'requested', condition, costBearer: RET_DEFAULT_BEARER[reason] }, include: RET_INCLUDE });
        return { saleReturn: r, requested: true };
      }
      const terms = ret_terms(req.body, sale, reason, lines);
      if (terms.error) throw new RetProblem(terms.error);
      const { wroteFiscal, recoveryId } = await ret_apply(tx, { sale, lines, terms, reason, user: req.user, companyId });
      const r = await tx.saleReturn.create({ data: {
        ...base, status: 'completed', condition: terms.condition, refundAmount: terms.refundAmount, refundMethod: terms.refundMethod,
        refundReference: terms.refundReference, costBearer: terms.costBearer, recoveryAmount: terms.recoveryAmount, returnFare: terms.returnFare, recoveryId,
        recordedById: req.user.id, completedAt: new Date(),
      }, include: RET_INCLUDE });
      return { saleReturn: r, wroteFiscal };
    }, { timeout: 20000 });

    if (result.wroteFiscal) await zra_afterSave(prisma, companyId, result.saleReturn.saleId);
    res.status(201).json({ ...ret_view(result.saleReturn), message: result.requested ? (ret_isSupervisor(req.user) ? `Sent to the office: it is more than ${RET_WINDOW_DAYS} days since delivery` : 'Sent to the office to confirm') : 'Return recorded' });
  } catch (err) {
    if (err instanceof RetProblem) return res.status(400).json({ error: err.message });
    console.error(err); res.status(500).json({ error: 'Something went wrong' });
  }
});

// Complete a requested return: the office, or the supervisor inside the window.
router.post('/:id/complete', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const office = ret_isOffice(req.user), supervisor = ret_isSupervisor(req.user);
    if (!office && !supervisor) return res.status(403).json({ error: 'Only the office or the sales supervisor can complete a return' });

    const result = await prisma.$transaction(async (tx) => {
      const pending = await tx.saleReturn.findFirst({ where: { id: req.params.id, companyId }, include: { items: true } });
      if (!pending) throw new RetProblem('Return not found');
      if (pending.status !== 'requested') throw new RetProblem(`This return is already ${pending.status}`);
      const sale = await ret_lockSale(tx, pending.saleId, companyId);
      if (!office && !ret_withinWindow(sale)) throw new RetProblem(`It is more than ${RET_WINDOW_DAYS} days since delivery, so the office has to complete this return`);
      const { lines, error } = ret_lines(sale, pending.items.map(i => ({ saleItemId: i.saleItemId, qty: i.qty })));
      if (error) throw new RetProblem(`${error}. The order has changed since the return was asked for: reject it and record a new one.`);
      const refusal = ret_checkSale(sale, lines);
      if (refusal) throw new RetProblem(refusal);
      const body = { condition: pending.condition, ...req.body };
      const terms = ret_terms(body, sale, pending.reason, lines);
      if (terms.error) throw new RetProblem(terms.error);
      const { wroteFiscal, recoveryId } = await ret_apply(tx, { sale, lines, terms, reason: pending.reason, user: req.user, companyId });
      const r = await tx.saleReturn.update({ where: { id: pending.id }, data: {
        status: 'completed', kind: terms.full ? 'full' : 'partial', condition: terms.condition, value: terms.value,
        refundAmount: terms.refundAmount, refundMethod: terms.refundMethod, refundReference: terms.refundReference,
        costBearer: terms.costBearer, recoveryAmount: terms.recoveryAmount, returnFare: terms.returnFare, recoveryId, recordedById: req.user.id, completedAt: new Date(),
      }, include: RET_INCLUDE });
      return { saleReturn: r, wroteFiscal };
    }, { timeout: 20000 });

    if (result.wroteFiscal) await zra_afterSave(prisma, companyId, result.saleReturn.saleId);
    res.json(ret_view(result.saleReturn));
  } catch (err) {
    if (err instanceof RetProblem) return res.status(400).json({ error: err.message });
    console.error(err); res.status(500).json({ error: 'Something went wrong' });
  }
});

router.post('/:id/reject', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    if (!ret_isOffice(req.user) && !ret_isSupervisor(req.user)) return res.status(403).json({ error: 'Only the office or the sales supervisor can reject a return' });
    const reason = sanitizeString(String(req.body.reason || '').trim(), 300);
    if (!reason) return res.status(400).json({ error: 'Say why, so the consultant knows' });
    const pending = await prisma.saleReturn.findFirst({ where: { id: req.params.id, companyId } });
    if (!pending) return res.status(404).json({ error: 'Return not found' });
    if (pending.status !== 'requested') return res.status(400).json({ error: `This return is already ${pending.status}` });
    const r = await prisma.saleReturn.update({ where: { id: pending.id }, data: { status: 'rejected', rejectionReason: reason, recordedById: req.user.id, completedAt: new Date() }, include: RET_INCLUDE });
    res.json(ret_view(r));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// Returned goods that cannot be sold, waiting for the office to clear them. Office only.
router.get('/damaged', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    if (!ret_isOffice(req.user)) return res.status(403).json({ error: 'Only the office can see damaged stock' });
    const products = await prisma.product.findMany({
      where: { companyId: req.user.companyId, damagedStock: { gt: 0 } },
      select: { id: true, name: true, sku: true, variantLabel: true, costPrice: true, damagedStock: true }, orderBy: { name: 'asc' },
    });
    res.json(products.map(p => ({ ...p, costPrice: ret_num(p.costPrice), value: ret_r2(ret_num(p.costPrice) * p.damagedStock) })));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// Damaged stock leaves the books: written off, or sent back to the supplier. Office only.
router.post('/damaged/:productId', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    if (!ret_isOffice(req.user)) return res.status(403).json({ error: 'Only the office can clear damaged stock' });
    const outcome = req.body.outcome;
    if (!RET_DAMAGED_OUTCOMES[outcome]) return res.status(400).json({ error: 'Choose written off or sent back to the supplier' });
    const qty = parseInt(req.body.qty, 10);
    if (!Number.isInteger(qty) || qty <= 0) return res.status(400).json({ error: 'Quantity must be a whole number above zero' });
    const note = sanitizeString(String(req.body.note || '').trim(), 200);
    const product = await prisma.$transaction(async (tx) => {
      const p = await tx.product.findFirst({ where: { id: req.params.productId, companyId }, select: { id: true, damagedStock: true } });
      if (!p) throw new RetProblem('Product not found');
      // Conditional, so two clicks cannot take the count below zero.
      const done = await tx.product.updateMany({ where: { id: p.id, damagedStock: { gte: qty } }, data: { damagedStock: { decrement: qty } } });
      if (!done.count) throw new RetProblem(`Only ${p.damagedStock} damaged on hand`);
      await tx.stockLog.create({ data: { productId: p.id, change: 0, damagedChange: -qty, reason: note ? `${RET_DAMAGED_OUTCOMES[outcome]}: ${note}` : RET_DAMAGED_OUTCOMES[outcome], companyId } });
      return tx.product.findUnique({ where: { id: p.id }, select: { id: true, name: true, stock: true, damagedStock: true } });
    });
    res.json(product);
  } catch (err) {
    if (err instanceof RetProblem) return res.status(400).json({ error: err.message });
    console.error(err); res.status(500).json({ error: 'Something went wrong' });
  }
});

module.exports = router;
module.exports.returnsInternals = { RET_REASONS, RET_DEFAULT_BEARER, RET_WINDOW_DAYS };
