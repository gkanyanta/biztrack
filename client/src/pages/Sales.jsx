import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getSales, createSale, updateSale, updateSaleStatus, deleteSale, getProducts, getShippingRates, recordCreditPayment, getSale, getConsultants, getReturns } from '../services/api';
import { formatMoney, formatDate, formatDateTime, ORDER_STATUSES, PAYMENT_STATUSES, PAYMENT_METHODS, SOURCES, PAYMENT_TYPES } from '../utils/format';
import Modal from '../components/Modal';
import ConfirmDialog from '../components/ConfirmDialog';
import LoadingSpinner from '../components/LoadingSpinner';
import { StatusBadge, PaymentBadge } from '../components/StatusBadge';
import ReceiptButton from '../components/ReceiptButton';
import Pagination from '../components/Pagination';
import SortableHeader from '../components/SortableHeader';
import OrderTimeline from '../components/OrderTimeline';
import PaymentStatusModal from '../components/PaymentStatusModal';
import useServerTable from '../hooks/useServerTable';
import toast from 'react-hot-toast';
import { FiPlus, FiEdit2, FiTrash2, FiSearch, FiShoppingCart, FiEye, FiPackage, FiDollarSign, FiX, FiCamera, FiTruck } from 'react-icons/fi';
import BarcodeScanner from '../components/BarcodeScanner';
import { useAuth } from '../hooks/useAuth';
import ZraTag from '../components/ZraTag';
import ReturnTag from '../components/ReturnTag';
import ReturnPanel from '../components/ReturnPanel';
import { zraInvoice, zraCreditNote } from '../utils/zra';

// Where the order physically is, in the words the office uses rather than the rider's status name.
const DELIVERY_LABELS = { Assigned: 'With rider', PickedUp: 'On the way', Delivered: 'Dropped off', Failed: 'Delivery failed' };
const DELIVERY_STYLES = {
  Assigned: 'bg-slate-100 text-slate-600',
  PickedUp: 'bg-blue-100 text-blue-700',
  Delivered: 'bg-emerald-100 text-emerald-700',
  Failed: 'bg-red-100 text-red-700',
};

function DeliveryTag({ delivery }) {
  if (!delivery) return null;
  const owed = parseFloat(delivery.cashCollected) > 0 && !delivery.cashRemitted;
  return (
    <div className="mt-1 flex flex-col items-center gap-0.5">
      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${DELIVERY_STYLES[delivery.status] || 'bg-gray-100 text-gray-600'}`}>
        <FiTruck size={10} /> {DELIVERY_LABELS[delivery.status] || delivery.status}
      </span>
      {delivery.rider?.name && <span className="text-[10px] text-gray-400">{delivery.rider.name}</span>}
      {/* Cash the rider has taken but the office has not confirmed — still owed on this order. */}
      {owed && <span className="text-[10px] text-amber-600">cash not handed in</span>}
    </div>
  );
}

export default function Sales() {
  const { user } = useAuth();
  const isConsultant = user?.role === 'consultant';
  // The sales supervisor sees the whole team's orders. She changes her own here as before; for
  // someone else's, the Team page corrects the customer's details or moves the order.
  const isSupervisor = isConsultant && !!user?.isSupervisor;
  const isMine = (s) => !isConsultant || s.consultantId === user?.consultantId;
  const [searchParams] = useSearchParams();
  const [sales, setSales] = useState([]);
  const [salesTotal, setSalesTotal] = useState(0);
  const [salesTotalPages, setSalesTotalPages] = useState(1);
  const [products, setProducts] = useState([]);
  const [shippingRates, setShippingRates] = useState([]);
  const [consultants, setConsultants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(() => searchParams.get('status') || '');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [showDetail, setShowDetail] = useState(null);
  const [productSearch, setProductSearch] = useState('');
  const [showProductPicker, setShowProductPicker] = useState(false);
  const [scanningItemIdx, setScanningItemIdx] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [paymentModalSale, setPaymentModalSale] = useState(null);

  // Line items for the order
  const [orderItems, setOrderItems] = useState([]);
  const emptyForm = {
    customerName: '', customerPhone: '', customerCity: '', deliveryAddress: '',
    shippingCost: '', shippingCharge: '', discount: '0', paymentMethod: '',
    paymentStatus: 'Unpaid', source: '', notes: '', date: '',
    paymentType: 'Cash', amountPaid: '', creditDueDate: '', creditNotes: '',
    consultantId: '', status: 'Confirmed', fulfilment: 'delivery'
  };
  const [form, setForm] = useState(emptyForm);
  const [creditPaymentForm, setCreditPaymentForm] = useState({ amount: '', paymentMethod: '', reference: '', notes: '' });
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [paymentSubmitting, setPaymentSubmitting] = useState(false);

  const salesTable = useServerTable({ pageSize: 25 });

  // Returns consultants have asked for, waiting on the office or the supervisor to decide.
  const decidesReturns = !isConsultant || isSupervisor;
  const [returnsWaiting, setReturnsWaiting] = useState([]);
  const loadReturnsWaiting = () => {
    if (decidesReturns) getReturns({ status: 'requested' }).then(res => setReturnsWaiting(res.data)).catch(() => {});
  };
  useEffect(() => { loadReturnsWaiting(); }, [decidesReturns]);

  const loadSales = () => {
    loadReturnsWaiting();
    setLoading(true);
    getSales({ search: search || undefined, status: statusFilter || undefined, ...salesTable.params })
      .then(res => { setSales(res.data.data); setSalesTotal(res.data.total); setSalesTotalPages(res.data.totalPages); })
      .finally(() => setLoading(false));
  };

  useEffect(() => { loadSales(); }, [search, statusFilter, salesTable.page, salesTable.pageSize, salesTable.sort]);
  useEffect(() => { salesTable.setPage(1); }, [search, statusFilter]);
  // Deep-link support: e.g. /sales?status=Pending (used by the Dashboard's clickable summary cards).
  useEffect(() => {
    const status = searchParams.get('status');
    if (status !== null) setStatusFilter(status);
  }, [searchParams]);
  useEffect(() => {
    getProducts().then(res => setProducts(res.data.filter(p => p.isActive)));
    getShippingRates().then(res => setShippingRates(res.data));
    if (!isConsultant) getConsultants({ active: 'true' }).then(res => setConsultants(res.data)).catch(() => {});
  }, [isConsultant]);

  const defaultStockSource = () => {
    if (isConsultant) return user?.consultantId || '';
    return form.consultantId || '';
  };

  const addProduct = (product) => {
    const existing = orderItems.find(i => i.productId === product.id);
    if (existing) {
      setOrderItems(orderItems.map(i => i.productId === product.id ? { ...i, qty: i.qty + 1 } : i));
    } else {
      setOrderItems([...orderItems, { productId: product.id, name: product.name, sku: product.sku, qty: 1, unitPrice: parseFloat(product.sellingPrice), stock: product.stock, serialNumber: '', stockSourceConsultantId: defaultStockSource() }]);
    }
    setShowProductPicker(false);
    setProductSearch('');
  };

  const updateItem = (idx, field, value) => {
    setOrderItems(orderItems.map((item, i) => {
      if (i !== idx) return item;
      if (field === 'qty') return { ...item, qty: parseInt(value) || 1 };
      if (field === 'serialNumber') return { ...item, serialNumber: value };
      if (field === 'stockSourceConsultantId') return { ...item, stockSourceConsultantId: value };
      return { ...item, [field]: parseFloat(value) || 0 };
    }));
  };

  const removeItem = (idx) => {
    setOrderItems(orderItems.filter((_, i) => i !== idx));
  };

  const openNewSale = () => {
    setEditing(null);
    setOrderItems([]);
    setForm(emptyForm);
    setShowForm(true);
  };

  const openEdit = (sale) => {
    setEditing(sale);
    setOrderItems((sale.items || []).map(i => ({
      productId: i.productId, name: i.product?.name || 'Product', sku: i.product?.sku || '', qty: i.qty, unitPrice: parseFloat(i.unitPrice), stock: i.product?.stock || 0, serialNumber: i.serialNumber || '', stockSourceConsultantId: i.stockSourceConsultantId || ''
    })));
    setForm({
      customerName: sale.customerName || '', customerPhone: sale.customerPhone || '',
      customerCity: sale.customerCity || '', deliveryAddress: sale.deliveryAddress || '',
      shippingCost: sale.shippingCost, shippingCharge: sale.shippingCharge,
      discount: sale.discount, paymentMethod: sale.paymentMethod || '',
      paymentStatus: sale.paymentStatus, source: sale.source || '', notes: sale.notes || '',
      date: sale.date ? sale.date.slice(0, 10) : '',
      paymentType: sale.paymentType || 'Cash', amountPaid: sale.amountPaid || '',
      creditDueDate: sale.creditDueDate ? sale.creditDueDate.slice(0, 10) : '', creditNotes: sale.creditNotes || '',
      consultantId: sale.consultantId || '', status: sale.status
    });
    setShowForm(true);
  };

  const onCityChange = (city) => {
    const rate = shippingRates.find(r => r.city.toLowerCase() === city.toLowerCase());
    setForm(f => ({ ...f, customerCity: city, shippingCost: rate ? rate.rate : f.shippingCost }));
  };

  const itemsTotal = orderItems.reduce((sum, i) => sum + (i.qty * i.unitPrice), 0);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!orderItems.length) { toast.error('Add at least one product'); return; }
    setSubmitting(true);
    try {
      const data = {
        ...form,
        ...(editing ? {} : { status: effectiveStatus }),
        items: orderItems.map(i => ({ productId: i.productId, qty: i.qty, unitPrice: i.unitPrice, serialNumber: i.serialNumber || null, stockSourceConsultantId: i.stockSourceConsultantId || null })),
        shippingCost: parseFloat(form.shippingCost) || 0,
        shippingCharge: parseFloat(form.shippingCharge) || 0,
        discount: parseFloat(form.discount) || 0,
        amountPaid: parseFloat(form.amountPaid) || 0,
        consultantId: form.consultantId || null,
      };
      if (data.date) data.date = new Date(data.date).toISOString();
      if (editing) {
        await updateSale(editing.id, data);
        toast.success('Sale updated');
      } else {
        await createSale(data);
        toast.success('Sale recorded');
      }
      setShowForm(false);
      setOrderItems([]);
      loadSales();
      getProducts().then(res => setProducts(res.data.filter(p => p.isActive)));
    } catch (err) {
      toast.error(err.response?.data?.error || 'Error saving sale');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (sale, newStatus) => {
    try {
      await updateSaleStatus(sale.id, newStatus);
      toast.success(`Status changed to ${newStatus}`);
      loadSales();
    } catch { toast.error('Error updating status'); }
  };

  const handleDelete = async () => {
    try {
      await deleteSale(deleteConfirm.id);
      toast.success('Sale deleted');
      setDeleteConfirm(null);
      loadSales();
    } catch { toast.error('Error deleting sale'); }
  };

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (paymentSubmitting) return;
    setPaymentSubmitting(true);
    try {
      const { data } = await recordCreditPayment(showDetail.id, {
        amount: parseFloat(creditPaymentForm.amount),
        paymentMethod: creditPaymentForm.paymentMethod || null,
        reference: creditPaymentForm.reference || null,
        notes: creditPaymentForm.notes || null,
      });
      toast.success('Payment recorded');
      setShowDetail(data);
      setShowPaymentForm(false);
      setCreditPaymentForm({ amount: '', paymentMethod: '', reference: '', notes: '' });
      loadSales();
    } catch (err) { toast.error(err.response?.data?.error || 'Error recording payment'); }
    finally { setPaymentSubmitting(false); }
  };

  const openDetail = async (sale) => {
    try { const { data } = await getSale(sale.id); setShowDetail(data); }
    catch { setShowDetail(sale); }
  };

  // Mirrors the server rule in POST /sales: an order with anything coming from the warehouse
  // cannot be created as Shipped or Delivered, because nobody has picked it yet.
  const needsWarehouse = orderItems.some(i => !i.stockSourceConsultantId);
  // A collection is handed over at the counter, so it never has to travel and any status is fair.
  const isCollection = form.fulfilment === 'collection';
  const creatableStatuses = needsWarehouse && !isCollection
    ? ORDER_STATUSES.filter(s => !['Shipped', 'Delivered'].includes(s))
    : ORDER_STATUSES;
  // Switching an item to warehouse stock after picking Delivered must not leave the form holding
  // a status that is no longer offered, so the effective value is always one of the options.
  const effectiveStatus = creatableStatuses.includes(form.status) ? form.status : 'Confirmed';

  const calcProfit = (s) => {
    const cogs = (s.items || []).reduce((sum, i) => sum + (parseFloat(i.costPrice) * i.qty), 0);
    return parseFloat(s.totalPrice) - cogs - parseFloat(s.shippingCost) + parseFloat(s.shippingCharge) - parseFloat(s.discount);
  };

  const itemsSummary = (s) => {
    if (!s.items?.length) return '-';
    if (s.items.length === 1) return `${s.items[0].product?.name || 'Product'} x${s.items[0].qty}`;
    return `${s.items.length} items`;
  };

  const filteredProducts = products.filter(p =>
    !productSearch || p.name.toLowerCase().includes(productSearch.toLowerCase()) || p.sku.toLowerCase().includes(productSearch.toLowerCase())
  );

  return (
    <div className="space-y-6 pb-20 lg:pb-0">
      {returnsWaiting.length > 0 && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-sm text-rose-800 flex flex-wrap items-center gap-2">
          <span className="font-medium">{returnsWaiting.length === 1 ? 'A return is' : `${returnsWaiting.length} returns are`} waiting for you:</span>
          {returnsWaiting.map(r => (
            <button key={r.id} onClick={() => openDetail({ id: r.saleId })} className="underline hover:text-rose-900">
              {r.order?.orderNumber} ({r.reasonLabel}{r.requestedBy?.name ? `, ${r.requestedBy.name}` : ''})
            </button>
          ))}
        </div>
      )}
      {/* Quick Add from Product Tiles */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-gray-700">Quick Sale — tap a product</h3>
          <div className="flex gap-2">
            <div className="relative">
              <FiSearch className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" size={14} />
              <input type="text" placeholder="Search products..." value={productSearch} onChange={e => setProductSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 border border-gray-300 rounded-lg text-sm w-48 outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <button onClick={openNewSale} className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700">
              <FiPlus size={14} /> New Order
            </button>
          </div>
        </div>

        {filteredProducts.length > 0 ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
            {filteredProducts.map(p => (
              <button key={p.id} onClick={() => { addProduct(p); if (!showForm) { setForm(emptyForm); setEditing(null); setShowForm(true); } }}
                className="bg-white rounded-xl border border-gray-200 text-left hover:border-blue-400 hover:shadow-md transition-all group overflow-hidden">
                <div className="aspect-square bg-gray-100 flex items-center justify-center overflow-hidden relative">
                  {p.imageUrl ? (
                    <>
                      <img
                        src={p.imageUrl}
                        alt={p.name}
                        loading="lazy"
                        onError={(e) => { e.currentTarget.style.display = 'none'; e.currentTarget.nextSibling.style.display = 'flex'; }}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                      />
                      <div className="absolute inset-0 hidden items-center justify-center bg-gray-100"><FiPackage className="text-gray-300" size={32} /></div>
                    </>
                  ) : (
                    <FiPackage className="text-gray-300" size={32} />
                  )}
                </div>
                <div className="p-3">
                  <div className="font-medium text-gray-800 text-sm truncate">{p.name}</div>
                  <div className="text-xs text-gray-500 mt-0.5">{p.sku}</div>
                  <div className="font-bold text-blue-600 text-sm mt-1">{formatMoney(p.sellingPrice)}</div>
                  <div className={`text-xs mt-1 ${p.stock <= p.reorderLevel ? 'text-red-500 font-medium' : 'text-gray-400'}`}>{p.stock} in stock</div>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-gray-500">
            <FiPackage className="mx-auto mb-2" size={32} />
            <p className="text-sm">No products found.</p>
          </div>
        )}
      </div>

      {/* Orders Table */}
      <div>
        <div className="flex flex-col sm:flex-row gap-3 justify-between items-start sm:items-center mb-3">
          <h3 className="text-sm font-semibold text-gray-700">Orders</h3>
          <div className="flex gap-2 items-center w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-none">
              <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={14} />
              <input type="text" placeholder="Search orders..." value={search} onChange={e => setSearch(e.target.value)}
                className="pl-8 pr-3 py-1.5 border border-gray-300 rounded-lg text-sm w-full sm:w-48 outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
              className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm outline-none">
              <option value="">All Status</option>
              {ORDER_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>

        {loading ? <LoadingSpinner /> : (
          <>
          <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50">
                  <th className="text-left p-3"><SortableHeader label="Order" sortKey="orderNumber" sort={salesTable.sort} onToggle={salesTable.toggleSort} /></th>
                  <th className="text-left p-3 hidden md:table-cell font-medium text-gray-600">Items</th>
                  <th className="text-left p-3 hidden lg:table-cell"><SortableHeader label="Customer" sortKey="customerName" sort={salesTable.sort} onToggle={salesTable.toggleSort} /></th>
                  <th className="text-right p-3"><SortableHeader label="Total" sortKey="totalPrice" accessor={(r) => parseFloat(r.totalPrice)} sort={salesTable.sort} onToggle={salesTable.toggleSort} align="right" /></th>
                  {!isConsultant && <th className="text-right p-3 hidden sm:table-cell"><SortableHeader label="Profit" sortKey="profit" accessor={(r) => calcProfit(r)} sort={salesTable.sort} onToggle={salesTable.toggleSort} align="right" /></th>}
                  <th className="text-center p-3"><SortableHeader label="Status" sortKey="status" sort={salesTable.sort} onToggle={salesTable.toggleSort} align="center" /></th>
                  <th className="text-center p-3 hidden sm:table-cell"><SortableHeader label="Payment" sortKey="paymentStatus" sort={salesTable.sort} onToggle={salesTable.toggleSort} align="center" /></th>
                  <th className="text-right p-3 font-medium text-gray-600">Actions</th>
                </tr>
              </thead>
              <tbody>
                {sales.map(s => (
                  <tr key={s.id} className="border-b border-gray-50 hover:bg-gray-50">
                    <td className="p-3">
                      <div className="font-medium text-gray-800">{s.orderNumber}</div>
                      <div className="text-xs text-gray-500">{formatDate(s.date)}</div>
                    </td>
                    <td className="p-3 text-gray-600 hidden md:table-cell">
                      {itemsSummary(s)}
                    </td>
                    <td className="p-3 hidden lg:table-cell">
                      <div className="text-gray-700">{s.customerName || '-'}</div>
                      <div className="text-xs text-gray-500">{s.customerCity || ''}</div>
                      {isSupervisor && <div className="text-xs text-indigo-600">{s.consultant?.name || 'No consultant'}</div>}
                    </td>
                    <td className="p-3 text-right font-medium text-gray-800">{formatMoney(s.totalPrice)}</td>
                    {!isConsultant && (
                      <td className="p-3 text-right hidden sm:table-cell">
                        <span className={calcProfit(s) >= 0 ? 'text-green-600' : 'text-red-600'}>{formatMoney(calcProfit(s))}</span>
                      </td>
                    )}
                    <td className="p-3 text-center">
                      {isMine(s) ? (
                        <select value={s.status} onChange={e => handleStatusChange(s, e.target.value)}
                          className="text-xs border border-gray-200 rounded px-1 py-0.5 outline-none">
                          {ORDER_STATUSES.map(st => <option key={st} value={st}>{st}</option>)}
                        </select>
                      ) : <span className="text-xs text-gray-600">{s.status}</span>}
                      <DeliveryTag delivery={s.delivery} />
                      <ZraTag sale={s} />
                      <ReturnTag sale={s} />
                    </td>
                    <td className="p-3 text-center hidden sm:table-cell">
                      {isMine(s) ? (
                        <button onClick={() => setPaymentModalSale(s)} className="hover:opacity-75" title="Click to update payment status">
                          <PaymentBadge status={s.paymentStatus} />
                        </button>
                      ) : <PaymentBadge status={s.paymentStatus} />}
                    </td>
                    <td className="p-3 text-right">
                      <div className="flex gap-1 justify-end">
                        <ReceiptButton saleId={s.id} size={15} className="p-1.5" />
                        <button onClick={() => openDetail(s)} className="p-1.5 text-gray-400 hover:text-blue-600"><FiEye size={15} /></button>
                        {isMine(s) && <button onClick={() => openEdit(s)} className="p-1.5 text-gray-400 hover:text-blue-600"><FiEdit2 size={15} /></button>}
                        {isMine(s) && <button onClick={() => setDeleteConfirm(s)} className="p-1.5 text-gray-400 hover:text-red-600"><FiTrash2 size={15} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
                {sales.length === 0 && (
                  <tr><td colSpan={isConsultant ? 7 : 8} className="p-8 text-center text-gray-500">
                    <FiShoppingCart className="mx-auto mb-2" size={32} />No sales found
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
          <Pagination
            page={salesTable.page}
            totalPages={salesTotalPages}
            total={salesTotal}
            pageSize={salesTable.pageSize}
            onPageChange={salesTable.setPage}
            onPageSizeChange={salesTable.setPageSize}
          />
          </>
        )}
      </div>

      {/* Record/Edit Sale Modal */}
      <Modal isOpen={showForm} onClose={() => { setShowForm(false); setOrderItems([]); }} title={editing ? 'Edit Sale' : 'New Order'} size="lg">
        <form onSubmit={handleSubmit} className="space-y-4">
          {editing && ['Confirmed', 'Shipped', 'Delivered'].includes(editing.status) && (
            <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg px-3 py-2">
              This sale is already {editing.status.toLowerCase()} — stock will be reconciled on save. Items will be refunded to their original source and re-deducted from the selected source.
            </div>
          )}
          {/* Line Items */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-medium text-gray-700">Items *</label>
              <button type="button" onClick={() => setShowProductPicker(true)}
                className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-800">
                <FiPlus size={14} /> Add Product
              </button>
            </div>
            {orderItems.length === 0 ? (
              <div className="border-2 border-dashed border-gray-300 rounded-lg p-6 text-center text-gray-400 text-sm">
                Tap a product tile above or click "Add Product"
              </div>
            ) : (
              <div className="space-y-2">
                {orderItems.map((item, idx) => (
                  <div key={idx} className="bg-gray-50 rounded-lg p-2 border border-gray-200 space-y-1">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-gray-800 text-sm truncate">{item.name}</div>
                        <div className="text-xs text-gray-400">{item.sku}</div>
                      </div>
                      <input type="number" min="1" value={item.qty} onChange={e => updateItem(idx, 'qty', e.target.value)}
                        className="w-16 border border-gray-300 rounded px-2 py-1 text-sm text-center outline-none focus:ring-1 focus:ring-blue-500" />
                      <span className="text-gray-400 text-xs">x</span>
                      <input type="number" step="0.01" value={item.unitPrice} onChange={e => updateItem(idx, 'unitPrice', e.target.value)}
                        className="w-24 border border-gray-300 rounded px-2 py-1 text-sm text-right outline-none focus:ring-1 focus:ring-blue-500" />
                      <span className="text-sm font-medium text-gray-700 w-24 text-right">{formatMoney(item.qty * item.unitPrice)}</span>
                      <button type="button" onClick={() => removeItem(idx)} className="p-1 text-red-400 hover:text-red-600"><FiX size={16} /></button>
                    </div>
                    <div className="flex items-center gap-1 pl-1">
                      <span className="text-xs text-gray-400">S/N:</span>
                      <input type="text" placeholder="Serial number" value={item.serialNumber || ''} onChange={e => updateItem(idx, 'serialNumber', e.target.value)}
                        className="flex-1 border border-gray-200 rounded px-2 py-0.5 text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-white" />
                      <button type="button" onClick={() => setScanningItemIdx(idx)} title="Scan barcode"
                        className="p-1 text-blue-500 hover:text-blue-700 hover:bg-blue-50 rounded">
                        <FiCamera size={14} />
                      </button>
                    </div>
                    <div className="flex items-center gap-1 pl-1">
                      <span className="text-xs text-gray-400">Stock from:</span>
                      <select
                        value={item.stockSourceConsultantId || ''}
                        onChange={e => updateItem(idx, 'stockSourceConsultantId', e.target.value)}
                        className="flex-1 border border-gray-200 rounded px-2 py-0.5 text-xs outline-none focus:ring-1 focus:ring-blue-500 bg-white"
                        title="Which stock to deduct this item from"
                      >
                        <option value="">Main stock</option>
                        {isConsultant
                          ? (user?.consultantId ? <option value={user.consultantId}>My stock</option> : null)
                          : consultants.map(c => <option key={c.id} value={c.id}>{c.name}</option>)
                        }
                      </select>
                    </div>
                  </div>
                ))}
                <div className="flex justify-end text-sm font-semibold text-gray-800 pr-10">
                  Subtotal: {formatMoney(itemsTotal)}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Customer Name</label>
              <input type="text" value={form.customerName} onChange={e => setForm({...form, customerName: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
              <input type="text" value={form.customerPhone} onChange={e => setForm({...form, customerPhone: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">City</label>
              <input type="text" value={form.customerCity} onChange={e => onCityChange(e.target.value)} list="cities"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
              <datalist id="cities">{shippingRates.map(r => <option key={r.id} value={r.city} />)}</datalist>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Delivery Address</label>
              <input type="text" value={form.deliveryAddress} onChange={e => setForm({...form, deliveryAddress: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Shipping Cost</label>
                <input type="number" step="0.01" value={form.shippingCost} onChange={e => setForm({...form, shippingCost: e.target.value})}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Shipping Charge</label>
                <input type="number" step="0.01" value={form.shippingCharge} onChange={e => setForm({...form, shippingCharge: e.target.value})}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Discount</label>
              <input type="number" step="0.01" value={form.discount} onChange={e => setForm({...form, discount: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Payment Method</label>
              <select value={form.paymentMethod} onChange={e => setForm({...form, paymentMethod: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                <option value="">Select</option>
                {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Payment Type</label>
              <div className="flex gap-2">
                {PAYMENT_TYPES.map(t => (
                  <button key={t} type="button" onClick={() => setForm({...form, paymentType: t})}
                    className={`flex-1 py-2 text-sm rounded-lg border transition-colors ${form.paymentType === t ? 'bg-blue-600 text-white border-blue-600' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}>
                    {t}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Payment Status</label>
              <select value={form.paymentStatus} onChange={e => setForm({...form, paymentStatus: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                {PAYMENT_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            {!editing && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">How is it reaching them?</label>
                <select value={form.fulfilment} onChange={e => setForm({...form, fulfilment: e.target.value})}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500 mb-3">
                  <option value="delivery">Delivery — a rider or courier takes it</option>
                  <option value="collection">Collected — they took it with them</option>
                </select>
                <label className="block text-sm font-medium text-gray-700 mb-1">Order Status</label>
                <select value={effectiveStatus} onChange={e => setForm({...form, status: e.target.value})}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                  {creatableStatuses.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                {needsWarehouse ? (
                  <p className="text-xs text-gray-400 mt-1">
                    Something on this order is coming from the warehouse, so it cannot start as Shipped or
                    Delivered — nobody has picked it yet. Save it as <strong>Confirmed</strong>: it appears
                    in the warehouse queue to be packed, and becomes Delivered when the rider drops it off.
                  </p>
                ) : (
                  <p className="text-xs text-gray-400 mt-1">
                    Every item is coming from a consultant's own stock, so the seller already has the goods.
                    Confirmed deducts stock; Delivered is fine if it has already been handed over.
                  </p>
                )}
              </div>
            )}
            {form.paymentType === 'Credit' && (
              <>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Initial Deposit</label>
                  <input type="number" step="0.01" min="0" value={form.amountPaid} onChange={e => setForm({...form, amountPaid: e.target.value})}
                    placeholder="0.00" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Due Date</label>
                  <input type="date" value={form.creditDueDate} onChange={e => setForm({...form, creditDueDate: e.target.value})}
                    className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-sm font-medium text-gray-700 mb-1">Credit Notes</label>
                  <input type="text" value={form.creditNotes} onChange={e => setForm({...form, creditNotes: e.target.value})}
                    placeholder="e.g. Will pay after payday" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
              </>
            )}
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Source</label>
              <select value={form.source} onChange={e => setForm({...form, source: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                <option value="">Select</option>
                {SOURCES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Date</label>
              <input type="date" value={form.date} onChange={e => setForm({...form, date: e.target.value})}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            {!isConsultant && consultants.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Sold By (Consultant)</label>
                <select value={form.consultantId} onChange={e => setForm({...form, consultantId: e.target.value})}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="">Direct Sale (No Consultant)</option>
                  {consultants.filter(c => !c.isStockLocation).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
          </div>

          {orderItems.length > 0 && (
            <div className="bg-gray-50 rounded-lg p-3 text-sm space-y-1">
              <div className="flex justify-between"><span className="text-gray-500">Items total</span><span>{formatMoney(itemsTotal)}</span></div>
              {parseFloat(form.shippingCharge) > 0 && <div className="flex justify-between"><span className="text-gray-500">Shipping</span><span>+{formatMoney(form.shippingCharge)}</span></div>}
              {parseFloat(form.discount) > 0 && <div className="flex justify-between"><span className="text-gray-500">Discount</span><span>-{formatMoney(form.discount)}</span></div>}
              <div className="flex justify-between font-bold text-gray-800 pt-1 border-t border-gray-200">
                <span>Order Total</span>
                <span>{formatMoney(itemsTotal + (parseFloat(form.shippingCharge) || 0) - (parseFloat(form.discount) || 0))}</span>
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Notes</label>
            <textarea value={form.notes} onChange={e => setForm({...form, notes: e.target.value})} rows={2}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
          </div>
          <div className="flex gap-3 justify-end pt-2">
            <button type="button" onClick={() => { setShowForm(false); setOrderItems([]); }} className="px-4 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={submitting} className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed">{submitting ? 'Saving...' : editing ? 'Update' : 'Record Sale'}</button>
          </div>
        </form>
      </Modal>

      {/* Product Picker Modal */}
      <Modal isOpen={showProductPicker} onClose={() => setShowProductPicker(false)} title="Add Product">
        <div className="space-y-3">
          <div className="relative">
            <FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={14} />
            <input type="text" placeholder="Search..." autoFocus
              onChange={e => setProductSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-500" />
          </div>
          <div className="max-h-64 overflow-y-auto space-y-1">
            {filteredProducts.map(p => (
              <button key={p.id} onClick={() => addProduct(p)} className="w-full flex items-center justify-between px-3 py-2 rounded-lg hover:bg-blue-50 text-left text-sm">
                <div>
                  <div className="font-medium text-gray-800">{p.name}</div>
                  <div className="text-xs text-gray-400">{p.sku} &middot; {p.stock} in stock</div>
                </div>
                <span className="font-semibold text-blue-600">{formatMoney(p.sellingPrice)}</span>
              </button>
            ))}
          </div>
        </div>
      </Modal>

      {/* Sale Detail Modal */}
      <Modal isOpen={!!showDetail} onClose={() => { setShowDetail(null); setShowPaymentForm(false); }} title={`Order ${showDetail?.orderNumber}`} size="lg">
        {showDetail && (
          <div className="space-y-4 text-sm">
            {/* Items table */}
            <div>
              <h4 className="text-xs font-semibold text-gray-500 uppercase mb-2">Items</h4>
              <div className="space-y-1">
                {(showDetail.items || []).map((item, i) => (
                  <div key={i} className="flex justify-between items-center bg-gray-50 rounded-lg px-3 py-2">
                    <div>
                      <span className="font-medium text-gray-800">{item.product?.name || 'Product'}</span>
                      <span className="text-gray-400 ml-2">x{item.qty} @ {formatMoney(item.unitPrice)}</span>
                      {item.serialNumber && <div className="text-xs text-gray-500">S/N: {item.serialNumber}</div>}
                      <div className="text-xs text-gray-500">Stock: {item.stockSourceConsultant?.name || 'Main'}</div>
                    </div>
                    <span className="font-medium">{formatMoney(item.totalPrice)}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-between items-start">
              <div className="grid grid-cols-2 gap-3 flex-1">
                <div><span className="text-gray-500">Total:</span> <span className="font-medium">{formatMoney(showDetail.totalPrice)}</span></div>
                {!isConsultant && <div><span className="text-gray-500">Profit:</span> <span className={`font-medium ${calcProfit(showDetail) >= 0 ? 'text-green-600' : 'text-red-600'}`}>{formatMoney(calcProfit(showDetail))}</span></div>}
                {!isConsultant && <div><span className="text-gray-500">Shipping Cost:</span> {formatMoney(showDetail.shippingCost)}</div>}
                <div><span className="text-gray-500">Shipping Charge:</span> {formatMoney(showDetail.shippingCharge)}</div>
                <div><span className="text-gray-500">Customer:</span> {showDetail.customerName || '-'}</div>
                <div><span className="text-gray-500">Phone:</span> {showDetail.customerPhone || '-'}</div>
                <div><span className="text-gray-500">City:</span> {showDetail.customerCity || '-'}</div>
                <div><span className="text-gray-500">Source:</span> {showDetail.source || '-'}</div>
                <div><span className="text-gray-500">Status:</span> <StatusBadge status={showDetail.status} /> <ReturnTag sale={showDetail} /></div>
                <div><span className="text-gray-500">Payment:</span> <PaymentBadge status={showDetail.paymentStatus} /> <span className="text-gray-400 ml-1">({showDetail.paymentType})</span></div>
              </div>
              <ReceiptButton saleId={showDetail.id} size={20} className="ml-3 p-2 bg-blue-50 rounded-lg hover:bg-blue-100" />
            </div>

            {/* What ZRA holds for this sale, when the company reports to ZRA. */}
            {zraInvoice(showDetail) && (
              <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 text-sm space-y-1">
                <h4 className="font-semibold text-gray-700 mb-1 flex items-center gap-2">ZRA Smart Invoice <ZraTag sale={showDetail} /></h4>
                {[zraInvoice(showDetail), zraCreditNote(showDetail)].filter(Boolean).map(d => (
                  <div key={d.id}>
                    <span className="text-gray-500">{d.kind === 'credit_note' ? 'Credit note' : 'Invoice'} {d.invoiceNo}:</span>{' '}
                    {d.status === 'issued'
                      ? <span>receipt {d.rcptNo}, SDC {d.sdcId}</span>
                      : <span className={d.status === 'failed' ? 'text-red-600' : 'text-amber-700'}>{d.status === 'failed' ? 'not accepted' : 'waiting to send'}{d.lastError ? ` — ${d.lastError}` : ''}</span>}
                  </div>
                ))}
              </div>
            )}

            {/* The delivery run behind this order, so "where is it" is answerable from here. */}
            {showDetail.delivery && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
                <h4 className="font-semibold text-slate-700 mb-2 flex items-center gap-2"><FiTruck size={14} /> Delivery</h4>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div><span className="text-slate-500">State:</span> <span className="font-medium">{DELIVERY_LABELS[showDetail.delivery.status] || showDetail.delivery.status}</span></div>
                  <div><span className="text-slate-500">Rider:</span> {showDetail.delivery.rider?.name || 'Unassigned'}</div>
                  <div><span className="text-slate-500">Assigned:</span> {formatDate(showDetail.delivery.assignedAt)}</div>
                  {showDetail.delivery.deliveredAt && <div><span className="text-slate-500">Delivered:</span> {formatDateTime(showDetail.delivery.deliveredAt)}</div>}
                  {showDetail.delivery.recipientName && <div><span className="text-slate-500">Received by:</span> {showDetail.delivery.recipientName}</div>}
                  {showDetail.delivery.attempts > 1 && <div><span className="text-slate-500">Attempts:</span> {showDetail.delivery.attempts}</div>}
                  {parseFloat(showDetail.delivery.cashCollected) > 0 && (
                    <div className="col-span-2">
                      <span className="text-slate-500">Cash collected:</span> <span className="font-medium">{formatMoney(showDetail.delivery.cashCollected)}</span>
                      {showDetail.delivery.cashRemitted
                        ? <span className="text-emerald-600 ml-1">· confirmed received, posted to this order</span>
                        : <span className="text-amber-600 ml-1">· not yet handed in, so still counted as owed</span>}
                    </div>
                  )}
                  {showDetail.delivery.failureReason && (
                    <div className="col-span-2"><span className="text-slate-500">Failed because:</span> <span className="text-red-600">{showDetail.delivery.failureReason}</span></div>
                  )}
                </div>
              </div>
            )}

            {showDetail.paymentType === 'Credit' && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="font-semibold text-amber-800">Credit Details</h4>
                  {showDetail.paymentStatus !== 'Paid' && isMine(showDetail) && (
                    <button onClick={() => setShowPaymentForm(!showPaymentForm)}
                      className="text-xs bg-green-600 text-white px-3 py-1 rounded-lg hover:bg-green-700 flex items-center gap-1">
                      <FiDollarSign size={12} /> Record Payment
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div><span className="text-amber-700">Amount Paid:</span> <span className="font-medium">{formatMoney(showDetail.amountPaid)}</span></div>
                  <div><span className="text-amber-700">Balance:</span> <span className="font-bold text-red-600">{formatMoney(parseFloat(showDetail.totalPrice) - parseFloat(showDetail.amountPaid))}</span></div>
                  {showDetail.creditDueDate && (
                    <div><span className="text-amber-700">Due Date:</span> <span className={`font-medium ${new Date(showDetail.creditDueDate) < new Date() && showDetail.paymentStatus !== 'Paid' ? 'text-red-600' : ''}`}>{formatDate(showDetail.creditDueDate)}</span></div>
                  )}
                  {showDetail.creditNotes && <div className="col-span-2"><span className="text-amber-700">Notes:</span> {showDetail.creditNotes}</div>}
                </div>
                {showPaymentForm && (
                  <form onSubmit={handleRecordPayment} className="mt-3 pt-3 border-t border-amber-200 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <input type="number" step="0.01" min="0.01" required placeholder="Amount *"
                        value={creditPaymentForm.amount} onChange={e => setCreditPaymentForm({...creditPaymentForm, amount: e.target.value})}
                        className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                      <select value={creditPaymentForm.paymentMethod} onChange={e => setCreditPaymentForm({...creditPaymentForm, paymentMethod: e.target.value})}
                        className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm outline-none">
                        <option value="">Method</option>
                        {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </div>
                    <input type="text" placeholder="Reference (optional)"
                      value={creditPaymentForm.reference} onChange={e => setCreditPaymentForm({...creditPaymentForm, reference: e.target.value})}
                      className="w-full border border-gray-300 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                    <div className="flex gap-2 justify-end">
                      <button type="button" onClick={() => setShowPaymentForm(false)} className="px-3 py-1 text-xs border rounded-lg hover:bg-gray-50">Cancel</button>
                      <button type="submit" disabled={paymentSubmitting} className="px-3 py-1 text-xs bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed">{paymentSubmitting ? 'Saving...' : 'Save Payment'}</button>
                    </div>
                  </form>
                )}
                {showDetail.creditPayments?.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-amber-200">
                    <h5 className="text-xs font-semibold text-amber-700 mb-2">Payment History</h5>
                    <div className="space-y-1">
                      {showDetail.creditPayments.map(p => (
                        <div key={p.id} className="flex justify-between text-xs bg-white rounded px-2 py-1.5">
                          <span>{formatDateTime(p.createdAt)}</span>
                          <span className="text-gray-500">{p.paymentMethod || ''}</span>
                          <span className="font-medium text-green-700">+{formatMoney(p.amount)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {/* Goods coming back: recorded, asked for, or waiting on the office. */}
            <ReturnPanel sale={showDetail} user={user} onChanged={() => { openDetail(showDetail); loadSales(); }} />
            {/* Changes made by the supervisor or the office to someone else's order. */}
            {showDetail.changeLogs?.length > 0 && (
              <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3 text-xs space-y-1">
                <div className="font-semibold text-indigo-800">Changed by others</div>
                {showDetail.changeLogs.map(l => (
                  <div key={l.id} className="text-indigo-900">
                    {formatDate(l.createdAt)} · {l.byUser?.name || 'Someone'} · {l.change === 'reassigned' ? `Moved: ${l.detail}` : l.detail}
                  </div>
                ))}
              </div>
            )}
            {(showDetail.statusHistory?.length > 0 || showDetail.delivery) && (
              <OrderTimeline statusHistory={showDetail.statusHistory} delivery={showDetail.delivery}
                fulfilment={showDetail.fulfilment} />
            )}
            {showDetail.notes && <div><span className="text-gray-500">Notes:</span> {showDetail.notes}</div>}
          </div>
        )}
      </Modal>

      {scanningItemIdx !== null && (
        <BarcodeScanner
          onScan={(code) => { updateItem(scanningItemIdx, 'serialNumber', code); setScanningItemIdx(null); }}
          onClose={() => setScanningItemIdx(null)}
        />
      )}

      <ConfirmDialog isOpen={!!deleteConfirm} onClose={() => setDeleteConfirm(null)} onConfirm={handleDelete}
        title="Delete Sale" message={`Delete order ${deleteConfirm?.orderNumber}? Stock will be restored if applicable.`} />

      <PaymentStatusModal sale={paymentModalSale} isOpen={!!paymentModalSale} onClose={() => setPaymentModalSale(null)}
        onUpdated={() => loadSales()} />
    </div>
  );
}
