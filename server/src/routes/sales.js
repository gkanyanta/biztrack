const router = require('express').Router();
const { authenticate, requireAdmin } = require('../middleware/auth');
const { validateSale, sanitizeString } = require('../middleware/validate');
const { parsePagination, paginatedResponse } = require('../utils/pagination');
const { zra_recordSale, zra_refuseChange, zra_afterSave, ZRA_DOC_SELECT } = require('../utils/zra');

router.use(authenticate);

const saleInclude = { items: { include: { product: true, stockSourceConsultant: { select: { id: true, name: true } } } }, customer: true, consultant: true,
  // Where the order physically is, so the office can answer "where is it" from the sales list.
  delivery: { select: { id: true, status: true, cashCollected: true, cashRemitted: true, rider: { select: { name: true } } } },
  // ZRA Smart Invoice documents, for companies that have it; an empty list for everyone else.
  fiscalDocuments: { select: ZRA_DOC_SELECT, orderBy: { createdAt: 'asc' } },
  // Enough to label an order returned, or partly returned, in the list.
  returns: { where: { status: { in: ['completed', 'requested'] } }, select: { kind: true, status: true } } };
// The returns shown on an order: what came back, and what it did.
const SALE_RETURNS_INCLUDE = { items: { include: { product: { select: { name: true, variantLabel: true } } } }, requestedBy: { select: { name: true } }, recordedBy: { select: { name: true } } };
const SALE_SORT_FIELDS = { orderNumber: 'orderNumber', customerName: 'customerName', totalPrice: 'totalPrice', status: 'status', paymentStatus: 'paymentStatus', date: 'date' };

// What goods that came back mean for changing an order. A return in full closed the order: its
// goods are back on the shelf or in the damaged count, so it cannot be reopened. Any return keeps
// the order from being deleted, because the return, its refund and its recovery point at it.
async function sale_returnRefusal(prisma, saleId, change) {
  const returns = await prisma.saleReturn.findMany({ where: { saleId, status: { in: ['completed', 'requested'] } }, select: { kind: true, status: true } });
  if (!returns.length) return null;
  if (change.delete) return 'Goods on this order have been returned, so it cannot be deleted.';
  if (change.status !== undefined && returns.some(r => r.kind === 'full' && r.status === 'completed')) return 'This order was returned in full. Record a new sale if the customer wants the goods again.';
  return null;
}

function calcSaleProfit(s) {
  const cogs = (s.items || []).reduce((sum, i) => sum + (parseFloat(i.costPrice) * i.qty), 0);
  // totalPrice already has the delivery charge added and the discount taken off.
  return parseFloat(s.totalPrice) - cogs - parseFloat(s.shippingCost);
}

// ---- Stock source helpers ----
// Deduct stock for a single sale item, respecting explicit stockSourceConsultantId.
// Falls back to legacy heuristic (try sale.consultantId then main) for items with no explicit source.
// Throws { status, message } on insufficient stock.
async function deductStockForItem(prisma, item, sale, companyId) {
  const sourceId = item.stockSourceConsultantId;

  if (sourceId) {
    const cStock = await prisma.consultantStock.findUnique({
      where: { consultantId_productId: { consultantId: sourceId, productId: item.productId } }
    });
    if (!cStock || cStock.qty < item.qty) {
      const consultant = await prisma.consultant.findUnique({ where: { id: sourceId }, select: { name: true } });
      const err = new Error(`${consultant?.name || 'Consultant'} has ${cStock?.qty || 0} units; ${item.qty} needed`);
      err.status = 400;
      throw err;
    }
    await prisma.consultantStock.update({
      where: { consultantId_productId: { consultantId: sourceId, productId: item.productId } },
      data: { qty: { decrement: item.qty } }
    });
    const consultant = await prisma.consultant.findUnique({ where: { id: sourceId }, select: { name: true } });
    await prisma.stockLog.create({
      data: { productId: item.productId, change: -item.qty, reason: `Sale (from ${consultant?.name || 'consultant'})`, saleId: sale.id, companyId }
    });
    return;
  }

  // Legacy fallback (items with no explicit source): try sale's consultant first if present.
  if (sale.consultantId) {
    const cStock = await prisma.consultantStock.findUnique({
      where: { consultantId_productId: { consultantId: sale.consultantId, productId: item.productId } }
    });
    if (cStock && cStock.qty >= item.qty) {
      await prisma.consultantStock.update({
        where: { consultantId_productId: { consultantId: sale.consultantId, productId: item.productId } },
        data: { qty: { decrement: item.qty } }
      });
      await prisma.stockLog.create({
        data: { productId: item.productId, change: -item.qty, reason: 'Sale (consultant stock)', saleId: sale.id, companyId }
      });
      return;
    }
  }

  await prisma.product.update({ where: { id: item.productId }, data: { stock: { decrement: item.qty } } });
  await prisma.stockLog.create({
    data: { productId: item.productId, change: -item.qty, reason: 'Sale (from Main)', saleId: sale.id, companyId }
  });
}

// Refund stock for a single sale item back to the original source.
// Explicit source wins; else mirror the deduction heuristic (sale's consultant if set, else main).
async function refundStockForItem(prisma, item, sale, companyId, reason) {
  const sourceId = item.stockSourceConsultantId || sale.consultantId || null;
  if (sourceId) {
    await prisma.consultantStock.upsert({
      where: { consultantId_productId: { consultantId: sourceId, productId: item.productId } },
      update: { qty: { increment: item.qty } },
      create: { consultantId: sourceId, productId: item.productId, qty: item.qty, companyId }
    });
    const consultant = await prisma.consultant.findUnique({ where: { id: sourceId }, select: { name: true } });
    await prisma.stockLog.create({
      data: { productId: item.productId, change: item.qty, reason: `${reason} (to ${consultant?.name || 'consultant'})`, saleId: sale.id, companyId }
    });
    return;
  }
  await prisma.product.update({ where: { id: item.productId }, data: { stock: { increment: item.qty } } });
  await prisma.stockLog.create({
    data: { productId: item.productId, change: item.qty, reason, saleId: sale.id, companyId }
  });
}

// Whether an edit would change what a ZRA invoice says: the lines, the discount, the delivery
// charge, or the day of the sale. Anything else (notes, payment, contact details) can change.
function saleDay(d) {
  const day = new Date(d);
  return [day.toISOString().slice(0, 10), day.toLocaleDateString('en-CA', { timeZone: 'Africa/Lusaka' })];
}
function changesInvoiceFigures(existing, raw, newSaleItems) {
  const money = (v) => Math.round((parseFloat(v) || 0) * 100);
  if (raw.discount !== undefined && money(raw.discount) !== money(existing.discount)) return true;
  if (raw.shippingCharge !== undefined && money(raw.shippingCharge) !== money(existing.shippingCharge)) return true;
  if (raw.date && !saleDay(existing.date).includes(String(raw.date).slice(0, 10))) return true;
  if (newSaleItems) {
    const lines = (items) => items.map(i => `${i.productId}|${i.qty}|${money(i.unitPrice)}`).sort().join(',');
    if (lines(existing.items) !== lines(newSaleItems)) return true;
  }
  return false;
}

// ---- WHAT A CONSULTANT MAY SEE ----
// A consultant reads their own orders. The sales supervisor reads the whole team's, to follow
// them up; writes stay with the order's own consultant and the office, apart from the two
// logged supervisor actions further down. Cost prices never leave for any consultant.
// (mirrored in api/index.js and server/src/routes/sales.js)
function sale_stripCosts(user, sale) {
  if (user.role !== 'consultant' || !sale) return sale;
  return {
    ...sale,
    // The seller's name only: a consultant's pay terms are nobody else's business.
    ...(sale.consultant && { consultant: { id: sale.consultant.id, name: sale.consultant.name } }),
    items: (sale.items || []).map(({ costPrice, ...item }) => {
      if (!item.product) return item;
      const { costPrice: _c, supplier: _s, ...product } = item.product;
      return { ...item, product };
    }),
  };
}

// ---- SUPERVISOR ACTIONS ON A TEAM MEMBER'S ORDER ----
// Correcting the customer's details, and moving an order to another consultant (which moves
// the commission with it). Both only before the order goes out, both open to the office too,
// and both logged with who did it. Nothing here touches what was charged or paid.
const SALE_DETAIL_FIELDS = { customerName: 'Name', customerPhone: 'Phone', customerCity: 'City', deliveryAddress: 'Address', notes: 'Notes' };
const SALE_OPEN_STATUSES = ['Pending', 'Confirmed'];
const sale_canSupervise = (user) => user.role === 'admin' || (user.role === 'consultant' && !!user.isSupervisor);

async function sale_changeDetails(prisma, user, saleId, body) {
  if (!sale_canSupervise(user)) return { status: 403, error: 'Only the office or the sales supervisor can do this' };
  const sale = await prisma.sale.findFirst({ where: { id: saleId, companyId: user.companyId } });
  if (!sale) return { status: 404, error: 'Sale not found' };
  if (!SALE_OPEN_STATUSES.includes(sale.status)) return { status: 400, error: 'This order has already gone out. Ask the office to change it.' };
  const data = {};
  const changes = [];
  for (const [field, label] of Object.entries(SALE_DETAIL_FIELDS)) {
    if (body[field] === undefined) continue;
    const value = sanitizeString(String(body[field] ?? '').trim(), 500) || null;
    if ((sale[field] || null) === value) continue;
    data[field] = value;
    changes.push(`${label}: ${sale[field] || '(blank)'} → ${value || '(blank)'}`);
  }
  if (!changes.length) return { status: 400, error: 'Nothing has changed' };
  const updated = await prisma.$transaction(async (tx) => {
    await tx.saleChangeLog.create({ data: { saleId: sale.id, change: 'details', detail: changes.join('; '), byUserId: user.id, companyId: user.companyId } });
    return tx.sale.update({ where: { id: sale.id }, data, select: { id: true, orderNumber: true, customerName: true, customerPhone: true, customerCity: true, deliveryAddress: true, notes: true } });
  });
  return { status: 200, body: updated };
}

async function sale_reassign(prisma, user, saleId, body) {
  if (!sale_canSupervise(user)) return { status: 403, error: 'Only the office or the sales supervisor can do this' };
  const sale = await prisma.sale.findFirst({
    where: { id: saleId, companyId: user.companyId },
    include: { items: { select: { stockSourceConsultantId: true } }, consultant: { select: { id: true, name: true } } },
  });
  if (!sale) return { status: 404, error: 'Sale not found' };
  if (!SALE_OPEN_STATUSES.includes(sale.status)) return { status: 400, error: 'This order has already gone out. Ask the office to move it.' };
  const target = await prisma.consultant.findFirst({
    where: { id: String(body.consultantId || ''), companyId: user.companyId, isActive: true, isStockLocation: false },
    select: { id: true, name: true },
  });
  if (!target) return { status: 400, error: 'Choose an active consultant' };
  if (target.id === sale.consultantId) return { status: 400, error: `This order is already ${target.name}'s` };
  // Goods taken from the consultant's own stock stay with that consultant's order.
  if (sale.consultantId && sale.items.some(i => i.stockSourceConsultantId === sale.consultantId)) {
    return { status: 400, error: `Part of this order comes out of ${sale.consultant.name}'s own stock, so it stays with them. Ask the office.` };
  }
  await prisma.$transaction(async (tx) => {
    await tx.saleChangeLog.create({
      data: { saleId: sale.id, change: 'reassigned', detail: `${sale.consultant?.name || 'No consultant'} → ${target.name}`, byUserId: user.id, companyId: user.companyId },
    });
    await tx.sale.update({ where: { id: sale.id }, data: { consultantId: target.id } });
  });
  return { status: 200, body: { id: sale.id, orderNumber: sale.orderNumber, consultant: target } };
}

const sale_changeLogsOf = (prisma, saleId) => prisma.saleChangeLog.findMany({
  where: { saleId }, orderBy: { createdAt: 'desc' }, include: { byUser: { select: { name: true } } },
});

// Consultants can only select their own stock or Main (null). Admins can select any.
function normalizeItemStockSource(item, user) {
  let src = item.stockSourceConsultantId || null;
  if (user.role === 'consultant' && src && src !== user.consultantId) {
    const err = new Error('Consultants can only sell from their own stock or request Main fulfillment');
    err.status = 403;
    throw err;
  }
  return src;
}

// ---- NEW ORDER NOTIFICATIONS (must be before /:id routes) ----
// Lightweight poll target for the admin bell icon — only online-store orders, admin-only.
router.get('/notifications/new', requireAdmin, async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const since = req.query.since ? new Date(req.query.since) : new Date(0);
    const where = { companyId, source: 'Online Store', createdAt: { gt: since } };
    const [count, orders] = await Promise.all([
      prisma.sale.count({ where }),
      prisma.sale.findMany({ where, select: { id: true, orderNumber: true, customerName: true, totalPrice: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 10 }),
    ]);
    res.json({ count, orders });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// ---- CREDIT SUMMARY (must be before /:id routes) ----
router.get('/credit/summary', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const saleWhere = { companyId, paymentType: 'Credit', paymentStatus: { not: 'Paid' } };
    if (req.user.role === 'consultant' && !req.user.isSupervisor) saleWhere.consultantId = req.user.consultantId;
    const creditSales = await prisma.sale.findMany({ where: saleWhere, include: { customer: true } });
    const now = new Date();
    let totalOutstanding = 0, overdueCount = 0, overdueAmount = 0;
    const debtorMap = {};
    creditSales.forEach(s => {
      const balance = parseFloat(s.totalPrice) - parseFloat(s.amountPaid);
      totalOutstanding += balance;
      const isOverdue = s.creditDueDate && new Date(s.creditDueDate) < now;
      if (isOverdue) { overdueCount++; overdueAmount += balance; }
      const key = s.customerId || s.customerName || 'Unknown';
      if (!debtorMap[key]) debtorMap[key] = { customerId: s.customerId, customerName: s.customerName || s.customer?.name || 'Unknown', customerPhone: s.customerPhone || s.customer?.phone, whatsapp: s.customer?.whatsapp, totalOwed: 0, salesCount: 0, oldestDueDate: null };
      debtorMap[key].totalOwed += balance;
      debtorMap[key].salesCount++;
      if (s.creditDueDate && (!debtorMap[key].oldestDueDate || new Date(s.creditDueDate) < new Date(debtorMap[key].oldestDueDate))) debtorMap[key].oldestDueDate = s.creditDueDate;
    });
    const topDebtors = Object.values(debtorMap).sort((a, b) => b.totalOwed - a.totalOwed);
    const paymentWhere = { companyId };
    if (req.user.role === 'consultant' && !req.user.isSupervisor) paymentWhere.sale = { consultantId: req.user.consultantId };
    const recentPayments = await prisma.creditPayment.findMany({ where: paymentWhere, orderBy: { createdAt: 'desc' }, take: 10, include: { sale: { select: { orderNumber: true, customerName: true } } } });
    res.json({ totalOutstanding, overdueCount, overdueAmount, topDebtors, recentPayments });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// ---- SALES REPORT (day/week/month, must be before /:id routes) ----
// Date-range snapshot of orders with payment position, built for consultants to generate
// their own report and for admins to review any consultant's (or everyone's) period.
// The period shape (day/week/month) is entirely a client-side concern — this endpoint just
// takes an inclusive from/to range, so a "day" report is simply from === to.
router.get('/reports/daily', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const today = new Date().toISOString().slice(0, 10);
    const from = req.query.from || req.query.date || today;
    const to = req.query.to || from;
    const rangeStart = new Date(from + 'T00:00:00.000Z');
    const rangeEnd = new Date(to + 'T23:59:59.999Z');

    const where = { companyId, date: { gte: rangeStart, lte: rangeEnd }, status: { not: 'Cancelled' } };
    if (req.user.role === 'consultant' && !req.user.isSupervisor) where.consultantId = req.user.consultantId;
    else if (req.query.consultantId) where.consultantId = req.query.consultantId;

    const sales = await prisma.sale.findMany({
      where,
      include: {
        items: { include: { product: { select: { name: true } } } },
        consultant: { select: { id: true, name: true } },
        customer: { select: { name: true, phone: true } },
        paymentNotes: { orderBy: { createdAt: 'desc' } },
        _count: { select: { paymentNotes: true } },
        // The latest query thread on the order, so the report can say whose turn it is.
        queries: { orderBy: { updatedAt: 'desc' }, take: 1, select: { id: true, status: true } },
      },
      orderBy: { date: 'asc' },
    });

    let totalRevenue = 0, paidCount = 0, paidAmount = 0, partialCount = 0, partialOutstanding = 0, unpaidCount = 0, unpaidAmount = 0;
    const orders = sales.map(s => {
      const total = parseFloat(s.totalPrice);
      const amountPaid = parseFloat(s.amountPaid);
      totalRevenue += total;
      if (s.paymentStatus === 'Paid') { paidCount++; paidAmount += total; }
      else if (s.paymentStatus === 'Partial') { partialCount++; partialOutstanding += (total - amountPaid); }
      else { unpaidCount++; unpaidAmount += total; }
      return {
        id: s.id, orderNumber: s.orderNumber, date: s.date,
        customerName: s.customerName || s.customer?.name || 'Unknown', customerPhone: s.customerPhone || s.customer?.phone || null,
        items: s.items.map(i => ({ name: i.product?.name || 'Product', qty: i.qty })),
        totalPrice: total, amountPaid, balance: total - amountPaid,
        paymentType: s.paymentType, paymentStatus: s.paymentStatus,
        consultant: s.consultant, latestNote: s.paymentNotes[0]?.note || null, notesCount: s._count.paymentNotes,
        notes: s.paymentNotes.map(n => ({ note: n.note, createdAt: n.createdAt })), query: s.queries[0] || null,
      };
    });

    let consultantInfo = null;
    if (where.consultantId) {
      const c = await prisma.consultant.findFirst({ where: { id: where.consultantId, companyId }, select: { id: true, name: true } });
      consultantInfo = c || null;
    }

    res.json({
      from, to, consultant: consultantInfo, orders,
      summary: {
        totalOrders: orders.length, totalRevenue,
        paidCount, paidAmount, partialCount, partialOutstanding, unpaidCount, unpaidAmount,
        totalOutstanding: partialOutstanding + unpaidAmount,
      },
    });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.get('/', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const { status, paymentStatus, paymentType, from, to, customerId, consultantId, search, creditOverdue, sortBy, sortDir } = req.query;
    const where = { companyId };
    if (status) where.status = status;
    if (paymentStatus) where.paymentStatus = paymentStatus;
    if (paymentType) where.paymentType = paymentType;
    if (customerId) where.customerId = customerId;
    if (consultantId) where.consultantId = consultantId;
    // Consultants only see their own sales
    if (req.user.role === 'consultant' && !req.user.isSupervisor) where.consultantId = req.user.consultantId;
    if (creditOverdue === 'true') { where.paymentType = 'Credit'; where.paymentStatus = { not: 'Paid' }; where.creditDueDate = { lt: new Date() }; }
    if (from || to) { where.date = {}; if (from) where.date.gte = new Date(from); if (to) where.date.lte = new Date(to + 'T23:59:59.999Z'); }
    if (search) { where.OR = [{ orderNumber: { contains: search, mode: 'insensitive' } }, { customerName: { contains: search, mode: 'insensitive' } }, { customerPhone: { contains: search, mode: 'insensitive' } }]; }

    const pagination = parsePagination(req.query);
    if (!pagination) {
      const sales = await prisma.sale.findMany({ where, include: saleInclude, orderBy: { createdAt: 'desc' } });
      return res.json(sales.map(x => sale_stripCosts(req.user, x)));
    }

    // Profit isn't a DB column (it's the order total less item COGS and the rider's fare), so it can't be
    // pushed into orderBy. Compute it for the whole filtered set once, then slice the requested page.
    if (sortBy === 'profit' && req.user.role !== 'consultant') {
      const all = await prisma.sale.findMany({ where, include: saleInclude, orderBy: { createdAt: 'desc' } });
      all.sort((a, b) => (sortDir === 'asc' ? -1 : 1) * (calcSaleProfit(b) - calcSaleProfit(a)));
      const page = all.slice(pagination.skip, pagination.skip + pagination.take);
      return res.json(paginatedResponse(page.map(x => sale_stripCosts(req.user, x)), all.length, pagination));
    }

    const orderBy = { [SALE_SORT_FIELDS[sortBy] || 'createdAt']: sortDir === 'asc' ? 'asc' : 'desc' };
    const [total, sales] = await Promise.all([
      prisma.sale.count({ where }),
      prisma.sale.findMany({ where, include: saleInclude, orderBy, skip: pagination.skip, take: pagination.take }),
    ]);
    res.json(paginatedResponse(sales.map(x => sale_stripCosts(req.user, x)), total, pagination));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.get('/:id', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const where = { id: req.params.id, companyId };
    if (req.user.role === 'consultant' && !req.user.isSupervisor) where.consultantId = req.user.consultantId;
    const sale = await prisma.sale.findFirst({ where, include: { ...saleInclude, statusHistory: { orderBy: { createdAt: 'desc' } }, creditPayments: { orderBy: { createdAt: 'desc' } }, debtReminders: { orderBy: { sentAt: 'desc' } }, paymentNotes: { orderBy: { createdAt: 'desc' } }, delivery: { include: { rider: { select: { name: true, phone: true } } } }, returns: { orderBy: { createdAt: 'desc' }, include: SALE_RETURNS_INCLUDE } } });
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    // Strip cost-exposing fields for consultants
    if (req.user.role === 'consultant') {
      sale.items = (sale.items || []).map(({ costPrice, ...rest }) => rest);
    }
    sale.changeLogs = await sale_changeLogsOf(prisma, sale.id);
    res.json(sale_stripCosts(req.user, sale));
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.post('/', validateSale, async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const data = req.body;
    // Consultants can only create sales attributed to themselves
    if (req.user.role === 'consultant') data.consultantId = req.user.consultantId;
    const items = data.items;

    // Validate products
    const productIds = items.map(i => i.productId);
    const products = await prisma.product.findMany({ where: { id: { in: productIds }, companyId } });
    const productMap = {};
    products.forEach(p => { productMap[p.id] = p; });
    for (const item of items) {
      if (!productMap[item.productId]) return res.status(400).json({ error: `Product not found: ${item.productId}` });
    }

    // Order number
    const lastSale = await prisma.sale.findFirst({ where: { companyId }, orderBy: { createdAt: 'desc' } });
    let nextNum = 1;
    if (lastSale) { const match = lastSale.orderNumber.match(/ORD-(\d+)/); if (match) nextNum = parseInt(match[1]) + 1; }
    const orderNumber = `ORD-${String(nextNum).padStart(4, '0')}`;

    // Customer
    let customerId = data.customerId;
    if (!customerId && data.customerName) {
      let customer = null;
      if (data.customerPhone) customer = await prisma.customer.findFirst({ where: { phone: data.customerPhone, companyId } });
      if (!customer) customer = await prisma.customer.create({ data: { name: data.customerName, phone: data.customerPhone || null, city: data.customerCity || null, source: data.source || null, companyId } });
      customerId = customer.id;
    }

    // Shipping
    let shippingCost = parseFloat(data.shippingCost) || 0;
    if (data.customerCity && !data.shippingCost) {
      const rate = await prisma.shippingRate.findFirst({ where: { city: data.customerCity, companyId } });
      if (rate) shippingCost = parseFloat(rate.rate);
    }

    // Calculate items totals
    let saleItems;
    try {
      saleItems = items.map(item => {
        const product = productMap[item.productId];
        const unitPrice = parseFloat(item.unitPrice) || parseFloat(product.sellingPrice);
        const qty = parseInt(item.qty);
        const stockSourceConsultantId = normalizeItemStockSource(item, req.user);
        return { productId: item.productId, qty, unitPrice, costPrice: parseFloat(product.costPrice), totalPrice: qty * unitPrice, serialNumber: item.serialNumber || null, stockSourceConsultantId };
      });
    } catch (e) {
      return res.status(e.status || 400).json({ error: e.message });
    }
    // An order whose goods are still in the warehouse cannot be recorded as already gone: nobody
    // has picked it yet. It has to pass through Confirmed so the warehouse sees it, packs it, and
    // a rider takes it out — which is the only way the status history means anything, and the
    // reason 279 of last month's orders never reached the person meant to prepare them.
    // Items sold from a consultant's own carried stock are exempt: the seller already has them.
    const requestedStatus = data.status || 'Pending';
    const fulfilment = data.fulfilment === 'collection' ? 'collection' : 'delivery';
    // A collection is carried away from the counter, so it is genuinely finished on the spot and
    // the rule below does not apply to it. Only something that still has to travel does.
    if (fulfilment === 'delivery' && ['Shipped', 'Delivered'].includes(requestedStatus) && saleItems.some(i => !i.stockSourceConsultantId)) {
      return res.status(400).json({
        error: `This order has items coming from the warehouse, so it cannot be recorded as ${requestedStatus} straight away. `
             + 'Save it as Confirmed — the warehouse marks it packed, and it becomes Delivered when the rider drops it off.',
      });
    }

    const itemsTotal = saleItems.reduce((sum, i) => sum + i.totalPrice, 0);
    const discount = parseFloat(data.discount) || 0;
    const shippingCharge = parseFloat(data.shippingCharge) || 0;
    const totalPrice = itemsTotal + shippingCharge - discount;

    // Payment
    const paymentType = data.paymentType || 'Cash';
    let amountPaid = parseFloat(data.amountPaid) || 0;
    if (paymentType === 'Cash' && (data.paymentStatus === 'Paid' || !data.paymentStatus)) amountPaid = totalPrice;
    let paymentStatus = data.paymentStatus || 'Unpaid';
    if (paymentType === 'Credit') {
      if (amountPaid >= totalPrice) paymentStatus = 'Paid';
      else if (amountPaid > 0) paymentStatus = 'Partial';
      else paymentStatus = 'Unpaid';
    }

    try {
      const sale = await prisma.$transaction(async (tx) => {
        const created = await tx.sale.create({
          data: {
            orderNumber, date: data.date ? new Date(data.date) : new Date(),
            totalPrice, shippingCost, shippingCharge, discount,
            status: requestedStatus, fulfilment, recordedById: req.user.id, paymentStatus, paymentMethod: data.paymentMethod || null, source: data.source || null,
            paymentType, amountPaid, creditDueDate: data.creditDueDate ? new Date(data.creditDueDate) : null, creditNotes: data.creditNotes || null,
            consultantId: data.consultantId || null,
            customerId, customerName: data.customerName || null, customerPhone: data.customerPhone || null, customerCity: data.customerCity || null,
            deliveryAddress: data.deliveryAddress || null, notes: data.notes || null, companyId,
            items: { create: saleItems },
          },
          include: saleInclude,
        });
        if (['Confirmed', 'Shipped', 'Delivered'].includes(created.status)) {
          for (const item of created.items) {
            await deductStockForItem(tx, item, created, companyId);
          }
        }
        await tx.orderStatusLog.create({ data: { saleId: created.id, fromStatus: 'New', toStatus: created.status, byUserId: req.user.id, companyId } });
        const recorded = await zra_recordSale(tx, companyId, created.id);
        return recorded ? { ...created, recorded } : created;
      }, { timeout: 20000 });
      // The sale is saved whatever ZRA says; this only adds the receipt details when it answers.
      if (sale.recorded) {
        await zra_afterSave(prisma, companyId, sale.id);
        return res.status(201).json(await prisma.sale.findUnique({ where: { id: sale.id }, include: saleInclude }));
      }
      res.status(201).json(sale);
    } catch (e) {
      console.error(e);
      return res.status(e.status || 500).json({ error: e.message || 'Something went wrong' });
    }
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.put('/:id', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const raw = req.body;
    const where = { id: req.params.id, companyId };
    if (req.user.role === 'consultant') where.consultantId = req.user.consultantId;
    const existing = await prisma.sale.findFirst({ where, include: { items: true } });
    if (!existing) return res.status(404).json({ error: 'Not found' });
    // Consultants can't reassign a sale to another consultant
    if (req.user.role === 'consultant') raw.consultantId = req.user.consultantId;

    const data = {
      ...(raw.shippingCost !== undefined && { shippingCost: parseFloat(raw.shippingCost) || 0 }),
      ...(raw.shippingCharge !== undefined && { shippingCharge: parseFloat(raw.shippingCharge) || 0 }),
      ...(raw.discount !== undefined && { discount: parseFloat(raw.discount) || 0 }),
      ...(raw.date && { date: new Date(raw.date) }),
      ...(raw.paymentMethod !== undefined && { paymentMethod: raw.paymentMethod || null }),
      ...(raw.paymentStatus && { paymentStatus: raw.paymentStatus }),
      ...(raw.source !== undefined && { source: raw.source || null }),
      ...(raw.customerName !== undefined && { customerName: raw.customerName || null }),
      ...(raw.customerPhone !== undefined && { customerPhone: raw.customerPhone || null }),
      ...(raw.customerCity !== undefined && { customerCity: raw.customerCity || null }),
      ...(raw.deliveryAddress !== undefined && { deliveryAddress: raw.deliveryAddress || null }),
      ...(raw.notes !== undefined && { notes: raw.notes || null }),
      ...(raw.paymentType !== undefined && { paymentType: raw.paymentType }),
      ...(raw.creditDueDate !== undefined && { creditDueDate: raw.creditDueDate ? new Date(raw.creditDueDate) : null }),
      ...(raw.creditNotes !== undefined && { creditNotes: raw.creditNotes || null }),
      ...(raw.consultantId !== undefined && { consultantId: raw.consultantId || null }),
    };

    // Build new items (no DB writes yet — we want to validate before touching anything).
    let newSaleItems = null;
    if (raw.items && raw.items.length) {
      const products = await prisma.product.findMany({ where: { id: { in: raw.items.map(i => i.productId) }, companyId } });
      const productMap = {};
      products.forEach(p => { productMap[p.id] = p; });

      try {
        newSaleItems = raw.items.map(item => {
          const product = productMap[item.productId];
          if (!product) { const err = new Error(`Product not found: ${item.productId}`); err.status = 400; throw err; }
          const unitPrice = parseFloat(item.unitPrice) || parseFloat(product.sellingPrice);
          const qty = parseInt(item.qty);
          const stockSourceConsultantId = normalizeItemStockSource(item, req.user);
          return { saleId: req.params.id, productId: item.productId, qty, unitPrice, costPrice: parseFloat(product.costPrice), totalPrice: qty * unitPrice, serialNumber: item.serialNumber || null, stockSourceConsultantId };
        });
      } catch (e) {
        return res.status(e.status || 400).json({ error: e.message });
      }

      const itemsTotal = newSaleItems.reduce((sum, i) => sum + i.totalPrice, 0);
      const discount = data.discount !== undefined ? data.discount : parseFloat(existing.discount);
      const shippingCharge = data.shippingCharge !== undefined ? data.shippingCharge : parseFloat(existing.shippingCharge);
      data.totalPrice = itemsTotal + shippingCharge - discount;
    }

    if (changesInvoiceFigures(existing, raw, newSaleItems)) {
      const refusal = await zra_refuseChange(prisma, companyId, existing.id, { figures: true });
      if (refusal) return res.status(409).json({ error: refusal });
    }

    // Recalculate payment when paymentType changes
    if (raw.paymentType !== undefined) {
      const saleTotal = data.totalPrice || parseFloat(existing.totalPrice);
      if (raw.paymentType === 'Credit') {
        const deposit = raw.amountPaid !== undefined ? parseFloat(raw.amountPaid) || 0 : 0;
        data.amountPaid = deposit;
        if (deposit >= saleTotal) data.paymentStatus = 'Paid';
        else if (deposit > 0) data.paymentStatus = 'Partial';
        else data.paymentStatus = 'Unpaid';
      } else if (raw.paymentType === 'Cash') {
        // Honour the status the user picked (same rule as create): only Paid
        // or a missing status means the full total was collected.
        const status = raw.paymentStatus || 'Paid';
        data.paymentStatus = status;
        if (status === 'Paid') data.amountPaid = (data.totalPrice || parseFloat(existing.totalPrice));
        else if (status === 'Unpaid') data.amountPaid = 0;
        else data.amountPaid = parseFloat(raw.amountPaid) || 0;
      }
    } else if (raw.amountPaid !== undefined && existing.paymentType === 'Credit') {
      const deposit = parseFloat(raw.amountPaid) || 0;
      const saleTotal = data.totalPrice || parseFloat(existing.totalPrice);
      data.amountPaid = deposit;
      if (deposit >= saleTotal) data.paymentStatus = 'Paid';
      else if (deposit > 0) data.paymentStatus = 'Partial';
      else data.paymentStatus = 'Unpaid';
    }

    const deductStatuses = ['Confirmed', 'Shipped', 'Delivered'];
    const wasDeducted = deductStatuses.includes(existing.status);

    try {
      const sale = await prisma.$transaction(async (tx) => {
        if (newSaleItems) {
          // If the sale was already deducted, refund old items to their original sources first.
          if (wasDeducted) {
            for (const oldItem of existing.items) {
              await refundStockForItem(tx, oldItem, existing, companyId, 'Edit Revert');
            }
          }
          await tx.saleItem.deleteMany({ where: { saleId: req.params.id } });
          await tx.saleItem.createMany({ data: newSaleItems });
          // If still in a deducted state, re-deduct from the new sources.
          if (wasDeducted) {
            const saleCtx = { id: req.params.id, consultantId: data.consultantId !== undefined ? data.consultantId : existing.consultantId };
            for (const newItem of newSaleItems) {
              await deductStockForItem(tx, newItem, saleCtx, companyId);
            }
          }
        }
        return tx.sale.update({ where: { id: req.params.id }, data, include: saleInclude });
      }, { timeout: 20000 });
      res.json(sale);
    } catch (e) {
      console.error(e);
      return res.status(e.status || 500).json({ error: e.message || 'Something went wrong' });
    }
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.put('/:id/status', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const { status } = req.body;
    const where = { id: req.params.id, companyId };
    if (req.user.role === 'consultant') where.consultantId = req.user.consultantId;
    const sale = await prisma.sale.findFirst({ where, include: { items: true } });
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    const oldStatus = sale.status;
    if (status !== oldStatus) {
      const refusal = await zra_refuseChange(prisma, companyId, sale.id, { status }) || await sale_returnRefusal(prisma, sale.id, { status });
      if (refusal) return res.status(409).json({ error: refusal });
    }
    const stockDeductStatuses = ['Confirmed', 'Shipped', 'Delivered'];
    const wasDeducted = stockDeductStatuses.includes(oldStatus);
    const shouldDeduct = stockDeductStatuses.includes(status);

    try {
      const updated = await prisma.$transaction(async (tx) => {
        if (!wasDeducted && shouldDeduct) {
          for (const item of sale.items) {
            await deductStockForItem(tx, item, sale, companyId);
          }
        } else if (wasDeducted && !shouldDeduct) {
          const reason = status === 'Cancelled' ? 'Cancelled Order' : 'Status Revert';
          for (const item of sale.items) {
            await refundStockForItem(tx, item, sale, companyId, reason);
          }
        }
        const result = await tx.sale.update({ where: { id: req.params.id }, data: { status }, include: { ...saleInclude, statusHistory: { orderBy: { createdAt: 'desc' } } } });
        await tx.orderStatusLog.create({ data: { saleId: sale.id, fromStatus: oldStatus, toStatus: status, byUserId: req.user.id, companyId } });
        const recorded = await zra_recordSale(tx, companyId, sale.id);
        return recorded ? { ...result, recorded } : result;
      }, { timeout: 20000 });
      if (updated.recorded) {
        await zra_afterSave(prisma, companyId, sale.id);
        return res.json(await prisma.sale.findUnique({ where: { id: sale.id }, include: { ...saleInclude, statusHistory: { orderBy: { createdAt: 'desc' } } } }));
      }
      res.json(updated);
    } catch (e) {
      console.error(e);
      return res.status(e.status || 500).json({ error: e.message || 'Something went wrong' });
    }
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// Quick binary Paid/Unpaid toggle for Cash-type orders, so admins/consultants don't have
// to open the full edit form just to flip payment status. Credit sales stay out of this —
// they're paid down incrementally via the Credit Tracker's CreditPayment ledger instead,
// and blindly toggling would corrupt that ledger's amountPaid tracking. A note can be
// logged independently of (or alongside) a status change — it's a running activity trail,
// not a field that gets overwritten each time.
router.put('/:id/payment', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const { paymentStatus, note } = req.body;
    if (paymentStatus !== undefined && !['Paid', 'Unpaid'].includes(paymentStatus)) {
      return res.status(400).json({ error: 'Payment status must be Paid or Unpaid' });
    }
    const trimmedNote = typeof note === 'string' ? note.trim() : '';
    if (paymentStatus === undefined && !trimmedNote) {
      return res.status(400).json({ error: 'Provide a payment status change, a note, or both' });
    }
    const where = { id: req.params.id, companyId };
    if (req.user.role === 'consultant') where.consultantId = req.user.consultantId;
    const sale = await prisma.sale.findFirst({ where });
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    if (paymentStatus !== undefined && sale.paymentType === 'Credit') {
      return res.status(400).json({ error: 'Credit sales are paid down via the Credit Tracker, not this toggle' });
    }

    await prisma.$transaction(async (tx) => {
      if (paymentStatus !== undefined) {
        await tx.sale.update({
          where: { id: sale.id },
          data: { paymentStatus, amountPaid: paymentStatus === 'Paid' ? sale.totalPrice : 0 },
        });
      }
      if (trimmedNote) {
        await tx.paymentNote.create({ data: { saleId: sale.id, note: sanitizeString(trimmedNote, 500), companyId } });
      }
    });

    const updated = await prisma.sale.findFirst({ where: { id: sale.id }, include: { ...saleInclude, paymentNotes: { orderBy: { createdAt: 'desc' } } } });
    res.json(updated);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.delete('/:id', async (req, res) => {
  try {
    // Consultants cannot delete sales
    if (req.user.role === 'consultant') return res.status(403).json({ error: 'Consultants cannot delete sales' });
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const sale = await prisma.sale.findFirst({ where: { id: req.params.id, companyId }, include: { items: true } });
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    const refusal = await zra_refuseChange(prisma, companyId, sale.id, { delete: true }) || await sale_returnRefusal(prisma, sale.id, { delete: true });
    if (refusal) return res.status(409).json({ error: refusal });

    await prisma.$transaction(async (tx) => {
      if (['Confirmed', 'Shipped', 'Delivered'].includes(sale.status)) {
        for (const item of sale.items) {
          await refundStockForItem(tx, item, sale, companyId, 'Order Deleted');
        }
      }
      await tx.creditPayment.deleteMany({ where: { saleId: req.params.id } });
      await tx.debtReminder.deleteMany({ where: { saleId: req.params.id } });
      await tx.paymentNote.deleteMany({ where: { saleId: req.params.id } });
      await tx.orderStatusLog.deleteMany({ where: { saleId: req.params.id } });
      // The supervisor's corrections and moves; the order cannot go while these point at it.
      await tx.saleChangeLog.deleteMany({ where: { saleId: req.params.id } });
      await tx.saleItem.deleteMany({ where: { saleId: req.params.id } });
      await tx.sale.delete({ where: { id: req.params.id } });
    }, { timeout: 20000 });
    res.json({ message: 'Sale deleted' });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// ---- CREDIT PAYMENTS ----
router.post('/:id/payments', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const where = { id: req.params.id, companyId };
    if (req.user.role === 'consultant') where.consultantId = req.user.consultantId;
    const sale = await prisma.sale.findFirst({ where });
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    const amount = parseFloat(req.body.amount);
    if (!amount || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });

    await prisma.creditPayment.create({ data: { saleId: sale.id, amount, paymentMethod: req.body.paymentMethod || null, reference: req.body.reference || null, notes: req.body.notes || null, companyId } });

    const newAmountPaid = parseFloat(sale.amountPaid) + amount;
    const totalPrice = parseFloat(sale.totalPrice);
    const paymentStatus = newAmountPaid >= totalPrice ? 'Paid' : newAmountPaid > 0 ? 'Partial' : 'Unpaid';
    const updated = await prisma.sale.update({ where: { id: sale.id }, data: { amountPaid: newAmountPaid, paymentStatus }, include: { ...saleInclude, creditPayments: { orderBy: { createdAt: 'desc' } } } });
    res.json(updated);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.get('/:id/payments', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    if (req.user.role === 'consultant' && !req.user.isSupervisor) {
      const owned = await prisma.sale.findFirst({ where: { id: req.params.id, companyId, consultantId: req.user.consultantId }, select: { id: true } });
      if (!owned) return res.status(404).json({ error: 'Sale not found' });
    }
    const payments = await prisma.creditPayment.findMany({ where: { saleId: req.params.id, companyId }, orderBy: { createdAt: 'desc' } });
    res.json(payments);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// ---- REMINDERS ----
router.post('/:id/reminders', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const where = { id: req.params.id, companyId };
    if (req.user.role === 'consultant' && !req.user.isSupervisor) where.consultantId = req.user.consultantId;
    const sale = await prisma.sale.findFirst({ where });
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    const reminder = await prisma.debtReminder.create({ data: { saleId: sale.id, channel: req.body.channel, message: req.body.message || null, companyId } });
    res.status(201).json(reminder);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.get('/:id/reminders', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    if (req.user.role === 'consultant' && !req.user.isSupervisor) {
      const owned = await prisma.sale.findFirst({ where: { id: req.params.id, companyId, consultantId: req.user.consultantId }, select: { id: true } });
      if (!owned) return res.status(404).json({ error: 'Sale not found' });
    }
    const reminders = await prisma.debtReminder.findMany({ where: { saleId: req.params.id, companyId }, orderBy: { sentAt: 'desc' } });
    res.json(reminders);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// ---- RECEIPT DATA ----
router.get('/:id/receipt', async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const where = { id: req.params.id, companyId };
    if (req.user.role === 'consultant' && !req.user.isSupervisor) where.consultantId = req.user.consultantId;
    const sale = await prisma.sale.findFirst({ where, include: { ...saleInclude, creditPayments: { orderBy: { createdAt: 'desc' } } } });
    if (!sale) return res.status(404).json({ error: 'Sale not found' });
    const settings = await prisma.setting.findMany({ where: { companyId } });
    const settingsMap = {};
    settings.forEach(s => { settingsMap[s.key] = s.value; });
    res.json({ sale, settings: settingsMap });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.put('/:id/details', async (req, res) => {
  try {
    const out = await sale_changeDetails(req.app.locals.prisma, req.user, req.params.id, req.body || {});
    if (out.error) return res.status(out.status).json({ error: out.error });
    res.json(out.body);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

router.put('/:id/consultant', async (req, res) => {
  try {
    const out = await sale_reassign(req.app.locals.prisma, req.user, req.params.id, req.body || {});
    if (out.error) return res.status(out.status).json({ error: out.error });
    res.json(out.body);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

module.exports = router;
