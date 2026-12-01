// The admin can make a consultant sales supervisor. She then sees the whole team's orders, a
// team page and every order query, corrects customer details and moves orders between
// consultants before they go out, all logged. Cost prices, profit and pay stay out of her
// reach, and money on someone else's order stays with them and the office. She also sends orders
// out on our own riders, but closing a delivery, hiring a courier and the cash stay with the office.
const { loginAs } = require('../lib/harness');

module.exports = {
  name: 'Sales supervisor',
  seed: 'supervisor',
  async run({ base, prisma, seed, t }) {
    const { eq, section } = t;
    const boss = await loginAs(base, 'boss');
    const evelyn = await loginAs(base, 'evelyn');
    const anna = await loginAs(base, 'anna');
    const list = async (who) => {
      const body = (await who('GET', '/sales')).body;
      return Array.isArray(body) ? body : body.data;
    };
    const ids = (rows) => rows.map(r => r.id).sort();

    section('a consultant is not a supervisor until the admin says so');
    eq('she sees only her own orders', ids(await list(evelyn)), [seed.evelynSaleId]);
    eq('the team page is closed to her', (await evelyn('GET', '/team')).status, 403);
    eq('she cannot change a colleague\'s order', (await evelyn('PUT', `/sales/${seed.annaPendingId}/details`, { customerPhone: '0960000000' })).status, 403);
    eq('nor make herself supervisor', (await evelyn('PUT', `/consultants/${seed.evelynId}`, { isSupervisor: true })).status, 403);
    eq('deliveries are closed to her', [(await evelyn('GET', '/deliveries')).status, (await evelyn('GET', '/deliveries/riders')).status], [403, 403]);

    section('the admin makes her supervisor');
    const made = await boss('PUT', `/consultants/${seed.evelynId}`, { isSupervisor: true });
    eq('from the consultant record', [made.status, made.body.isSupervisor], [200, true]);
    eq('it takes effect without signing in again', (await evelyn('GET', '/auth/me')).body.isSupervisor, true);
    eq('and the consultants list shows it', (await boss('GET', '/consultants')).body.find(c => c.id === seed.evelynId).isSupervisor, true);

    section('she sees the team, never the costs or the pay');
    const rows = await list(evelyn);
    eq('every order of her company, and no other company\'s', ids(rows),
       [seed.annaPendingId, seed.annaOutId, seed.annaOwnStockId, seed.annaPaidId, seed.evelynSaleId].sort());
    const text = JSON.stringify(rows);
    eq('with no cost price or supplier on any line', [text.includes('costPrice'), text.includes('Secret Supplier')], [false, false]);
    eq('and only the seller\'s name, not their pay terms', [text.includes('commissionRate'), text.includes('monthlyAllowance')], [false, false]);
    const one = await evelyn('GET', `/sales/${seed.annaPendingId}`);
    eq('a colleague\'s order opens, without costs', [one.status, JSON.stringify(one.body).includes('costPrice')], [200, false]);
    eq('the consultant list itself stays the admin\'s', (await evelyn('GET', '/consultants')).status, 403);
    for (const [label, path] of [['payroll', '/payroll/run'], ['profit and loss', '/reports/pnl'], ['money splits', '/reports/money-splits'], ['the admin dashboard', '/dashboard']]) {
      eq(`${label} stays closed`, (await evelyn('GET', path)).status, 403);
    }

    section('the team page');
    const team = await evelyn('GET', '/team');
    eq('opens for her', team.status, 200);
    const annaRow = team.body.consultants.find(c => c.id === seed.annaId);
    eq('with each active consultant, stock locations and leavers left out',
       team.body.consultants.map(c => c.name).sort(), ['Anna', 'Evelyn', 'Lizzy']);
    eq('Anna\'s cycle: four orders, K1,200 sold, K300 collected', [annaRow.orders, annaRow.sales, annaRow.collected], [4, 1200, 300]);
    eq('the orders still to go out, hers among them', team.body.toGoOut.map(o => o.id).sort(), [seed.annaPendingId, seed.annaOwnStockId, seed.evelynSaleId].sort());
    eq('and the unpaid ones', team.body.unpaid.map(o => o.id).sort(), [seed.annaPendingId, seed.annaOutId, seed.annaOwnStockId].sort());
    const teamText = JSON.stringify(team.body);
    eq('nothing about pay or cost on it', ['costPrice', 'commission', 'netPay', 'bonus', 'Allowance'].filter(w => teamText.includes(w)), []);
    eq('the office sees the same page', (await boss('GET', '/team')).status, 200);

    section('order queries');
    const q = await boss('POST', '/order-queries', { saleId: seed.annaOutId, message: 'Has the customer paid?' });
    eq('the office asks Anna about her order', q.status, 201);
    eq('the supervisor sees the thread', (await evelyn('GET', '/order-queries')).body.some(x => x.id === q.body.id), true);
    const own = await boss('POST', '/order-queries', { saleId: seed.evelynSaleId, message: 'Where is this one?' });
    const qs = async (scope) => (await evelyn('GET', `/order-queries?scope=${scope}`)).body.map(x => x.id);
    eq('her own order\'s query is listed as hers', [await qs('mine')], [[own.body.id]]);
    eq('Anna\'s is listed as the team\'s', [await qs('team')], [[q.body.id]]);
    const sum = (await evelyn('GET', '/order-queries/summary')).body;
    eq('only her own counts as waiting on her; Anna\'s counts as the team\'s',
       [sum.waitingOnYou, sum.team?.waitingOnConsultants, sum.team?.waitingOnOffice], [1, 1, 0]);
    const nudge = await evelyn('POST', `/order-queries/${q.body.id}/messages`, { message: 'Anna, please call the customer today' });
    eq('her follow-up on Anna\'s thread is marked as the supervisor\'s and leaves it waiting on Anna',
       [nudge.status, nudge.body.messages.at(-1).authorRole, nudge.body.status], [200, 'supervisor', 'open']);
    const answered = await anna('POST', `/order-queries/${q.body.id}/messages`, { message: 'Paying on Friday' });
    eq('Anna\'s own answer still hands it to the office', [answered.body.status, answered.body.messages.at(-1).authorRole], ['answered', 'consultant']);
    const mineReply = await evelyn('POST', `/order-queries/${own.body.id}/messages`, { message: 'Delivered, collecting tomorrow' });
    eq('on her own order she answers as the consultant', [mineReply.body.status, mineReply.body.messages.at(-1).authorRole], ['answered', 'consultant']);
    eq('the office\'s count is unchanged by the split', (await boss('GET', '/order-queries/summary')).body.waitingOnYou, 2);
    const asked = await evelyn('POST', '/order-queries', { saleId: seed.annaOwnStockId, message: 'Has this customer paid yet?' });
    eq('she asks Anna about one of Anna\'s orders, as the supervisor', [asked.status, asked.body.status, asked.body.consultant.id, asked.body.messages[0].authorRole], [201, 'open', seed.annaId, 'supervisor']);
    eq('Anna sees it waiting on her', (await anna('GET', '/order-queries?status=open')).body.some(x => x.id === asked.body.id), true);
    eq('the office sees it too', (await boss('GET', '/order-queries?status=open')).body.some(x => x.id === asked.body.id), true);
    eq('she cannot raise one about her own order', (await evelyn('POST', '/order-queries', { saleId: seed.evelynSaleId, message: 'x' })).status, 400);
    eq('nor close a query about her own order', (await evelyn('POST', `/order-queries/${own.body.id}/close`)).status, 404);
    eq('Anna cannot raise one', (await anna('POST', '/order-queries', { saleId: seed.evelynSaleId, message: 'x' })).status, 403);
    eq('nor close one', (await anna('POST', `/order-queries/${asked.body.id}/close`)).status, 403);
    eq('she closes the query she raised once it is settled', [(await evelyn('POST', `/order-queries/${asked.body.id}/close`)).body.status], ['closed']);
    eq('Anna gets no team view: asking for one still shows only her own', [(await anna('GET', '/order-queries?scope=team')).body.map(x => x.id), (await anna('GET', '/order-queries/summary')).body.team], [[q.body.id], undefined]);

    section('correcting a customer\'s details, logged');
    const fix = await evelyn('PUT', `/sales/${seed.annaPendingId}/details`, { customerPhone: '0977111222', deliveryAddress: 'Plot 5, Kabulonga' });
    eq('she corrects the phone and address on Anna\'s order', [fix.status, fix.body.customerPhone, fix.body.deliveryAddress], [200, '0977111222', 'Plot 5, Kabulonga']);
    const logs = (await boss('GET', `/sales/${seed.annaPendingId}`)).body.changeLogs;
    eq('the office sees who changed what', [logs.length, logs[0].change, logs[0].byUser.name, logs[0].detail.includes('0970000000 → 0977111222')], [1, 'details', 'Evelyn', true]);
    eq('nothing to change is refused', (await evelyn('PUT', `/sales/${seed.annaPendingId}/details`, { customerPhone: '0977111222' })).status, 400);
    eq('an order already out is the office\'s to change', (await evelyn('PUT', `/sales/${seed.annaOutId}/details`, { customerPhone: '0960000000' })).status, 400);
    eq('another company\'s order does not exist for her', (await evelyn('PUT', `/sales/${seed.otherSaleId}/details`, { customerPhone: '0960000000' })).status, 404);

    section('moving an order to another consultant, logged');
    eq('not to someone who has left', (await evelyn('PUT', `/sales/${seed.annaPendingId}/consultant`, { consultantId: seed.goneId })).status, 400);
    eq('not to a stock location', (await evelyn('PUT', `/sales/${seed.annaPendingId}/consultant`, { consultantId: seed.storeId })).status, 400);
    eq('not to whoever already has it', (await evelyn('PUT', `/sales/${seed.annaPendingId}/consultant`, { consultantId: seed.annaId })).status, 400);
    eq('not an order drawn from Anna\'s own stock', (await evelyn('PUT', `/sales/${seed.annaOwnStockId}/consultant`, { consultantId: seed.lizzyId })).status, 400);
    eq('not an order already out', (await evelyn('PUT', `/sales/${seed.annaOutId}/consultant`, { consultantId: seed.lizzyId })).status, 400);
    const moved = await evelyn('PUT', `/sales/${seed.annaPendingId}/consultant`, { consultantId: seed.lizzyId });
    eq('Anna\'s waiting order goes to Lizzy', [moved.status, moved.body.consultant.name], [200, 'Lizzy']);
    eq('the order is Lizzy\'s now', (await prisma.sale.findUnique({ where: { id: seed.annaPendingId } })).consultantId, seed.lizzyId);
    const log = (await prisma.saleChangeLog.findMany({ where: { saleId: seed.annaPendingId, change: 'reassigned' } }))[0];
    eq('and the move is on record', log.detail, 'Anna → Lizzy');
    eq('Anna no longer sees it', ids(await list(anna)).includes(seed.annaPendingId), false);

    section('money on someone else\'s order stays with them and the office');
    eq('she cannot mark it paid', (await evelyn('PUT', `/sales/${seed.annaOutId}/payment`, { paymentStatus: 'Paid', amountPaid: 300 })).status, 404);
    eq('nor record a payment', (await evelyn('POST', `/sales/${seed.annaOutId}/payments`, { amount: 100 })).status, 404);
    eq('nor change its status', (await evelyn('PUT', `/sales/${seed.annaOutId}/status`, { status: 'Cancelled' })).status, 404);
    eq('nor edit the order itself', (await evelyn('PUT', `/sales/${seed.annaOutId}`, { discount: 50 })).status, 404);
    eq('nor delete it', (await evelyn('DELETE', `/sales/${seed.annaOutId}`)).status, 403);
    eq('the order is as it was', (await prisma.sale.findUnique({ where: { id: seed.annaOutId } })).status, 'Delivered');

    section('dispatching on the office\'s behalf');
    const riders = await evelyn('GET', '/deliveries/riders');
    eq('she sees the active riders by name, not their papers',
       [riders.status, riders.body.map(r => r.name), JSON.stringify(riders.body).includes('LIC-SECRET') || JSON.stringify(riders.body).includes('111111')],
       [200, ['Moses'], false]);
    const waiting = await evelyn('GET', '/deliveries/unassigned');
    eq('and the orders waiting to go out', [waiting.status, waiting.body.some(s => s.id === seed.annaOwnStockId)], [200, true]);
    eq('not a rider who has stopped', (await evelyn('POST', '/deliveries', { saleIds: [seed.annaOwnStockId], riderId: seed.retiredRiderId })).status, 400);
    const sent = await evelyn('POST', '/deliveries', { saleIds: [seed.annaOwnStockId], riderId: seed.mosesId });
    eq('she puts Anna\'s order on Moses', [sent.status, sent.body[0]?.rider?.name], [201, 'Moses']);
    const deliveryId = sent.body[0].id;
    const evelynUser = await prisma.user.findUnique({ where: { username: 'evelyn' } });
    eq('with her name on the assignment', (await prisma.delivery.findUnique({ where: { id: deliveryId } })).assignedById, evelynUser.id);
    eq('she sees what is out on the road, and the full list', [(await evelyn('GET', '/deliveries?open=true')).body.map(d => d.id), (await evelyn('GET', '/deliveries')).status], [[deliveryId], 200]);
    eq('but not the cash screens', [(await evelyn('GET', '/deliveries?unremitted=true')).status, (await evelyn('GET', '/deliveries?remitted=true')).status], [403, 403]);
    eq('she takes it off Moses and gives it back', [(await evelyn('PUT', `/deliveries/${deliveryId}/rider`, { riderId: null })).status, (await evelyn('PUT', `/deliveries/${deliveryId}/rider`, { riderId: seed.mosesId })).body.rider?.name], [200, 'Moses']);

    // Two more of Lizzy's orders, made here so the team figures checked above are not disturbed.
    const product = await prisma.product.findFirst({ where: { sku: 'SPK-1' } });
    const mk = (n) => prisma.sale.create({ data: { orderNumber: `ORD-L${n}`, date: new Date(), status: 'Confirmed', totalPrice: 300, amountPaid: 300, paymentType: 'Cash', paymentStatus: 'Paid', customerName: `Lizzy customer ${n}`, customerCity: 'Kitwe', consultantId: seed.lizzyId, companyId: product.companyId, items: { create: [{ productId: product.id, qty: 1, unitPrice: 300, costPrice: 100, totalPrice: 300 }] } } });
    const [byCar, byRun] = [await mk(1), await mk(2)];
    const hired = await evelyn('POST', '/deliveries', { saleIds: [byCar.id], courier: 'yango', courierCost: 80, courierRef: 'Plate ABC' });
    eq('she books a hired courier with its fare', [hired.status, hired.body[0]?.courier, hired.body[0]?.courierCost], [201, 'yango', 80]);
    eq('the fare lands on the order', +(await prisma.sale.findUnique({ where: { id: byCar.id } })).shippingCost, 80);
    const run = await evelyn('POST', '/deliveries/runs/parcels', { saleIds: [byRun.id], slot: '09:00', riderId: seed.mosesId });
    eq('she puts a parcel on a courier run', run.status, 201);
    eq('sees the runs', (await evelyn('GET', '/deliveries/runs')).status, 200);
    const parcelId = (await prisma.delivery.findFirst({ where: { saleId: byRun.id } })).id;
    eq('and sends the run out', (await evelyn('PUT', `/deliveries/runs/${run.body.id}/dispatch`, { parcels: [{ deliveryId: parcelId, fee: 50 }] })).status, 200);

    section('closing a delivery on the office\'s behalf');
    eq('a consultant who is not supervisor cannot close one or list them', [(await anna('PUT', `/deliveries/${deliveryId}/status`, { status: 'Delivered', cashCollected: 300 })).status, (await anna('GET', '/deliveries')).status], [403, 403]);
    eq('she marks Moses\'s drop delivered', (await evelyn('PUT', `/deliveries/${deliveryId}/status`, { status: 'Delivered', cashCollected: 0 })).body.status, 'Delivered');
    eq('and the hired one failed', (await evelyn('PUT', `/deliveries/${hired.body[0].id}/status`, { status: 'Failed', failureReason: 'Customer not available' })).body.status, 'Failed');
    eq('she removes the failed one, sending the order back to be assigned', (await evelyn('DELETE', `/deliveries/${hired.body[0].id}`)).status, 200);
    eq('the cash stays with the office', (await evelyn('PUT', `/deliveries/${deliveryId}/remit`, {})).status, 403);
    eq('as do the rider\'s spending and the bike\'s finances', [(await evelyn('GET', '/deliveries/expenses')).status, (await evelyn('GET', '/deliveries/finances')).status, (await evelyn('GET', '/deliveries/performance')).status], [403, 403, 403]);
    const cashDrop = await boss('POST', '/deliveries', { saleIds: [seed.annaPendingId], riderId: seed.mosesId });
    await boss('PUT', `/deliveries/${cashDrop.body[0].id}/status`, { status: 'Delivered', cashCollected: 300 });
    await boss('PUT', `/deliveries/${cashDrop.body[0].id}/remit`, {});
    eq('nor can she remove a delivery whose cash the office has confirmed', (await evelyn('DELETE', `/deliveries/${cashDrop.body[0].id}`)).status, 403);
    await boss('DELETE', `/deliveries/${cashDrop.body[0].id}`);

    section('the rest of the team is unchanged');
    eq('Anna still sees only her own', ids(await list(anna)), [seed.annaOutId, seed.annaOwnStockId, seed.annaPaidId].sort());
    eq('and has no team page', (await anna('GET', '/team')).status, 403);
    eq('nor any say over Evelyn\'s orders', (await anna('PUT', `/sales/${seed.evelynSaleId}/consultant`, { consultantId: seed.annaId })).status, 403);

    section('the admin switches it off');
    await boss('PUT', `/consultants/${seed.evelynId}`, { isSupervisor: false });
    eq('she is back to her own orders', ids(await list(evelyn)), [seed.evelynSaleId]);
    eq('and the team page closes', (await evelyn('GET', '/team')).status, 403);
    eq('as do deliveries', (await evelyn('GET', '/deliveries/riders')).status, 403);
    eq('the office can still move an order itself', (await boss('PUT', `/sales/${seed.evelynSaleId}/consultant`, { consultantId: seed.annaId })).status, 200);

    section('an order with a logged change can still be deleted');
    eq('the office deletes the order Evelyn corrected and moved', (await boss('DELETE', `/sales/${seed.annaPendingId}`)).status, 200);
    eq('it is gone, and its change log with it', [await prisma.sale.count({ where: { id: seed.annaPendingId } }), await prisma.saleChangeLog.count({ where: { saleId: seed.annaPendingId } })], [0, 0]);
  },
};
