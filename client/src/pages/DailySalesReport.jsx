import { useState, useEffect } from 'react';
import { pdf } from '@react-pdf/renderer';
import { getDailySalesReport, getConsultants, getSettings, getTeam } from '../services/api';
import { formatMoney } from '../utils/format';
import { PaymentBadge } from '../components/StatusBadge';
import LoadingSpinner from '../components/LoadingSpinner';
import PaymentStatusModal from '../components/PaymentStatusModal';
import DailySalesReportPDF from '../components/DailySalesReportPDF';
import OrderQueryModal from '../components/OrderQueryModal';
import { queryStatusLabel } from '../utils/orderQueries';
import toast from 'react-hot-toast';
import { FiDownload, FiShare2, FiMessageSquare, FiFileText, FiChevronLeft, FiChevronRight, FiHelpCircle } from 'react-icons/fi';
import { useAuth } from '../hooks/useAuth';

const PERIOD_LABEL = { day: 'Daily', week: 'Weekly', month: 'Monthly' };

function pad(n) { return String(n).padStart(2, '0'); }
function toISODate(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function todayStr() { return toISODate(new Date()); }

// The period shape (day/week/month) is a purely client-side concern — the backend just
// takes an inclusive from/to range, so this is the only place that needs to know that a
// week runs Monday–Sunday or that a month means calendar-month boundaries.
function getRange(period, anchor) {
  const d = new Date(anchor + 'T00:00:00');
  if (period === 'week') {
    const day = d.getDay(); // 0=Sun..6=Sat
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(d); monday.setDate(d.getDate() + diffToMonday);
    const sunday = new Date(monday); sunday.setDate(monday.getDate() + 6);
    const fmt = (x) => x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    return { from: toISODate(monday), to: toISODate(sunday), label: `${fmt(monday)} – ${fmt(sunday)}, ${sunday.getFullYear()}` };
  }
  if (period === 'month') {
    const first = new Date(d.getFullYear(), d.getMonth(), 1);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    return { from: toISODate(first), to: toISODate(last), label: first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) };
  }
  return { from: anchor, to: anchor, label: d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) };
}

function formatShort(d) { return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }); }

function shiftAnchor(period, anchor, dir) {
  const d = new Date(anchor + 'T00:00:00');
  if (period === 'week') d.setDate(d.getDate() + dir * 7);
  else if (period === 'month') d.setMonth(d.getMonth() + dir);
  else d.setDate(d.getDate() + dir);
  return toISODate(d);
}

export default function DailySalesReport() {
  const { user } = useAuth();
  const isConsultant = user?.role === 'consultant';
  // The sales supervisor reads the report the way the office does: every consultant's orders,
  // who made each sale, and a question to whoever owns an unpaid one. Payments on a colleague's
  // order stay with them and the office.
  const isSupervisor = isConsultant && !!user?.isSupervisor;
  const seesTeam = !isConsultant || isSupervisor;
  const [period, setPeriod] = useState('day');
  const [anchor, setAnchor] = useState(todayStr());
  const [consultantId, setConsultantId] = useState('');
  const [consultants, setConsultants] = useState([]);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [paymentModalSale, setPaymentModalSale] = useState(null);
  // Clicking the Outstanding total narrows the table to the orders still owing.
  const [onlyOutstanding, setOnlyOutstanding] = useState(false);
  const [threadSaleId, setThreadSaleId] = useState(null);
  const isOffice = user?.role === 'admin' || user?.role === 'superadmin';

  const range = getRange(period, anchor);

  const loadReport = () => {
    setLoading(true);
    getDailySalesReport({ from: range.from, to: range.to, consultantId: seesTeam && consultantId ? consultantId : undefined })
      .then(res => setReport(res.data))
      .finally(() => setLoading(false));
  };

  useEffect(() => { loadReport(); }, [period, anchor, consultantId]);
  useEffect(() => {
    if (!isConsultant) getConsultants({ active: 'true' }).then(res => setConsultants(res.data.filter(c => !c.isStockLocation))).catch(() => {});
    // The consultant list itself is the office's; the team page gives her the names she needs.
    else if (isSupervisor) getTeam().then(res => setConsultants(res.data.consultants)).catch(() => {});
  }, [isConsultant, isSupervisor]);
  // Somebody else's order, which the supervisor can ask about but not take payment on.
  const isColleagues = (o) => isSupervisor && !!o.consultant && o.consultant.id !== user?.consultantId;
  const canAsk = (o) => (isOffice && !!o.consultant) || isColleagues(o);

  const fileSlug = () => `Sales-Report-${range.from}${range.from !== range.to ? `_to_${range.to}` : ''}`;

  const buildPdfBlob = async () => {
    const { data: settings } = await getSettings();
    return pdf(<DailySalesReportPDF report={report} settings={settings} periodLabel={range.label} reportTypeLabel={PERIOD_LABEL[period]} />).toBlob();
  };

  const handleDownload = async () => {
    if (exporting || !report) return;
    setExporting(true);
    try {
      const blob = await buildPdfBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileSlug()}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      toast.error('Error generating PDF');
    } finally {
      setExporting(false);
    }
  };

  const handleShare = async () => {
    if (exporting || !report) return;
    setExporting(true);
    try {
      const blob = await buildPdfBlob();
      const file = new File([blob], `${fileSlug()}.pdf`, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: `${PERIOD_LABEL[period]} Sales Report — ${range.label}`, text: `${PERIOD_LABEL[period]} sales report for ${range.label}` });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        URL.revokeObjectURL(url);
        toast('Sharing isn\'t supported on this device — downloaded instead', { icon: 'ℹ️' });
      }
    } catch (err) {
      if (err.name !== 'AbortError') { console.error(err); toast.error('Error sharing report'); }
    } finally {
      setExporting(false);
    }
  };

  const summary = report?.summary;
  const shown = !report ? [] : onlyOutstanding ? report.orders.filter(o => o.paymentStatus !== 'Paid') : report.orders;

  return (
    <div className="space-y-6 pb-20 lg:pb-0">
      <div>
        <h1 className="text-2xl font-bold text-gray-800">Sales Report</h1>
        <p className="text-sm text-gray-500">See what's paid and what's still outstanding — {range.label}.</p>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
          {['day', 'week', 'month'].map(p => (
            <button key={p} onClick={() => setPeriod(p)}
              className={`px-3 py-1.5 text-sm capitalize ${period === p ? 'bg-blue-600 text-white' : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
              {p}
            </button>
          ))}
        </div>

        {period === 'day' ? (
          <input type="date" value={anchor} onChange={e => setAnchor(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
        ) : (
          <div className="flex items-center gap-1">
            <button onClick={() => setAnchor(shiftAnchor(period, anchor, -1))} className="p-1.5 border border-gray-300 rounded-lg hover:bg-gray-50">
              <FiChevronLeft size={14} />
            </button>
            <span className="text-sm font-medium text-gray-700 px-2 min-w-[150px] text-center">{range.label}</span>
            <button onClick={() => setAnchor(shiftAnchor(period, anchor, 1))} className="p-1.5 border border-gray-300 rounded-lg hover:bg-gray-50">
              <FiChevronRight size={14} />
            </button>
          </div>
        )}
        <button onClick={() => setAnchor(todayStr())} className="px-2 py-1.5 text-xs text-blue-600 hover:text-blue-800">Today</button>

        {seesTeam && consultants.length > 0 && (
          <select value={consultantId} onChange={e => setConsultantId(e.target.value)}
            className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm outline-none">
            <option value="">All Consultants</option>
            {consultants.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <div className="flex-1" />
        <button onClick={handleDownload} disabled={exporting || !report?.orders?.length}
          className="flex items-center gap-1 px-3 py-1.5 border border-gray-300 rounded-lg text-sm hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed">
          <FiDownload size={14} /> PDF
        </button>
        <button onClick={handleShare} disabled={exporting || !report?.orders?.length}
          className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed">
          <FiShare2 size={14} /> Share
        </button>
      </div>

      {loading ? <LoadingSpinner /> : !report ? null : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white rounded-xl border border-gray-200 p-4">
              <div className="text-xs text-gray-500">Total Orders</div>
              <div className="text-xl font-bold text-gray-800">{summary.totalOrders}</div>
            </div>
            <div className="bg-white rounded-xl border border-gray-200 p-4">
              <div className="text-xs text-gray-500">Total Revenue</div>
              <div className="text-xl font-bold text-gray-800">{formatMoney(summary.totalRevenue)}</div>
            </div>
            <div className="bg-green-50 rounded-xl border border-green-200 p-4">
              <div className="text-xs text-green-700">Paid ({summary.paidCount})</div>
              <div className="text-xl font-bold text-green-700">{formatMoney(summary.paidAmount)}</div>
            </div>
            <button onClick={() => setOnlyOutstanding(v => !v)} disabled={summary.partialCount + summary.unpaidCount === 0}
              className={`text-left rounded-xl border p-4 transition-colors disabled:cursor-default ${onlyOutstanding ? 'bg-red-100 border-red-400 ring-2 ring-red-300' : 'bg-red-50 border-red-200 hover:bg-red-100'}`}
              title="Show only the orders still owing">
              <div className="text-xs text-red-700">Outstanding ({summary.partialCount + summary.unpaidCount})</div>
              <div className="text-xl font-bold text-red-700">{formatMoney(summary.totalOutstanding)}</div>
              {summary.partialCount + summary.unpaidCount > 0 && (
                <div className="text-[11px] text-red-600 mt-0.5">{onlyOutstanding ? 'Showing these · tap to show all' : 'Tap to see these orders'}</div>
              )}
            </button>
          </div>

          {onlyOutstanding && (
            <div className="flex flex-wrap items-center gap-2 text-sm bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-red-800">
              Showing the {shown.length} unpaid and part-paid order{shown.length === 1 ? '' : 's'}, {formatMoney(summary.totalOutstanding)} still to collect.
              {(isOffice || isSupervisor) && ' Open an order to read its notes and ask the consultant what is happening.'}
              <button onClick={() => setOnlyOutstanding(false)} className="ml-auto text-xs underline">Show all orders</button>
            </div>
          )}

          <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50">
                  <th className="text-left p-3 font-medium text-gray-600">Order</th>
                  <th className="text-left p-3 font-medium text-gray-600">Customer</th>
                  <th className="text-left p-3 font-medium text-gray-600 hidden md:table-cell">Items</th>
                  {(seesTeam && !consultantId) && <th className="text-left p-3 font-medium text-gray-600 hidden lg:table-cell">Consultant</th>}
                  <th className="text-right p-3 font-medium text-gray-600">Total</th>
                  <th className="text-center p-3 font-medium text-gray-600">Payment</th>
                  <th className="text-left p-3 font-medium text-gray-600">Notes &amp; queries</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(o => (
                  <tr key={o.id} className="border-b border-gray-50 hover:bg-gray-50">
                    <td className="p-3 font-medium text-gray-800">
                      {o.orderNumber}
                      {/* On a phone the consultant column is hidden, so say who sold it here. */}
                      {seesTeam && !consultantId && <div className="lg:hidden text-[11px] font-normal text-gray-500">{o.consultant?.name || 'Office'}</div>}
                    </td>
                    <td className="p-3 text-gray-700">{o.customerName}</td>
                    <td className="p-3 text-gray-600 hidden md:table-cell">{o.items.map(i => `${i.name} x${i.qty}`).join(', ')}</td>
                    {(seesTeam && !consultantId) && <td className="p-3 text-gray-600 hidden lg:table-cell">{o.consultant?.name || '-'}</td>}
                    <td className="p-3 text-right font-medium text-gray-800">
                      {formatMoney(o.totalPrice)}
                      {o.paymentStatus !== 'Paid' && o.balance > 0 && <div className="text-xs font-normal text-red-600">{formatMoney(o.balance)} owed</div>}
                    </td>
                    <td className="p-3 text-center">
                      {isColleagues(o) ? (
                        <span title={`Payments on ${o.consultant.name}'s order are recorded by them or the office`}><PaymentBadge status={o.paymentStatus} /></span>
                      ) : (
                        <button onClick={() => setPaymentModalSale(o)} className="hover:opacity-75" title="Click to update payment status">
                          <PaymentBadge status={o.paymentStatus} />
                        </button>
                      )}
                    </td>
                    <td className="p-3 text-gray-600">
                      <button onClick={() => setThreadSaleId(o.id)} className="text-left w-full group" title="Read every note and query on this order">
                        {onlyOutstanding && o.notes?.length > 0 ? (
                          <ul className="space-y-0.5">
                            {o.notes.map((n, i) => (
                              <li key={i} className="flex items-start gap-1"><FiMessageSquare size={12} className="text-gray-400 shrink-0 mt-0.5" /><span>{n.note} <span className="text-[11px] text-gray-400">{formatShort(n.createdAt)}</span></span></li>
                            ))}
                          </ul>
                        ) : o.latestNote ? (
                          <span className="flex items-center gap-1"><FiMessageSquare size={12} className="text-gray-400 shrink-0" /> {o.latestNote}{o.notesCount > 1 && <span className="text-gray-400"> (+{o.notesCount - 1})</span>}</span>
                        ) : <span className="text-gray-400">No notes</span>}
                        {o.query ? (() => { const st = queryStatusLabel(o.query.status, { isOffice, isMine: !o.consultant || o.consultant.id === user?.consultantId, consultantName: o.consultant?.name }); return <span className={`inline-block mt-1 text-[11px] px-1.5 py-0.5 rounded-full border ${st.className}`}>{st.label}</span>; })()
                          : canAsk(o) && o.paymentStatus !== 'Paid' && (
                            <span className="inline-flex items-center gap-1 mt-1 text-[11px] text-blue-600 group-hover:underline"><FiHelpCircle size={11} /> Ask {o.consultant.name}</span>
                          )}
                      </button>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr><td colSpan={7} className="p-8 text-center text-gray-400">
                    <FiFileText className="mx-auto mb-2" size={28} />
                    No orders for this period
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      <OrderQueryModal saleId={threadSaleId} isOpen={!!threadSaleId} onClose={() => setThreadSaleId(null)} onChanged={() => loadReport()} />
      <PaymentStatusModal sale={paymentModalSale} isOpen={!!paymentModalSale} onClose={() => setPaymentModalSale(null)}
        onUpdated={() => loadReport()} />
    </div>
  );
}
