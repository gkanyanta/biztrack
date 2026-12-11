import axios from 'axios';

const api = axios.create({
  baseURL: '/api/v1',
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('biztrack_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    // A wrong password on the login form is a 401 too; let the form show the error instead of
    // reloading /login, which wiped the message and looked like an endless loop.
    const isLoginAttempt = err.config?.url === '/auth/login';
    if (err.response?.status === 401 && !isLoginAttempt) {
      localStorage.removeItem('biztrack_token');
      localStorage.removeItem('biztrack_user');
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

// Auth
export const login = (data) => api.post('/auth/login', data);
export const register = (data) => api.post('/auth/register', data);
export const getMe = () => api.get('/auth/me');

// Products
export const getProducts = (params) => api.get('/products', { params });
export const getProduct = (id) => api.get(`/products/${id}`);
export const createProduct = (data) => api.post('/products', data);
export const updateProduct = (id, data) => api.put(`/products/${id}`, data);
export const deleteProduct = (id) => api.delete(`/products/${id}`);
export const bulkRestock = (items) => api.post('/products/restock', { items });
export const getStockLog = (id) => api.get(`/products/${id}/stock-log`);
export const getCategories = () => api.get('/products/meta/categories');
export const getProductGroups = () => api.get('/products/groups');
export const createProductGroup = (data) => api.post('/products/groups', data);
export const updateProductGroup = (id, data) => api.put(`/products/groups/${id}`, data);

// Sales
export const getSales = (params) => api.get('/sales', { params });
export const getSale = (id) => api.get(`/sales/${id}`);
export const createSale = (data) => api.post('/sales', data);
export const updateSale = (id, data) => api.put(`/sales/${id}`, data);
export const updateSaleStatus = (id, status) => api.put(`/sales/${id}/status`, { status });
export const deleteSale = (id) => api.delete(`/sales/${id}`);
export const recordCreditPayment = (saleId, data) => api.post(`/sales/${saleId}/payments`, data);
export const getCreditPayments = (saleId) => api.get(`/sales/${saleId}/payments`);
export const getCreditSummary = () => api.get('/sales/credit/summary');
export const getNewOrderNotifications = (since) => api.get('/sales/notifications/new', { params: { since } });
export const sendReminder = (saleId, data) => api.post(`/sales/${saleId}/reminders`, data);
export const getSaleReceipt = (id) => api.get(`/sales/${id}/receipt`);
export const updateSalePayment = (id, data) => api.put(`/sales/${id}/payment`, data);
export const getDailySalesReport = (params) => api.get('/sales/reports/daily', { params });

// Quotes
export const getQuotes = (params) => api.get('/quotes', { params });
export const getQuote = (id) => api.get(`/quotes/${id}`);
export const createQuote = (data) => api.post('/quotes', data);
export const updateQuote = (id, data) => api.put(`/quotes/${id}`, data);
export const updateQuoteStatus = (id, status) => api.put(`/quotes/${id}/status`, { status });
export const convertQuoteToSale = (id) => api.post(`/quotes/${id}/convert`);
export const deleteQuote = (id) => api.delete(`/quotes/${id}`);
export const getQuotePdfData = (id) => api.get(`/quotes/${id}/pdf-data`);

// Expenses
export const getExpenses = (params) => api.get('/expenses', { params });
export const createExpense = (data) => api.post('/expenses', data);
export const updateExpense = (id, data) => api.put(`/expenses/${id}`, data);
export const deleteExpense = (id) => api.delete(`/expenses/${id}`);

// Customers
export const getCustomers = (params) => api.get('/customers', { params });
export const getCustomer = (id) => api.get(`/customers/${id}`);
export const createCustomer = (data) => api.post('/customers', data);
export const updateCustomer = (id, data) => api.put(`/customers/${id}`, data);
export const deleteCustomer = (id) => api.delete(`/customers/${id}`);
export const getCustomerOrders = (id) => api.get(`/customers/${id}/orders`);

// Shipping Rates
export const getShippingRates = () => api.get('/shipping-rates');
export const createShippingRate = (data) => api.post('/shipping-rates', data);
export const updateShippingRate = (id, data) => api.put(`/shipping-rates/${id}`, data);
export const deleteShippingRate = (id) => api.delete(`/shipping-rates/${id}`);

// Dashboard & Reports
export const getDashboard = (params) => api.get('/dashboard', { params });
export const getConsultantDashboard = () => api.get('/dashboard/consultant');
export const getGrowthReport = () => api.get('/reports/growth');
export const getPnlReport = (params) => api.get('/reports/pnl', { params });
export const getSalesReport = (params) => api.get('/reports/sales', { params });
export const getExpenseReport = (params) => api.get('/reports/expenses', { params });
export const getMoneySplits = (params) => api.get('/reports/money-splits', { params });
export const getProductReport = (params) => api.get('/reports/products', { params });
export const getCustomerReport = (params) => api.get('/reports/customers', { params });
export const getCreditReport = () => api.get('/reports/credit');
export const getInventoryReport = () => api.get('/reports/inventory');
export const exportCSV = (type, params) => api.get('/reports/export/csv', {
  params: { type, ...params },
  responseType: type === 'pnl' ? 'blob' : 'text'
});

// Sales Targets
export const getTargets = () => api.get('/targets');
export const getActiveTarget = () => api.get('/targets/active');
export const createTarget = (data) => api.post('/targets', data);
export const updateTarget = (id, data) => api.put(`/targets/${id}`, data);
export const deleteTarget = (id) => api.delete(`/targets/${id}`);

// Consultants
export const getConsultants = (params) => api.get('/consultants', { params });
export const getConsultant = (id, params) => api.get(`/consultants/${id}`, { params });
export const createConsultant = (data) => api.post('/consultants', data);
export const updateConsultant = (id, data) => api.put(`/consultants/${id}`, data);
export const deleteConsultant = (id) => api.delete(`/consultants/${id}`);
export const getCommissionSummary = (params) => api.get('/consultants/commission-summary', { params });
export const getPayReview = (params) => api.get('/consultants/pay-review', { params });
export const recordCommissionPayment = (consultantId, data) => api.post(`/consultants/${consultantId}/payments`, data);
export const getCommissionPayments = (consultantId) => api.get(`/consultants/${consultantId}/payments`);
export const getConsultantStock = (consultantId) => api.get(`/consultants/${consultantId}/stock`);
export const transferStockToConsultant = (consultantId, data) => api.post(`/consultants/${consultantId}/stock/transfer`, data);
export const returnStockFromConsultant = (consultantId, data) => api.post(`/consultants/${consultantId}/stock/return`, data);
export const getStockTransfers = (consultantId) => api.get(`/consultants/${consultantId}/stock/transfers`);
export const getMyConsultantStock = () => api.get('/consultants/me/stock');
export const getMyConsultantTransfers = () => api.get('/consultants/me/transfers');
export const createConsultantLogin = (consultantId, data) => api.post(`/consultants/${consultantId}/login`, data);
export const resetConsultantPassword = (consultantId, data) => api.post(`/consultants/${consultantId}/reset-password`, data);
export const revokeConsultantLogin = (consultantId) => api.delete(`/consultants/${consultantId}/login`);
export const getStockLocations = () => api.get('/consultants/stock-locations');
export const createStockLocation = (data) => api.post('/consultants/stock-locations', data);
export const getStockAllocations = () => api.get('/consultants/stock-allocations');
export const returnStockFromLocation = (locationId, data) => api.post(`/consultants/${locationId}/stock/return`, data);

// Staff (non-consultant logins, e.g. inventory role)
export const getStaff = () => api.get('/staff');
export const createStaff = (data) => api.post('/staff', data);
export const resetStaffPassword = (id, data) => api.post(`/staff/${id}/reset-password`, data);
export const deleteStaff = (id) => api.delete(`/staff/${id}`);

// Store (public)
export const getStoreInfo = (slug) => api.get(`/store/${slug}/info`);
export const getMetaFeedReport = () => api.get('/products/meta-feed');
export const getStoreProducts = (slug, params) => api.get(`/store/${slug}/products`, { params });
export const placeStoreOrder = (slug, data) => api.post(`/store/${slug}/order`, data);
export const verifyStorePayment = (slug, data) => api.post(`/store/${slug}/verify-payment`, data);
export const getPaymentStatus = (slug, saleId) => api.get(`/store/${slug}/payment-status/${saleId}`);

// Inventory
export const getInventory = (params) => api.get('/inventory', { params });

// Superadmin
export const getSuperadminStats = () => api.get('/superadmin/stats');
export const getCompanies = () => api.get('/superadmin/companies');
export const getCompanyDetail = (id) => api.get(`/superadmin/companies/${id}`);
export const createCompanyAdmin = (data) => api.post('/superadmin/companies', data);
export const updateCompany = (id, data) => api.put(`/superadmin/companies/${id}`, data);
export const toggleCompanyStatus = (id) => api.put(`/superadmin/companies/${id}/toggle-status`);
export const deleteCompany = (id) => api.delete(`/superadmin/companies/${id}`);
export const uploadCompanyLogo = (id, logo) => api.put(`/superadmin/companies/${id}/logo`, { logo });
export const addCompanyUser = (id, data) => api.post(`/superadmin/companies/${id}/users`, data);
export const resetAdminPassword = (userId, data) => api.post(`/superadmin/users/${userId}/reset-password`, data);

// ZRA Smart Invoice — the superadmin sets it up per company; the company sees what has not gone through.
export const getCompanyZra = (id) => api.get(`/superadmin/companies/${id}/zra`);
export const saveCompanyZra = (id, data) => api.put(`/superadmin/companies/${id}/zra`, data);
export const initialiseCompanyZra = (id) => api.post(`/superadmin/companies/${id}/zra/initialise`);
export const getZraStatus = () => api.get('/zra/status');
export const retryZra = () => api.post('/zra/retry');
export const retryZraDocument = (id) => api.post(`/zra/documents/${id}/retry`);

// Settings
export const getSettings = () => api.get('/settings');
export const updateSettings = (data) => api.put('/settings', data);

// Deliveries & riders
export const getRiders = (params) => api.get('/deliveries/riders', { params });
export const createRider = (data) => api.post('/deliveries/riders', data);
export const updateRider = (id, data) => api.put(`/deliveries/riders/${id}`, data);
export const createRiderLogin = (id, data) => api.post(`/deliveries/riders/${id}/login`, data);
// A date looks back at a day already worked; without one it is today.
export const getMyRuns = (date) => api.get('/deliveries/my/runs', { params: date ? { date } : undefined });
export const getUnassignedOrders = (params) => api.get('/deliveries/unassigned', { params });
export const getDeliveries = (params) => api.get('/deliveries', { params });
export const assignDeliveries = (data) => api.post('/deliveries', data);
export const updateDeliveryStatus = (id, data) => api.put(`/deliveries/${id}/status`, data);
// Takes { riderId, courier, courierRef } — choosing who carries a delivery is the same decision
// whether it is being assigned for the first time or handed to somebody else.
export const reassignDelivery = (id, data) => api.put(`/deliveries/${id}/rider`, data);
export const remitDeliveryCash = (id, cashRemitted) => api.put(`/deliveries/${id}/remit`, { cashRemitted });
export const deleteDelivery = (id) => api.delete(`/deliveries/${id}`);
export const getDeliveryPerformance = (params) => api.get('/deliveries/performance', { params });

// Payroll — salaried staff and consultants in one view
export const getPayrollSummary = (params) => api.get('/payroll/summary', { params });
export const getStaffMembers = (params) => api.get('/payroll/staff', { params });
export const createStaffMember = (data) => api.post('/payroll/staff', data);
export const updateStaffMember = (id, data) => api.put(`/payroll/staff/${id}`, data);
export const deleteStaffMember = (id) => api.delete(`/payroll/staff/${id}`);
export const getStaffPayments = (id) => api.get(`/payroll/staff/${id}/payments`);
export const payStaffMember = (id, data) => api.post(`/payroll/staff/${id}/payments`, data);
export const deleteStaffPayment = (id) => api.delete(`/payroll/payments/${id}`);
// Pay runs — one cycle's payslips, the loans deducted on them and the adjustments added to them
export const getPayRun = (params) => api.get('/payroll/run', { params });
export const finalisePayRun = (period) => api.post('/payroll/run/finalise', { period });
export const reopenPayRun = (period) => api.post('/payroll/run/reopen', { period });
export const payPayslip = (id, data) => api.post(`/payroll/payslips/${id}/payments`, data);
export const payAllPayslips = (data) => api.post('/payroll/run/pay-all', data);
export const getPayrollDue = () => api.get('/payroll/due');
export const deletePayslipPayment = (id, paymentId) => api.delete(`/payroll/payslips/${id}/payments/${paymentId}`);
export const createPayAdjustment = (data) => api.post('/payroll/adjustments', data);
export const deletePayAdjustment = (id) => api.delete(`/payroll/adjustments/${id}`);
export const releasePayAdjustment = (id, period) => api.post(`/payroll/adjustments/${id}/release`, { period });
export const getLoans = () => api.get('/payroll/loans');
export const getMyAdvances = () => api.get('/advances/mine');
export const requestAdvance = (data) => api.post('/advances/mine', data);
export const withdrawAdvance = (id) => api.post(`/advances/mine/${id}/withdraw`);
export const getAdvanceRequests = () => api.get('/advances');
export const getAdvanceSummary = () => api.get('/advances/summary');
// The sales supervisor: the team at a glance, and the two logged changes to a team member's order
export const getTeam = () => api.get('/team');
export const changeSaleDetails = (id, data) => api.put(`/sales/${id}/details`, data);
export const reassignSale = (id, consultantId) => api.put(`/sales/${id}/consultant`, { consultantId });
export const getOrderQueries = (params) => api.get('/order-queries', { params });
export const getOrderQuerySummary = () => api.get('/order-queries/summary');
export const raiseOrderQuery = (saleId, message) => api.post('/order-queries', { saleId, message });
export const replyOrderQuery = (id, message) => api.post(`/order-queries/${id}/messages`, { message });
export const closeOrderQuery = (id) => api.post(`/order-queries/${id}/close`);
export const approveAdvance = (id, data) => api.post(`/advances/${id}/approve`, data);
export const declineAdvance = (id, data) => api.post(`/advances/${id}/decline`, data);
export const payAdvance = (id, data) => api.post(`/advances/${id}/pay`, data);
export const createLoan = (data) => api.post('/payroll/loans', data);
export const updateLoan = (id, data) => api.put(`/payroll/loans/${id}`, data);
export const deleteLoan = (id) => api.delete(`/payroll/loans/${id}`);
export const setLoanInstalment = (id, data) => api.put(`/payroll/loans/${id}/instalment`, data);
export const setConsultantTarget = (data) => api.put('/payroll/targets', data);
export const deleteConsultantTarget = (id) => api.delete(`/payroll/targets/${id}`);

// The rider's own money — what he collects, what he lays out, and his daily account
export const getMyRiderAccount = () => api.get('/deliveries/my/account');
export const getMyRiderExpenses = () => api.get('/deliveries/my/expenses');
export const logMyRiderExpense = (data) => api.post('/deliveries/my/expenses', data);
export const deleteMyRiderExpense = (id) => api.delete(`/deliveries/my/expenses/${id}`);
export const getMyDailyReport = (date) => api.get('/deliveries/my/report', { params: { date } });
export const submitMyDailyReport = (data) => api.post('/deliveries/my/report', data);
export const getMyDailyReports = () => api.get('/deliveries/my/reports');

// Admin review of the above, plus the delivery finances dashboard
export const getRiderExpenses = (params) => api.get('/deliveries/expenses', { params });
export const updateRiderExpense = (id, data) => api.put(`/deliveries/expenses/${id}`, data);
export const getRiderReports = (params) => api.get('/deliveries/reports', { params });
export const acknowledgeRiderReport = (id, acknowledged) => api.put(`/deliveries/reports/${id}/acknowledge`, { acknowledged });
export const getDeliveryFinances = (params) => api.get('/deliveries/finances', { params });
export const getDeliveryActivity = (params) => api.get('/deliveries/activity', { params });
// One rider's whole record over a stretch of days: runs, cash, spending and what he reported.
export const getRiderHistory = (id, params) => api.get(`/deliveries/riders/${id}/history`, { params });

// Out-of-town parcels, batched into the day's sessions
export const getCourierRuns = (params) => api.get('/deliveries/runs', { params });
export const addParcelsToRun = (data) => api.post('/deliveries/runs/parcels', data);
export const removeParcelFromRun = (runId, deliveryId) => api.delete(`/deliveries/runs/${runId}/parcels/${deliveryId}`);
export const dispatchCourierRun = (runId, data) => api.put(`/deliveries/runs/${runId}/dispatch`, data);
export const getAwaitingPayment = () => api.get('/deliveries/awaiting-payment');
export const confirmPaymentReceived = (deliveryId, data) => api.put(`/deliveries/${deliveryId}/payment-received`, data);

// Name-only consultant list, for attributing a counter sale without exposing pay terms
export const getConsultantNames = () => api.get('/consultants/names');

export default api;
export const getReturns = (params) => api.get('/returns', { params });
export const createReturn = (data) => api.post('/returns', data);
export const completeReturn = (id, data) => api.post(`/returns/${id}/complete`, data);
export const rejectReturn = (id, reason) => api.post(`/returns/${id}/reject`, { reason });
export const clearDamagedStock = (productId, data) => api.post(`/returns/damaged/${productId}`, data);
export const getDamagedStock = () => api.get('/returns/damaged');
