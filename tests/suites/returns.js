// Returns: goods coming back from a customer, in full or in part. The office records them; the
// supervisor does too inside 14 days of delivery; a consultant asks. Sellable goods go back where
// they came from, damaged goods into a damaged count the office clears. Refunds are negative
// payments on the order, and a cost the consultant carries is a recovery on their payslip.
const { loginAs } = require('../lib/harness');

module.exports = {
  name: 'Returns',
  seed: 'returns',
  async run({ base, prisma, seed, t }) {
    const { eq, near, section } = t;
    const boss = await loginAs(base, 'boss');
    const evelyn = await loginAs(base, 'evelyn');
    const anna = await loginAs(base, 'anna');
    const itemsOf = async (saleId) => prisma.saleItem.findMany({ where: { saleId }, orderBy: { totalPrice: 'desc' } });
    const stock = async (id) => (await prisma.product.findUnique({ where: { id }, select: { stock: true, damagedStock: true } }));
    const annaStock = async () => (await prisma.consultantStock.findFirst({ where: { consultantId: seed.annaId, productId: seed.speakerId } })).qty;

    section('what cannot be returned');
    const [pendingItem] = await itemsOf(seed.pendingId);
    const r1 = await boss('POST', '/returns', { saleId: seed.pendingId, reason: 'faulty', condition: 'sellable', items: [{ saleItemId: pendingItem.id, qty: 1 }] });
    eq('an order that never went out is cancelled, not returned', [r1.status, /Cancel it instead/.test(r1.body.error)], [400, true]);
    const [twoA, twoB] = await itemsOf(seed.twoLinesId);
    eq('more than was sold is refused', (await boss('POST', '/returns', { saleId: seed.twoLinesId, reason: 'faulty', condition: 'sellable', items: [{ saleItemId: twoA.id, qty: 3 }] })).status, 400);
    eq('a reason is needed', (await boss('POST', '/returns', { saleId: seed.twoLinesId, condition: 'sellable', items: [{ saleItemId: twoA.id, qty: 1 }] })).status, 400);
    eq('"other" needs a note', (await boss('POST', '/returns', { saleId: seed.twoLinesId, reason: 'other', condition: 'sellable', items: [{ saleItemId: twoA.id, qty: 1 }] })).status, 400);
    eq('a refund above what was paid is refused', (await boss('POST', '/returns', { saleId: seed.twoLinesId, reason: 'faulty', condition: 'sellable', refundAmount: 900, items: [{ saleItemId: twoA.id, qty: 1 }] })).status, 400);
    eq('a refund above what came back is refused', (await boss('POST', '/returns', { saleId: seed.twoLinesId, reason: 'faulty', condition: 'sellable', refundAmount: 400, items: [{ saleItemId: twoA.id, qty: 1 }] })).status, 400);
    const [inv] = await itemsOf(seed.invoicedId);
    const zra = await boss('POST', '/returns', { saleId: seed.invoicedId, reason: 'faulty', condition: 'sellable', items: [{ saleItemId: inv.id, qty: 1 }] });
    eq('part of a ZRA-invoiced order is refused, with the way round it', [zra.status, /Return all of it/.test(zra.body.error)], [400, true]);

    section('a partial return: one speaker comes back faulty, the customer keeps the rest');
    const before = await stock(seed.speakerId);
    const part = await boss('POST', '/returns', { saleId: seed.twoLinesId, reason: 'faulty', condition: 'sellable', refundAmount: 300, refundMethod: 'Mobile Money', items: [{ saleItemId: twoA.id, qty: 1 }] });
    eq('recorded', part.status, 201);
    eq('as a completed partial return worth K300', [part.body.status, part.body.kind, part.body.value], ['completed', 'partial', 300]);
    eq('the business carries a faulty item', [part.body.costBearer, part.body.recovery], ['business', null]);
    const afterPart = await prisma.sale.findUnique({ where: { id: seed.twoLinesId }, include: { items: true } });
    eq('the order keeps what the customer kept', [afterPart.status, parseFloat(afterPart.totalPrice), afterPart.items.find(i => i.id === twoA.id).qty], ['Delivered', 350, 1]);
    eq('the refund comes off what was paid, and it is still paid', [parseFloat(afterPart.amountPaid), afterPart.paymentStatus], [350, 'Paid']);
    const refund = await prisma.creditPayment.findFirst({ where: { saleId: seed.twoLinesId } });
    eq('the refund is a negative payment on the order', [parseFloat(refund.amount), refund.paymentMethod], [-300, 'Mobile Money']);
    eq('the speaker is back in the main store it came from', (await stock(seed.speakerId)).stock, before.stock + 1);
    eq('the cable line is untouched', (await prisma.saleItem.findUnique({ where: { id: twoB.id } })).qty, 1);

    section('the rest of it, damaged: the order is returned in full');
    const rest = await boss('POST', '/returns', { saleId: seed.twoLinesId, reason: 'faulty', condition: 'damaged', refundAmount: 350, items: [{ saleItemId: twoA.id, qty: 1 }, { saleItemId: twoB.id, qty: 1 }] });
    eq('recorded as full', [rest.status, rest.body.kind], [201, 'full']);
    const afterRest = await prisma.sale.findUnique({ where: { id: seed.twoLinesId } });
    eq('the order is cancelled and owes nothing', [afterRest.status, parseFloat(afterRest.amountPaid), afterRest.paymentStatus], ['Cancelled', 0, 'Paid']);
    eq('damaged goods are counted apart, not put up for sale', [(await stock(seed.speakerId)).damagedStock, (await stock(seed.speakerId)).stock, (await stock(seed.cableId)).damagedStock], [1, before.stock + 1, 1]);
    eq('a returned order cannot be reopened', (await boss('PUT', `/sales/${seed.twoLinesId}/status`, { status: 'Delivered' })).status, 409);
    eq('nor deleted', (await boss('DELETE', `/sales/${seed.twoLinesId}`)).status, 409);
    const detail = await boss('GET', `/sales/${seed.twoLinesId}`);
    eq('the order shows both returns', detail.body.returns.length, 2);

    section('changed mind, recorded by the supervisor: Anna carries the delivery cost');
    const [cm] = await itemsOf(seed.changedMindId);
    const mind = await evelyn('POST', '/returns', { saleId: seed.changedMindId, reason: 'changed_mind', condition: 'sellable', refundAmount: 300, items: [{ saleItemId: cm.id, qty: 1 }] });
    eq('the supervisor completes it inside the window', [mind.status, mind.body.status], [201, 'completed']);
    eq('the consultant bears it by default, for the delivery cost', [mind.body.costBearer, mind.body.recoveryAmount], ['consultant', 50]);
    const rec = await prisma.payAdjustment.findUnique({ where: { id: mind.body.recovery.id } });
    eq('a recovery on Anna\'s pay, linked to the order', [rec.kind, parseFloat(rec.amount), rec.consultantId, rec.saleId], ['recovery', 50, seed.annaId, seed.changedMindId]);
    const run = await boss('GET', `/payroll/run?period=${rec.period}`);
    const annaSlip = run.body.payslips.find(p => p.name === 'Anna');
    eq('and it comes off her pay run', JSON.stringify(annaSlip).includes('Return: customer changed their mind'), true);

    section('the office can override who carries it');
    const [own] = await itemsOf(seed.ownStockId);
    const annaBefore = await annaStock();
    const over = await boss('POST', '/returns', { saleId: seed.ownStockId, reason: 'changed_mind', condition: 'sellable', costBearer: 'business', items: [{ saleItemId: own.id, qty: 1 }] });
    eq('the business carries it, no recovery', [over.status, over.body.costBearer, over.body.recovery], [201, 'business', null]);
    eq('goods from her own stock go back to her', await annaStock(), annaBefore + 1);
    const ownSale = await prisma.sale.findUnique({ where: { id: seed.ownStockId } });
    eq('no refund given: the money stays as paid', [parseFloat(ownSale.amountPaid), ownSale.paymentStatus], [300, 'Paid']);

    section('unpaid parcel sent out of town comes back: the consultant carries both fares');
    const [ot] = await itemsOf(seed.outOfTownId);
    eq('a negative return fare is refused', (await boss('POST', '/returns', { saleId: seed.outOfTownId, reason: 'failed_delivery', condition: 'sellable', returnFare: -5, items: [{ saleItemId: ot.id, qty: 1 }] })).status, 400);
    const back = await boss('POST', '/returns', { saleId: seed.outOfTownId, reason: 'failed_delivery', condition: 'sellable', returnFare: 80, items: [{ saleItemId: ot.id, qty: 1 }] });
    eq('the recovery is the delivery cost plus the return fare', [back.status, back.body.kind, back.body.returnFare, back.body.recoveryAmount], [201, 'full', 80, 200]);
    const backRec = await prisma.payAdjustment.findUnique({ where: { id: back.body.recovery.id } });
    eq('and that is what comes off Anna\'s pay', [parseFloat(backRec.amount), backRec.consultantId], [200, seed.annaId]);
    eq('nothing was paid, so nothing is refunded or owed', [back.body.refundAmount, (await prisma.sale.findUnique({ where: { id: seed.outOfTownId } })).status], [0, 'Cancelled']);
    const [ot2] = await itemsOf(seed.outOfTown2Id);
    const typed = await boss('POST', '/returns', { saleId: seed.outOfTown2Id, reason: 'failed_delivery', condition: 'sellable', returnFare: 80, recoveryAmount: 50, items: [{ saleItemId: ot2.id, qty: 1 }] });
    eq('an amount typed in still wins, and the fare is kept on the return', [typed.body.recoveryAmount, typed.body.returnFare], [50, 80]);

    section('more than 14 days after delivery the supervisor asks the office');
    const [o] = await itemsOf(seed.oldId);
    const late = await evelyn('POST', '/returns', { saleId: seed.oldId, reason: 'faulty', condition: 'sellable', items: [{ saleItemId: o.id, qty: 1 }] });
    eq('it waits as a request', [late.status, late.body.status], [201, 'requested']);
    eq('nothing moved yet', (await prisma.sale.findUnique({ where: { id: seed.oldId } })).status, 'Delivered');
    eq('a second return on the same order waits for it', (await boss('POST', '/returns', { saleId: seed.oldId, reason: 'faulty', condition: 'sellable', items: [{ saleItemId: o.id, qty: 1 }] })).status, 400);
    eq('she cannot complete it herself', (await evelyn('POST', `/returns/${late.body.id}/complete`, {})).status, 400);
    const done = await boss('POST', `/returns/${late.body.id}/complete`, { refundAmount: 300 });
    eq('the office completes it', [done.status, done.body.status, done.body.kind], [200, 'completed', 'full']);
    eq('and the order is closed', (await prisma.sale.findUnique({ where: { id: seed.oldId } })).status, 'Cancelled');
    eq('it cannot be completed twice', (await boss('POST', `/returns/${late.body.id}/complete`, {})).status, 400);

    section('a consultant asks for a return on her own order only');
    const [lz] = await itemsOf(seed.lizzysId);
    eq('not on a colleague\'s', (await anna('POST', '/returns', { saleId: seed.lizzysId, reason: 'faulty', items: [{ saleItemId: lz.id, qty: 1 }] })).status, 400);
    const [cr] = await itemsOf(seed.onCreditId);
    const ask = await anna('POST', '/returns', { saleId: seed.onCreditId, reason: 'wrong_item', condition: 'sellable', refundAmount: 300, items: [{ saleItemId: cr.id, qty: 1 }] });
    eq('her own waits for the office', [ask.status, ask.body.status, parseFloat(ask.body.refundAmount)], [201, 'requested', 0]);
    eq('she cannot complete it', (await anna('POST', `/returns/${ask.body.id}/complete`, {})).status, 403);
    eq('she sees it in her list', (await anna('GET', '/returns')).body.some(r => r.id === ask.body.id), true);
    const lizzy = await loginAs(base, 'lizzy');
    eq('a colleague sees none of hers', (await lizzy('GET', '/returns')).body, []);
    eq('rejecting needs a reason', (await boss('POST', `/returns/${ask.body.id}/reject`, {})).status, 400);
    const no = await boss('POST', `/returns/${ask.body.id}/reject`, { reason: 'Customer used it' });
    eq('the office rejects it', [no.status, no.body.status, no.body.rejectionReason], [200, 'rejected', 'Customer used it']);
    eq('and the order stands', (await prisma.sale.findUnique({ where: { id: seed.onCreditId } })).status, 'Delivered');

    section('an unpaid credit order returned: nothing to refund, nothing owed');
    const credit = await boss('POST', '/returns', { saleId: seed.onCreditId, reason: 'wrong_item', condition: 'sellable', items: [{ saleItemId: cr.id, qty: 1 }] });
    eq('recorded', credit.status, 201);
    eq('the invoiced order can be returned in full', (await boss('POST', '/returns', { saleId: seed.invoicedId, reason: 'faulty', condition: 'sellable', refundAmount: 1, items: [{ saleItemId: inv.id, qty: 2 }] })).status, 201);
    const cs = await prisma.sale.findUnique({ where: { id: seed.onCreditId } });
    eq('the order no longer shows as owed', [cs.status, cs.paymentStatus], ['Cancelled', 'Paid']);

    section('a ZRA-invoiced order returned in full gets a credit note');
    const cn = await prisma.fiscalDocument.findFirst({ where: { saleId: seed.invoicedId, kind: 'credit_note' } });
    eq('written', cn?.invoiceNo, 'ORD-007-CN');

    section('damaged stock is cleared by the office');
    const damaged = await boss('GET', '/returns/damaged');
    eq('the office sees what is waiting, at cost', damaged.body.map(d => [d.name, d.damagedStock, d.value]), [['Cable', 1, 10], ['Speaker', 1, 100]]);
    eq('the supervisor does not', (await evelyn('GET', '/returns/damaged')).status, 403);
    eq('not by the supervisor', (await evelyn('POST', `/returns/damaged/${seed.speakerId}`, { outcome: 'written_off', qty: 1 })).status, 403);
    eq('not more than is there', (await boss('POST', `/returns/damaged/${seed.speakerId}`, { outcome: 'written_off', qty: 5 })).status, 400);
    const off = await boss('POST', `/returns/damaged/${seed.speakerId}`, { outcome: 'returned_to_supplier', qty: 1, note: 'RMA 22' });
    eq('sent back to the supplier', [off.status, off.body.damagedStock], [200, 0]);
    const log = await prisma.stockLog.findFirst({ where: { productId: seed.speakerId, damagedChange: -1 } });
    eq('and logged', log.reason, 'Damaged stock sent back to the supplier: RMA 22');
    near('the damaged count never went below zero', (await stock(seed.speakerId)).damagedStock, 0);
  },
};
