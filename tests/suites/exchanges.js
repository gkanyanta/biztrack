// Exchanges: a faulty item replaced with the same one, or goods swapped for different ones. A
// replacement leaves the order as it was; a swap reprices it, refunding any overpayment and leaving
// a top-up owing. The new goods leave the stock the originals came from unless another is chosen,
// and never take it below zero. Swaps are refused on ZRA-invoiced orders; replacements are not.
const { loginAs } = require('../lib/harness');

module.exports = {
  name: 'Exchanges',
  seed: 'returns',
  async run({ base, prisma, seed, t }) {
    const { eq, section } = t;
    const boss = await loginAs(base, 'boss');
    const evelyn = await loginAs(base, 'evelyn');
    const anna = await loginAs(base, 'anna');
    const itemsOf = (saleId) => prisma.saleItem.findMany({ where: { saleId }, orderBy: { totalPrice: 'desc' } });
    const stock = async (id) => prisma.product.findUnique({ where: { id }, select: { stock: true, damagedStock: true } });
    const order = (id) => prisma.sale.findUnique({ where: { id } });
    const annaStock = async () => (await prisma.consultantStock.findFirst({ where: { consultantId: seed.annaId, productId: seed.speakerId } })).qty;

    section('a faulty speaker replaced with another');
    const [rp] = await itemsOf(seed.replaceMeId);
    const before = await stock(seed.speakerId);
    const rep = await boss('POST', '/returns', { saleId: seed.replaceMeId, type: 'replacement', reason: 'faulty', condition: 'damaged', items: [{ saleItemId: rp.id, qty: 1 }] });
    eq('recorded as a replacement', [rep.status, rep.body.type, rep.body.message], [201, 'replacement', 'Replacement recorded']);
    eq('the same item goes out, at the same price', [rep.body.outItems.length, rep.body.outItems[0].productId, rep.body.outItems[0].qty, rep.body.outItems[0].unitPrice], [1, seed.speakerId, 1, 300]);
    const after = await stock(seed.speakerId);
    eq('the faulty one is counted damaged and a good one leaves the main store', [after.damagedStock - before.damagedStock, after.stock - before.stock], [1, -1]);
    const ro = await order(seed.replaceMeId);
    eq('the order stands as it was', [ro.status, parseFloat(ro.totalPrice), parseFloat(ro.amountPaid), ro.paymentStatus], ['Delivered', 300, 300, 'Paid']);
    eq('its line is untouched', (await itemsOf(seed.replaceMeId)).map(i => i.qty), [1]);
    eq('no refund and, faulty, no recovery', [rep.body.refundAmount, rep.body.costBearer, rep.body.recovery], [0, 'business', null]);
    const repLog = await prisma.stockLog.findFirst({ where: { saleId: seed.replaceMeId, reason: { startsWith: 'Exchange' } } });
    eq('the stock log says where it went', repLog.reason, `Exchange (${ro.orderNumber}) from Main`);

    section('a replacement comes from the stock the original came from');
    const [fa] = await itemsOf(seed.fromAnnaId);
    const annaBefore = await annaStock();
    const mainBefore = (await stock(seed.speakerId)).stock;
    const repA = await boss('POST', '/returns', { saleId: seed.fromAnnaId, type: 'replacement', reason: 'faulty', condition: 'damaged', items: [{ saleItemId: fa.id, qty: 1 }] });
    eq('recorded', repA.status, 201);
    eq('the new one leaves Anna\'s stock, not the main store', [await annaStock() - annaBefore, (await stock(seed.speakerId)).stock - mainBefore], [-1, 0]);

    section('swapped up to a dearer headset: the customer owes the difference');
    const [su] = await itemsOf(seed.swapUpId);
    const headsetBefore = (await stock(seed.headsetId)).stock;
    const up = await boss('POST', '/returns', { saleId: seed.swapUpId, type: 'swap', reason: 'changed_mind', condition: 'sellable', returnFare: 40, items: [{ saleItemId: su.id, qty: 1 }], outItems: [{ productId: seed.headsetId, qty: 1 }] });
    eq('recorded as a swap', [up.status, up.body.type], [201, 'swap']);
    const uo = await order(seed.swapUpId);
    eq('the order is repriced and still delivered', [uo.status, parseFloat(uo.totalPrice)], ['Delivered', 500]);
    eq('the top-up shows as owing', [parseFloat(uo.amountPaid), uo.paymentStatus], [300, 'Partial']);
    const upLines = await itemsOf(seed.swapUpId);
    eq('the headset replaces the speaker on the order, at cost', upLines.map(i => [i.productId, i.qty, parseFloat(i.unitPrice), parseFloat(i.costPrice)]), [[seed.headsetId, 1, 500, 200]]);
    eq('the headset left the store', (await stock(seed.headsetId)).stock, headsetBefore - 1);
    eq('changed mind: the consultant carries the exchange fare only, not the original delivery', [up.body.costBearer, up.body.recoveryAmount], ['consultant', 40]);
    const upRec = await prisma.payAdjustment.findUnique({ where: { id: up.body.recovery.id } });
    eq('the recovery says it was a swap', upRec.reason, 'Swap: customer changed their mind');
    const topUp = await boss('POST', `/sales/${seed.swapUpId}/payments`, { amount: 200, paymentMethod: 'Cash' });
    eq('the top-up is recorded like any payment, and the order is paid', [topUp.status, topUp.body.paymentStatus], [200, 'Paid']);

    section('one of two speakers swapped for a cheaper cable: the difference is refunded');
    const [sd] = await itemsOf(seed.swapDownId);
    const down = await boss('POST', '/returns', { saleId: seed.swapDownId, type: 'swap', reason: 'changed_mind', condition: 'sellable', costBearer: 'business', refundMethod: 'Mobile Money', items: [{ saleItemId: sd.id, qty: 1 }], outItems: [{ productId: seed.cableId, qty: 1 }] });
    eq('recorded', down.status, 201);
    const dO = await order(seed.swapDownId);
    eq('the order keeps one speaker and gains a cable', [parseFloat(dO.totalPrice), (await itemsOf(seed.swapDownId)).map(i => [i.productId, i.qty])], [350, [[seed.speakerId, 1], [seed.cableId, 1]]]);
    eq('the overpayment is refunded automatically, and it is paid', [down.body.refundAmount, down.body.refundMethod, parseFloat(dO.amountPaid), dO.paymentStatus], [250, 'Mobile Money', 350, 'Paid']);
    const refund = await prisma.creditPayment.findFirst({ where: { saleId: seed.swapDownId } });
    eq('as a negative payment on the order', [parseFloat(refund.amount), refund.notes], [-250, 'Refund: swapped for cheaper goods']);

    section('only the office sets a different price');
    const [sk] = await itemsOf(seed.swapAskId);
    const ask = await anna('POST', '/returns', { saleId: seed.swapAskId, type: 'swap', reason: 'wrong_item', condition: 'sellable', items: [{ saleItemId: sk.id, qty: 1 }], outItems: [{ productId: seed.headsetId, qty: 1, unitPrice: 1 }] });
    eq('a consultant asks for a swap', [ask.status, ask.body.status, ask.body.type], [201, 'requested', 'swap']);
    eq('at the selling price, whatever she typed', ask.body.outItems[0].unitPrice, 500);
    eq('nothing moves until it is completed', [(await itemsOf(seed.swapAskId)).map(i => i.productId), parseFloat((await order(seed.swapAskId)).totalPrice)], [[seed.speakerId], 300]);
    const done = await evelyn('POST', `/returns/${ask.body.id}/complete`, { condition: 'sellable' });
    eq('the supervisor completes it', [done.status, done.body.status], [200, 'completed']);
    eq('and the order is repriced', [parseFloat((await order(seed.swapAskId)).totalPrice), (await itemsOf(seed.swapAskId)).map(i => i.productId)], [500, [seed.headsetId]]);
    const [office] = await itemsOf(seed.swapAskId);
    const priced = await boss('POST', '/returns', { saleId: seed.swapAskId, type: 'swap', reason: 'other', note: 'agreed a discount', condition: 'sellable', costBearer: 'business', items: [{ saleItemId: office.id, qty: 1 }], outItems: [{ productId: seed.cableId, qty: 1, unitPrice: 45 }] });
    eq('the office can set the price', [priced.status, priced.body.outItems[0].unitPrice, parseFloat((await order(seed.swapAskId)).totalPrice)], [201, 45, 45]);

    section('what an exchange refuses');
    const [ns] = await itemsOf(seed.swapNoStockId);
    const speakerBefore = await stock(seed.speakerId);
    const none = await boss('POST', '/returns', { saleId: seed.swapNoStockId, type: 'swap', reason: 'wrong_item', condition: 'sellable', items: [{ saleItemId: ns.id, qty: 1 }], outItems: [{ productId: seed.tripodId, qty: 1 }] });
    eq('not more than the stock holds', [none.status, /does not have 1 of Tripod/.test(none.body.error)], [400, true]);
    eq('and nothing moved', [(await stock(seed.speakerId)).stock, (await itemsOf(seed.swapNoStockId)).map(i => i.productId), await prisma.saleReturn.count({ where: { saleId: seed.swapNoStockId } })], [speakerBefore.stock, [seed.speakerId], 0]);
    eq('a swap needs the new goods', (await boss('POST', '/returns', { saleId: seed.swapNoStockId, type: 'swap', reason: 'wrong_item', condition: 'sellable', items: [{ saleItemId: ns.id, qty: 1 }] })).status, 400);
    eq('an unknown type is refused', (await boss('POST', '/returns', { saleId: seed.swapNoStockId, type: 'trade', reason: 'wrong_item', condition: 'sellable', items: [{ saleItemId: ns.id, qty: 1 }] })).status, 400);
    const [i2] = await itemsOf(seed.invoiced2Id);
    const zSwap = await boss('POST', '/returns', { saleId: seed.invoiced2Id, type: 'swap', reason: 'wrong_item', condition: 'sellable', items: [{ saleItemId: i2.id, qty: 1 }], outItems: [{ productId: seed.cableId, qty: 1 }] });
    eq('a ZRA-invoiced order cannot be swapped, and says what can be done', [zSwap.status, /replacement with the same item works/.test(zSwap.body.error)], [400, true]);
    const zRep = await boss('POST', '/returns', { saleId: seed.invoiced2Id, type: 'replacement', reason: 'faulty', condition: 'damaged', items: [{ saleItemId: i2.id, qty: 1 }] });
    eq('but it can have a replacement, with no credit note', [zRep.status, await prisma.fiscalDocument.count({ where: { saleId: seed.invoiced2Id, kind: 'credit_note' } })], [201, 0]);
  },
};
