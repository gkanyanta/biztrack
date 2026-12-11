// Returns: a team (Evelyn the supervisor, Anna and Lizzy), a speaker and a cable in the main
// store, and Anna's orders in the states a return has to handle: delivered and paid with two
// lines, delivered a month ago, still pending, on credit and unpaid, one drawn from her own stock,
// and one with a ZRA invoice. Lizzy has one delivered order Anna must not reach.
const bcrypt = require('bcryptjs');
const { TEST_PASSWORD } = require('../lib/harness');

module.exports = async function seed(prisma) {
  const pw = await bcrypt.hash(TEST_PASSWORD, 10);
  const company = await prisma.company.create({ data: { name: 'Test Co', slug: 'test-co', consultantPayDay: 11 } });
  const user = (username, name, role) => prisma.user.create({ data: { username, password: pw, name, role, companyId: company.id } });
  await user('boss', 'Gerald', 'admin');
  const consultant = async (username, name, extra = {}) => {
    const u = await user(username, name, 'consultant');
    return prisma.consultant.create({ data: { name, payType: 'revenue_pct', commissionRate: 5, userId: u.id, companyId: company.id, ...extra } });
  };
  const evelyn = await consultant('evelyn', 'Evelyn', { isSupervisor: true });
  const anna = await consultant('anna', 'Anna');
  const lizzy = await consultant('lizzy', 'Lizzy');

  const speaker = await prisma.product.create({ data: { name: 'Speaker', sku: 'SPK-1', costPrice: 100, sellingPrice: 300, stock: 50, companyId: company.id } });
  const cable = await prisma.product.create({ data: { name: 'Cable', sku: 'CBL-1', costPrice: 10, sellingPrice: 50, stock: 20, companyId: company.id } });
  await prisma.consultantStock.create({ data: { consultantId: anna.id, productId: speaker.id, qty: 4, companyId: company.id } });
  // For exchanges: a dearer item to swap up to, and one with nothing in stock.
  const headset = await prisma.product.create({ data: { name: 'Headset', sku: 'HDS-1', costPrice: 200, sellingPrice: 500, stock: 5, companyId: company.id } });
  const tripod = await prisma.product.create({ data: { name: 'Tripod', sku: 'TRP-1', costPrice: 50, sellingPrice: 150, stock: 0, companyId: company.id } });

  const daysAgo = (d) => new Date(Date.now() - d * 864e5);
  let n = 0;
  const sale = async (consultantId, lines, { status = 'Delivered', paid, credit = false, shippingCost = 0, when = daysAgo(3), ownStock = false } = {}) => {
    const total = lines.reduce((s, [, qty, price]) => s + qty * price, 0);
    const amountPaid = paid === undefined ? (credit ? 0 : total) : paid;
    const s = await prisma.sale.create({
      data: {
        orderNumber: `ORD-${String(++n).padStart(3, '0')}`, date: when, status, totalPrice: total, amountPaid, shippingCost,
        paymentType: credit ? 'Credit' : 'Cash', paymentStatus: amountPaid >= total ? 'Paid' : amountPaid > 0 ? 'Partial' : 'Unpaid',
        customerName: `Customer ${n}`, customerCity: 'Lusaka', consultantId, companyId: company.id,
        items: { create: lines.map(([p, qty, price]) => ({ productId: p.id, qty, unitPrice: price, costPrice: p.costPrice, totalPrice: qty * price, stockSourceConsultantId: ownStock ? consultantId : null })) },
      },
    });
    // The stock went out from the main store (or her own) when it was confirmed.
    if (['Confirmed', 'Shipped', 'Delivered'].includes(status)) {
      for (const [p, qty] of lines) {
        await prisma.stockLog.create({ data: { productId: p.id, change: -qty, reason: ownStock ? 'Sale (from Anna)' : 'Sale (from Main)', saleId: s.id, companyId: company.id } });
      }
    }
    return s;
  };
  const twoLines = await sale(anna.id, [[speaker, 2, 300], [cable, 1, 50]], { shippingCost: 60 });
  const changedMind = await sale(anna.id, [[speaker, 1, 300]], { shippingCost: 50 });
  const old = await sale(anna.id, [[speaker, 1, 300]], { when: daysAgo(30) });
  const pending = await sale(anna.id, [[speaker, 1, 300]], { status: 'Pending' });
  const onCredit = await sale(anna.id, [[speaker, 1, 300]], { credit: true });
  const ownStock = await sale(anna.id, [[speaker, 1, 300]], { ownStock: true });
  const invoiced = await sale(anna.id, [[speaker, 2, 300]]);
  await prisma.fiscalDocument.create({ data: { saleId: invoiced.id, kind: 'invoice', invoiceNo: invoiced.orderNumber, companyId: company.id } });
  const lizzys = await sale(lizzy.id, [[speaker, 1, 300]]);
  // Exchanges: each a delivered, paid speaker from the main store.
  const replaceMe = await sale(anna.id, [[speaker, 1, 300]], { shippingCost: 50 });
  const swapUp = await sale(anna.id, [[speaker, 1, 300]], { shippingCost: 50 });
  const swapDown = await sale(anna.id, [[speaker, 2, 300]], { shippingCost: 50 });
  const swapAsk = await sale(anna.id, [[speaker, 1, 300]]);
  const swapNoStock = await sale(anna.id, [[speaker, 1, 300]]);
  const invoiced2 = await sale(anna.id, [[speaker, 1, 300]]);
  await prisma.fiscalDocument.create({ data: { saleId: invoiced2.id, kind: 'invoice', invoiceNo: invoiced2.orderNumber, companyId: company.id } });
  const fromAnna = await sale(anna.id, [[speaker, 1, 300]], { ownStock: true });
  // Sent out of town by bus, never paid for, and sent back.
  const outOfTown = await sale(anna.id, [[speaker, 1, 300]], { status: 'Shipped', paid: 0, shippingCost: 120 });
  const outOfTown2 = await sale(anna.id, [[speaker, 1, 300]], { status: 'Shipped', paid: 0, shippingCost: 120 });

  return {
    companyId: company.id, evelynId: evelyn.id, annaId: anna.id, lizzyId: lizzy.id, speakerId: speaker.id, cableId: cable.id,
    twoLinesId: twoLines.id, changedMindId: changedMind.id, oldId: old.id, pendingId: pending.id, onCreditId: onCredit.id,
    ownStockId: ownStock.id, invoicedId: invoiced.id, lizzysId: lizzys.id, outOfTownId: outOfTown.id, outOfTown2Id: outOfTown2.id,
    headsetId: headset.id, tripodId: tripod.id, replaceMeId: replaceMe.id, swapUpId: swapUp.id, swapDownId: swapDown.id,
    swapAskId: swapAsk.id, swapNoStockId: swapNoStock.id, invoiced2Id: invoiced2.id, fromAnnaId: fromAnna.id,
  };
};
