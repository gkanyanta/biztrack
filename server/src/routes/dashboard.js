const router = require('express').Router();
const { authenticate, requireAdmin } = require('../middleware/auth');
const { calcCommission } = require('../utils/commission');
const { payrollInternals } = require('./payroll');
const { getConsultantPayPeriod } = require('../utils/payPeriod');
const { business_month, business_dayIndex, business_monthBasis } = require('../utils/businessMonth');

router.use(authenticate);

// Consultant self-dashboard — their sales, commission earned, balance
router.get('/consultant', async (req, res) => {
  try {
    if (req.user.role !== 'consultant') return res.status(403).json({ error: 'Consultant access required' });
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const consultantId = req.user.consultantId;
    const consultant = await prisma.consultant.findFirst({ where: { id: consultantId, companyId } });
    if (!consultant) return res.status(404).json({ error: 'Consultant not found' });

    // A consultant is paid by pay cycle, so their figures run by it too, whatever the company
    // counts its own months by.
    const now = new Date();
    const company = await prisma.company.findUnique({ where: { id: companyId }, select: { consultantPayDay: true } });
    const currentCycle = getConsultantPayPeriod(now, company?.consultantPayDay || 11);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const allSales = await prisma.sale.findMany({ where: { consultantId, companyId, status: { not: 'Cancelled' } }, include: { items: true }, orderBy: { date: 'desc' } });
    const cycleSales = allSales.filter(s => { const d = new Date(s.date); return d >= currentCycle.periodFrom && d < currentCycle.periodTo; });
    const todaySales = allSales.filter(s => new Date(s.date) >= todayStart && new Date(s.date) <= todayEnd);

    const sum = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0);
    const productsSoldInCycle = sum(cycleSales, s => s.items.reduce((q, i) => q + i.qty, 0));
    const revenueInCycle = sum(cycleSales, s => parseFloat(s.totalPrice));
    const calcComm = (sales) => calcCommission(consultant.payType, consultant.commissionRate, consultant.tierThreshold, consultant.tierRate, sales);
    const commissionEarnedCycle = calcComm(cycleSales);

    // What customers have paid for the goods on this cycle's orders: the figure commission and
    // the target are measured in. Revenue above is every order's full value, delivery included.
    const collectedInCycle = payrollInternals.payroll_collectedGoods(consultant, allSales, currentCycle);
    const cycleGoal = await prisma.consultantTarget.findFirst({ where: { consultantId, companyId, period: currentCycle.label } });
    const cycleTarget = payrollInternals.payroll_targetProgress(cycleGoal, collectedInCycle);
    const payments = await prisma.commissionPayment.findMany({ where: { consultantId, companyId }, orderBy: { createdAt: 'desc' } });
    const totalProductsSoldAllTime = sum(allSales, s => s.items.reduce((q, i) => q + i.qty, 0));
    const commissionEarnedAllTime = calcComm(allSales);
    const commissionPaid = sum(payments.filter(p => p.type === 'commission'), p => parseFloat(p.amount));
    const allowancePaid = sum(payments.filter(p => p.type === 'allowance'), p => parseFloat(p.amount));
    const advancePaid = sum(payments.filter(p => p.type === 'advance'), p => parseFloat(p.amount));
    // What is owed now is the payslip for the cycle to be paid next: its commission and
    // anything brought forward, less loans and recoveries.
    const pay = await payrollInternals.payroll_consultantPay(prisma, companyId, null);
    const payslip = pay.slips.get(consultantId) || null;
    const balance = payslip ? payslip.balance : 0;
    // Every cycle that has been closed, so they can keep a copy of what they were paid.
    const payslipHistory = await payrollInternals.payroll_payslipHistory(prisma, companyId, consultantId);

    res.json({
      consultant: { id: consultant.id, name: consultant.name, payType: consultant.payType, commissionRate: consultant.commissionRate, tierThreshold: consultant.tierThreshold, tierRate: consultant.tierRate, monthlyAllowance: consultant.monthlyAllowance },
      cycle: { from: currentCycle.periodFrom, to: currentCycle.periodTo, payDate: currentCycle.payDate, label: currentCycle.label },
      today: { ordersCount: todaySales.length, productsSold: sum(todaySales, s => s.items.reduce((q, i) => q + i.qty, 0)), revenue: sum(todaySales, s => parseFloat(s.totalPrice)) },
      thisCycle: { ordersCount: cycleSales.length, productsSold: productsSoldInCycle, revenue: revenueInCycle, collected: collectedInCycle, commissionEarned: commissionEarnedCycle },
      allTime: { ordersCount: allSales.length, productsSold: totalProductsSoldAllTime, commissionEarned: commissionEarnedAllTime, commissionPaid, allowancePaid, advancePaid, balance },
      recentSales: allSales.slice(0, 10).map(s => ({ id: s.id, orderNumber: s.orderNumber, date: s.date, customerName: s.customerName, totalPrice: s.totalPrice, status: s.status, paymentStatus: s.paymentStatus, productsCount: s.items.reduce((q, i) => q + i.qty, 0) })),
      recentPayments: payments.slice(0, 10),
      // The target for the cycle running now, whichever payslip is open.
      target: cycleTarget,
      payslip, payslipHistory,
    });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

// ---- TARGET TRACKER ----
// The dashboard's headline: how the period is going against a target that can be reached.
// A target the admin has set for a period containing today wins. Without one, the target is
// the best of the last three full months plus ten percent, which asks for a record month
// without asking for the impossible. Profit and cash sit beside revenue, because a month
// can sell more and still keep less. (mirrored between api/index.js and
// server/src/routes/dashboard.js)
const TRACKER_UPLIFT = 0.10;
const TRACKER_AD_CATEGORY = 'Facebook Ads';

async function dashboard_targetTracker(prisma, companyId) {
  const now = new Date();
  // "Month" is the company's business month: calendar, or its pay cycle.
  const { basis, payDay } = await business_monthBasis(prisma, companyId);
  const monthOf = (back) => business_month(basis, payDay, now, back);
  const monthStart = (back) => monthOf(back).from;
  const num = (v) => parseFloat(v || 0) || 0;
  const r2 = (n) => Math.round(n * 100) / 100;

  const activeTargets = await prisma.salesTarget.findMany({ where: { companyId, periodStart: { lte: now }, periodEnd: { gte: now } } });
  // The shortest period containing today is the most specific one.
  activeTargets.sort((a, b) => (a.periodEnd - a.periodStart) - (b.periodEnd - b.periodStart));
  const activeTarget = activeTargets[0] || null;
  const periodStart = activeTarget ? new Date(activeTarget.periodStart) : monthStart(0);
  const periodEnd = activeTarget ? new Date(activeTarget.periodEnd) : new Date(monthOf(0).to.getTime() - 1);

  const historyFrom = monthStart(3);
  const from = periodStart < historyFrom ? periodStart : historyFrom;
  const [sales, expenses] = await Promise.all([
    prisma.sale.findMany({
      where: { companyId, status: { not: 'Cancelled' }, date: { gte: from, lte: periodEnd } },
      select: { date: true, totalPrice: true, amountPaid: true, shippingCost: true, items: { select: { qty: true, costPrice: true } } },
    }),
    prisma.expense.findMany({
      where: { companyId, category: { not: 'Stock Purchase' }, date: { gte: from, lte: periodEnd } },
      select: { date: true, amount: true, category: true },
    }),
  ]);
  const between = (rows, a, b) => rows.filter(r => new Date(r.date) >= a && new Date(r.date) <= b);
  const revenueOf = (rows) => rows.reduce((s, r) => s + num(r.totalPrice), 0);
  const adsOf = (rows) => rows.filter(e => e.category === TRACKER_AD_CATEGORY).reduce((s, e) => s + num(e.amount), 0);

  // The last three full months, newest first.
  const months = [1, 2, 3].map(back => {
    const a = monthStart(back), b = new Date(monthStart(back - 1).getTime() - 1);
    const rows = between(sales, a, b);
    return {
      month: monthOf(back).key, name: monthOf(back).name, short: monthOf(back).short,
      revenue: revenueOf(rows), orders: rows.length, adSpend: adsOf(between(expenses, a, b)),
    };
  });
  const best = months.reduce((top, m) => (m.revenue > top.revenue ? m : top), months[0]);
  const defaultTarget = Math.round((best.revenue * (1 + TRACKER_UPLIFT)) / 1000) * 1000;

  const periodSales = between(sales, periodStart, periodEnd);
  const periodExpenses = between(expenses, periodStart, periodEnd);
  const periodRevenue = revenueOf(periodSales);
  const periodOrders = periodSales.length;
  const thisMonthSales = between(sales, monthStart(0), now);

  const growthTarget = activeTarget ? num(activeTarget.revenueTarget) : defaultTarget;
  const remainingToTarget = Math.max(0, growthTarget - periodRevenue);
  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  const periodTotalDays = Math.max(1, Math.ceil((periodEnd - periodStart) / MS_PER_DAY));
  const periodDayIdx = Math.min(periodTotalDays, Math.max(1, Math.ceil((now - periodStart) / MS_PER_DAY)));
  const daysLeft = Math.max(0, periodTotalDays - periodDayIdx);
  const dailyRevenueRate = periodRevenue / periodDayIdx;

  const cogs = periodSales.reduce((s, r) => s + r.items.reduce((x, i) => x + num(i.costPrice) * i.qty, 0), 0);
  const deliveryCost = periodSales.reduce((s, r) => s + num(r.shippingCost), 0);
  const grossProfit = periodRevenue - cogs - deliveryCost;
  const expensesTotal = periodExpenses.reduce((s, e) => s + num(e.amount), 0);
  const adSpend = adsOf(periodExpenses);
  const collected = periodSales.reduce((s, r) => s + Math.min(num(r.amountPaid), num(r.totalPrice)), 0);
  // What a kwacha of advertising has brought in lately, to judge this period's spend against.
  const recentAds = months.reduce((s, m) => s + m.adSpend, 0);
  const recentRevenuePerAdKwacha = recentAds > 0 ? months.reduce((s, m) => s + m.revenue, 0) / recentAds : null;

  return {
    thisMonthRevenue: revenueOf(thisMonthSales), thisMonthOrders: thisMonthSales.length,
    lastMonthRevenue: months[0].revenue, lastMonthOrders: months[0].orders,
    periodRevenue, periodOrders, periodStart, periodEnd, periodTotalDays, periodDayIdx,
    activeTarget: activeTarget ? { id: activeTarget.id, label: activeTarget.label, periodStart: activeTarget.periodStart, periodEnd: activeTarget.periodEnd, revenueTarget: activeTarget.revenueTarget, savingsRate: activeTarget.savingsRate } : null,
    targetBasis: activeTarget ? null : { month: best.month, name: best.name, revenue: best.revenue, upliftPercent: TRACKER_UPLIFT * 100 },
    monthBasis: basis, monthName: monthOf(0).name, lastMonthName: monthOf(1).name,
    recentMonths: months,
    growthTarget, growthProgress: growthTarget > 0 ? Math.min(100, (periodRevenue / growthTarget) * 100) : 0,
    remainingToTarget, daysLeft, dailyRevenueRate,
    dailyTargetNeeded: daysLeft > 0 ? remainingToTarget / daysLeft : remainingToTarget,
    projectedMonthRevenue: dailyRevenueRate * periodTotalDays,
    projectedMonthOrders: Math.round((periodOrders / periodDayIdx) * periodTotalDays),
    profit: {
      grossProfit: r2(grossProfit), expenses: r2(expensesTotal), netProfit: r2(grossProfit - expensesTotal),
      adSpend: r2(adSpend), wages: r2(periodExpenses.filter(e => e.category === 'Salaries & Wages').reduce((s, e) => s + num(e.amount), 0)),
      collected: r2(collected), unpaid: r2(periodRevenue - collected),
      adShareOfGrossProfit: grossProfit > 0 ? r2((adSpend / grossProfit) * 100) : null,
      revenuePerAdKwacha: adSpend > 0 ? r2(periodRevenue / adSpend) : null,
      recentRevenuePerAdKwacha: recentRevenuePerAdKwacha === null ? null : r2(recentRevenuePerAdKwacha),
      adsToCloseGap: recentRevenuePerAdKwacha && remainingToTarget > 0 ? r2(remainingToTarget / recentRevenuePerAdKwacha) : 0,
    },
  };
}

router.get('/', requireAdmin, async (req, res) => {
  try {
    const prisma = req.app.locals.prisma;
    const companyId = req.user.companyId;
    const { from, to } = req.query;

    const dateFilter = { companyId };
    if (from || to) { dateFilter.date = {}; if (from) dateFilter.date.gte = new Date(from); if (to) dateFilter.date.lte = new Date(to + 'T23:59:59.999Z'); }

    const saleCOGS = (s) => s.items.reduce((sum, i) => sum + (parseFloat(i.costPrice) * i.qty), 0);
    // "Month" is the company's business month: calendar, or its pay cycle.
    const { basis, payDay } = await business_monthBasis(prisma, companyId);
    const now = new Date();
    const bmNow = business_month(basis, payDay, now), bmLast = business_month(basis, payDay, now, 1);
    const bmShort = {};
    const bmKey = (date) => { const m = business_month(basis, payDay, date); bmShort[m.key] = m.short; return m.key; };

    const sales = await prisma.sale.findMany({ where: { status: { not: 'Cancelled' }, ...dateFilter }, include: { items: true } });
    const totalRevenue = sales.reduce((sum, s) => sum + parseFloat(s.totalPrice), 0);
    const totalCOGS = sales.reduce((sum, s) => sum + saleCOGS(s), 0);
    const totalShippingCost = sales.reduce((sum, s) => sum + parseFloat(s.shippingCost), 0);
    // totalPrice already carries the delivery charge and the discount; only the fare comes off.
    const grossProfit = totalRevenue - totalCOGS - totalShippingCost;

    // 'Stock Purchase' expenses are cash-outflow tracking only — COGS above already
    // accounts for cost of goods at time of sale, so including both would double-count.
    const expenses = await prisma.expense.findMany({ where: { ...dateFilter, category: { not: 'Stock Purchase' } } });
    const totalExpenses = expenses.reduce((sum, e) => sum + parseFloat(e.amount), 0);
    const netProfit = grossProfit - totalExpenses;

    const adExpenses = expenses.filter(e => e.category === 'Facebook Ads');
    const adSpend = adExpenses.reduce((sum, e) => sum + parseFloat(e.amount), 0);
    const roas = adSpend > 0 ? totalRevenue / adSpend : 0;
    const totalOrders = sales.length;
    const avgOrderValue = totalOrders > 0 ? totalRevenue / totalOrders : 0;
    const profitMargin = totalCOGS > 0 ? (netProfit / totalCOGS) * 100 : 0;

    const monthlyData = {};
    sales.forEach(s => { const month = bmKey(s.date); if (!monthlyData[month]) monthlyData[month] = { revenue: 0, cogs: 0, fares: 0, expenses: 0, orders: 0 }; monthlyData[month].revenue += parseFloat(s.totalPrice); monthlyData[month].cogs += saleCOGS(s); monthlyData[month].fares += parseFloat(s.shippingCost); monthlyData[month].orders += 1; });
    expenses.forEach(e => { const month = bmKey(e.date); if (!monthlyData[month]) monthlyData[month] = { revenue: 0, cogs: 0, fares: 0, expenses: 0, orders: 0 }; monthlyData[month].expenses += parseFloat(e.amount); });
    const monthlySummary = Object.entries(monthlyData).sort(([a], [b]) => a.localeCompare(b)).map(([month, data]) => ({ month, label: bmShort[month], revenue: data.revenue, profit: data.revenue - data.cogs - data.fares - data.expenses, expenses: data.expenses, orders: data.orders }));

    const expenseByCategory = {};
    expenses.forEach(e => { if (!expenseByCategory[e.category]) expenseByCategory[e.category] = 0; expenseByCategory[e.category] += parseFloat(e.amount); });

    const productSales = {};
    sales.forEach(s => { s.items.forEach(i => { if (!productSales[i.productId]) productSales[i.productId] = { revenue: 0, qty: 0 }; productSales[i.productId].revenue += parseFloat(i.totalPrice); productSales[i.productId].qty += i.qty; }); });
    const productIds = Object.keys(productSales);
    const products = productIds.length > 0 ? await prisma.product.findMany({ where: { id: { in: productIds }, companyId } }) : [];
    const topProducts = products.map(p => ({ name: p.name, revenue: productSales[p.id].revenue, qty: productSales[p.id].qty })).sort((a, b) => b.revenue - a.revenue).slice(0, 5);

    // Velocity-aware restock alert: a static reorderLevel comparison misses fast movers
    // whose reorder level was set too low for how quickly they actually sell.
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const [allActiveProducts, velocityRows] = await Promise.all([
      prisma.product.findMany({ where: { isActive: true, companyId }, select: { id: true, name: true, sku: true, stock: true, reorderLevel: true } }),
      prisma.saleItem.groupBy({ by: ['productId'], where: { sale: { companyId, date: { gte: ninetyDaysAgo }, status: { not: 'Cancelled' } } }, _sum: { qty: true } }),
    ]);
    const velocityMap = new Map(velocityRows.map(v => [v.productId, v._sum.qty || 0]));
    const URGENCY_RANK = { out: 0, critical: 1, low: 2, watch: 3 };
    const lowStockProducts = allActiveProducts.map(p => {
      const unitsSold90d = velocityMap.get(p.id) || 0;
      const dailyVelocity = unitsSold90d / 90;
      const daysOfCover = dailyVelocity > 0 ? Math.round(p.stock / dailyVelocity) : null;
      let urgency = null;
      if (p.stock === 0 && unitsSold90d > 0) urgency = 'out';
      else if (p.stock > 0 && daysOfCover !== null && daysOfCover < 7) urgency = 'critical';
      else if (p.stock > 0 && daysOfCover !== null && daysOfCover < 14) urgency = 'low';
      else if (p.stock <= p.reorderLevel) urgency = 'watch';
      return { id: p.id, name: p.name, sku: p.sku, stock: p.stock, reorderLevel: p.reorderLevel, unitsSold90d, daysOfCover, urgency };
    }).filter(p => p.urgency)
      .sort((a, b) => {
        if (URGENCY_RANK[a.urgency] !== URGENCY_RANK[b.urgency]) return URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency];
        // Out-of-stock items all have daysOfCover 0, so rank by past sales volume instead —
        // a product that sold 35 units is a bigger miss than one that sold 1.
        if (a.urgency === 'out') return b.unitsSold90d - a.unitsSold90d;
        return (a.daysOfCover ?? 9999) - (b.daysOfCover ?? 9999) || a.stock - b.stock;
      })
      .slice(0, 20);
    const pendingOrders = await prisma.sale.count({ where: { companyId, status: { in: ['Pending', 'Confirmed'] } } });

    // Cash-type orders sitting unpaid/partial — Credit sales are excluded since they're
    // expected to be outstanding and already tracked via the Credit Tracker's aging view.
    const unpaidCashWhere = { companyId, paymentType: 'Cash', paymentStatus: { in: ['Unpaid', 'Partial'] }, status: { not: 'Cancelled' } };
    const [unpaidCashRows, unpaidCashAgg] = await Promise.all([
      prisma.sale.findMany({
        where: unpaidCashWhere,
        select: { id: true, orderNumber: true, customerName: true, customerPhone: true, totalPrice: true, amountPaid: true, paymentStatus: true, date: true, consultant: { select: { name: true } } },
        orderBy: { date: 'asc' },
        take: 20,
      }),
      prisma.sale.aggregate({ where: unpaidCashWhere, _count: true, _sum: { totalPrice: true, amountPaid: true } }),
    ]);
    const unpaidCashOrders = unpaidCashRows.map(s => ({
      id: s.id, orderNumber: s.orderNumber, customerName: s.customerName || 'Unknown', customerPhone: s.customerPhone,
      balance: parseFloat(s.totalPrice) - parseFloat(s.amountPaid), paymentStatus: s.paymentStatus, date: s.date,
      consultantName: s.consultant?.name || null,
    }));
    const unpaidCashCount = unpaidCashAgg._count;
    const unpaidCashTotal = parseFloat(unpaidCashAgg._sum.totalPrice || 0) - parseFloat(unpaidCashAgg._sum.amountPaid || 0);

    // ---- GROWTH TRACKER ----
    const thisMonthStart2 = bmNow.from;
    const lastMonthStart = bmLast.from;
    const lastMonthEnd = new Date(bmLast.to.getTime() - 1);
    // This business month's orders, whatever date range the dashboard is showing.
    const monthSales = await prisma.sale.findMany({ where: { companyId, status: { not: 'Cancelled' }, date: { gte: bmNow.from, lt: bmNow.to } }, include: { items: true } });

    const lastMonthSales = await prisma.sale.findMany({ where: { companyId, status: { not: 'Cancelled' }, date: { gte: lastMonthStart, lte: lastMonthEnd } }, include: { items: true } });
    const lastMonthRevenue = lastMonthSales.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
    const lastMonthOrders = lastMonthSales.length;

    // Active user-defined target: shortest period containing today
    const activeTargets = await prisma.salesTarget.findMany({ where: { companyId, periodStart: { lte: now }, periodEnd: { gte: now } } });
    activeTargets.sort((a, b) => (a.periodEnd - a.periodStart) - (b.periodEnd - b.periodStart));
    const activeTarget = activeTargets[0] || null;

    // Period window: user-defined target's period if set, otherwise current month
    const periodStart = activeTarget ? new Date(activeTarget.periodStart) : thisMonthStart2;
    const periodEnd = activeTarget ? new Date(activeTarget.periodEnd) : new Date(bmNow.to.getTime() - 1);
    const periodSales = await prisma.sale.findMany({ where: { companyId, status: { not: 'Cancelled' }, date: { gte: periodStart, lte: periodEnd } }, include: { items: true } });
    const periodRevenue = periodSales.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
    const periodOrders = periodSales.length;
    const periodCOGS = periodSales.reduce((s, r) => s + saleCOGS(r), 0);

    // Legacy "this month" still used by reinvestment math below
    const currentMonthSales = monthSales;
    const thisMonthRevenue2 = currentMonthSales.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
    const thisMonthOrders = currentMonthSales.length;
    const thisMonthCOGS2 = currentMonthSales.reduce((s, r) => s + saleCOGS(r), 0);

    const growth = await dashboard_targetTracker(prisma, companyId);

    // ---- DAILY SAVINGS (rate from active target, fallback 25% of daily gross profit) ----
    const SAVINGS_RATE = activeTarget ? parseFloat(activeTarget.savingsRate) : 0.25;
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const todaySales = await prisma.sale.findMany({ where: { companyId, status: { not: 'Cancelled' }, date: { gte: todayStart, lte: todayEnd } }, include: { items: true } });
    const todayRevenue = todaySales.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
    const todayCOGS = todaySales.reduce((s, r) => s + saleCOGS(r), 0);
    const todayShippingCost = todaySales.reduce((s, r) => s + parseFloat(r.shippingCost), 0);
    const todayGrossProfit = todayRevenue - todayCOGS - todayShippingCost;
    const todaySavings = Math.max(0, todayGrossProfit * SAVINGS_RATE);
    const todayReinvest = Math.max(0, todayGrossProfit - todaySavings);

    const thisMonthSales = monthSales;
    const thisMonthRevenue = thisMonthSales.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
    const thisMonthCOGS = thisMonthSales.reduce((s, r) => s + saleCOGS(r), 0);
    const thisMonthShippingCost = thisMonthSales.reduce((s, r) => s + parseFloat(r.shippingCost), 0);
    const thisMonthGrossProfit = thisMonthRevenue - thisMonthCOGS - thisMonthShippingCost;
    const thisMonthSavingsTotal = Math.max(0, thisMonthGrossProfit * SAVINGS_RATE);
    const dayOfMonth = business_dayIndex(bmNow, now);

    const savings = {
      rate: SAVINGS_RATE,
      today: { revenue: todayRevenue, grossProfit: todayGrossProfit, savings: todaySavings, reinvest: todayReinvest, orders: todaySales.length },
      thisMonth: { grossProfit: thisMonthGrossProfit, totalSavings: thisMonthSavingsTotal, totalReinvest: Math.max(0, thisMonthGrossProfit - thisMonthSavingsTotal), daysWithSales: [...new Set(thisMonthSales.map(s => s.date.toISOString().slice(0, 10)))].length },
      avgDailySavings: dayOfMonth > 0 ? thisMonthSavingsTotal / dayOfMonth : 0
    };

    // ---- CONSULTANT IMPACT ----
    const calcComm = (c, cSales) => calcCommission(c.payType, c.commissionRate, c.tierThreshold, c.tierRate, cSales);
    const consultants2 = await prisma.consultant.findMany({ where: { companyId, isStockLocation: false } });
    let consultantImpact = null;
    if (consultants2.length > 0) {
      const consultantSales2 = currentMonthSales.filter(s => s.consultantId);
      const directSales2 = currentMonthSales.filter(s => !s.consultantId);
      const consultantRevenue2 = consultantSales2.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
      const directRevenue2 = directSales2.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
      const consultantCOGS2 = consultantSales2.reduce((s, r) => s + saleCOGS(r), 0);
      const consultantGrossProfit2 = consultantRevenue2 - consultantCOGS2;
      const commPayments = await prisma.commissionPayment.findMany({ where: { companyId } });
      const byConsultant = consultants2.map(c => {
        const cSales = consultantSales2.filter(s => s.consultantId === c.id);
        const cTotal = cSales.length;
        const cProdSold = cSales.reduce((s, r) => s + r.items.reduce((q, i) => q + i.qty, 0), 0);
        const cRev = cSales.reduce((s, r) => s + parseFloat(r.totalPrice), 0);
        const cCOGS = cSales.reduce((s, r) => s + saleCOGS(r), 0);
        const cGP = cRev - cCOGS;
        const cComm = calcComm(c, cSales);
        const cPaid = commPayments.filter(p => p.consultantId === c.id && p.type === 'commission').reduce((s, p) => s + parseFloat(p.amount), 0);
        const cAllPaid = commPayments.filter(p => p.consultantId === c.id && p.type === 'allowance').reduce((s, p) => s + parseFloat(p.amount), 0);
        const cAdvPaid = commPayments.filter(p => p.consultantId === c.id && p.type === 'advance').reduce((s, p) => s + parseFloat(p.amount), 0);
        return { id: c.id, name: c.name, isActive: c.isActive, totalSales: cTotal, productsSold: cProdSold, revenue: cRev, grossProfit: cGP, commissionEarned: cComm, commissionPaid: cPaid, allowancePaid: cAllPaid, advancePaid: cAdvPaid, netProfit: cGP - cComm, avgOrderValue: cTotal > 0 ? cRev / cTotal : 0, balance: cComm - cPaid - cAdvPaid };
      });
      const totalCommEarned = byConsultant.reduce((s, c) => s + c.commissionEarned, 0);
      consultantImpact = {
        totalConsultants: consultants2.filter(c => c.isActive).length,
        consultantSalesCount: consultantSales2.length, directSalesCount: directSales2.length,
        consultantRevenue: consultantRevenue2, directRevenue: directRevenue2,
        consultantGrossProfit: consultantGrossProfit2, totalCommissionEarned: totalCommEarned,
        totalCommissionCost: totalCommEarned + consultants2.reduce((s, c) => s + parseFloat(c.monthlyAllowance), 0),
        netProfitAfterCommission: consultantGrossProfit2 - totalCommEarned,
        consultantSharePercent: thisMonthOrders > 0 ? (consultantSales2.length / thisMonthOrders) * 100 : 0,
        revenueSharePercent: thisMonthRevenue > 0 ? (consultantRevenue2 / thisMonthRevenue) * 100 : 0,
        byConsultant,
      };
    }

    res.json({ totalRevenue, totalCOGS, grossProfit, totalExpenses, netProfit, totalOrders, avgOrderValue, adSpend, roas, profitMargin, monthlySummary, expenseByCategory, topProducts, lowStockProducts, pendingOrders, unpaidCashOrders, unpaidCashCount, unpaidCashTotal, growth, savings, consultantImpact,
      businessMonth: { basis, payDay, current: { name: bmNow.name, short: bmNow.short }, previous: { name: bmLast.name, short: bmLast.short } } });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Something went wrong' }); }
});

module.exports = router;
