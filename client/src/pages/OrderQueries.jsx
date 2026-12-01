import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FiHelpCircle, FiChevronRight, FiUser, FiUsers } from 'react-icons/fi';
import { getOrderQueries, getOrderQuerySummary } from '../services/api';
import { formatMoney, formatDateTime } from '../utils/format';
import { queryStatusLabel } from '../utils/orderQueries';
import LoadingSpinner from '../components/LoadingSpinner';
import OrderQueryModal from '../components/OrderQueryModal';
import { useAuth } from '../hooks/useAuth';

// Tabs per viewer. The status a tab lists is the same everywhere ('open' waits on the consultant,
// 'answered' on the office); only what that means to the person looking changes.
const TABS = {
  office: [{ key: 'answered', label: 'Replied' }, { key: 'open', label: 'Waiting on consultant' }, { key: 'closed', label: 'Closed' }],
  mine: [{ key: 'open', label: 'Needs your reply' }, { key: 'answered', label: 'Sent to office' }, { key: 'closed', label: 'Closed' }],
  team: [{ key: 'open', label: 'Waiting on consultant' }, { key: 'answered', label: 'Replied' }, { key: 'closed', label: 'Closed' }],
};

// Every question the office has asked about an order, sorted by whose turn it is. The office
// raises them from the Sales Report; consultants answer them here. The sales supervisor has two
// lists: her own orders, which she answers like anyone else, and the team's, which she follows up.
export default function OrderQueries() {
  const { user } = useAuth();
  const isOffice = user?.role === 'admin' || user?.role === 'superadmin';
  const isSupervisor = user?.role === 'consultant' && !!user?.isSupervisor;
  const [searchParams, setSearchParams] = useSearchParams();
  const view = isOffice ? 'office' : (isSupervisor && searchParams.get('view') === 'team' ? 'team' : 'mine');
  const tabs = TABS[view];
  const [tab, setTab] = useState(tabs[0].key);
  const [queries, setQueries] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [threadSaleId, setThreadSaleId] = useState(null);

  const load = () => {
    const params = { status: tab, ...(isSupervisor && { scope: view }) };
    getOrderQueries(params).then(res => setQueries(res.data)).catch(() => setQueries([])).finally(() => setLoading(false));
    if (isSupervisor) getOrderQuerySummary().then(res => setSummary(res.data)).catch(() => {});
  };
  useEffect(() => { setLoading(true); load(); }, [tab, view]);

  const switchView = (next) => {
    if (next === view) return;
    setTab(TABS[next][0].key);
    setSearchParams(next === 'team' ? { view: 'team' } : {});
  };

  const intro = {
    office: 'Questions you have asked consultants about orders. Ask from the Sales Report: tap the Outstanding total, then open an order.',
    mine: isSupervisor
      ? 'Questions from the office about your own orders. These are yours to answer.'
      : 'Questions from the office about your orders. Open one to reply.',
    team: "Questions to your colleagues about their orders, from the office or from you. The consultant answers; you follow up, and close a query once it is settled. Ask about an order from the Sales Report.",
  }[view];

  const mineCount = summary?.waitingOnYou || 0;
  const teamCount = summary?.team?.waitingOnConsultants || 0;

  return (
    <div className="space-y-4 pb-20 lg:pb-0">
      <div>
        <h1 className="text-2xl font-bold text-gray-800">Order Queries</h1>
        <p className="text-sm text-gray-500">{intro}</p>
      </div>

      {isSupervisor && (
        <div className="grid grid-cols-2 gap-2 max-w-xl">
          <button onClick={() => switchView('mine')}
            className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${view === 'mine' ? 'border-red-300 bg-red-50 ring-2 ring-red-200' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
            <div className="flex items-center gap-1.5 text-sm font-semibold text-gray-800"><FiUser size={14} /> My orders</div>
            <div className="text-xs text-gray-500 mt-0.5">As consultant: you reply</div>
            <div className={`text-xs mt-1 font-medium ${mineCount ? 'text-red-700' : 'text-gray-400'}`}>{mineCount ? `${mineCount} need${mineCount === 1 ? 's' : ''} your reply` : 'Nothing to answer'}</div>
          </button>
          <button onClick={() => switchView('team')}
            className={`text-left rounded-xl border px-3 py-2.5 transition-colors ${view === 'team' ? 'border-purple-300 bg-purple-50 ring-2 ring-purple-200' : 'border-gray-200 bg-white hover:bg-gray-50'}`}>
            <div className="flex items-center gap-1.5 text-sm font-semibold text-gray-800"><FiUsers size={14} /> Team</div>
            <div className="text-xs text-gray-500 mt-0.5">As supervisor: you follow up</div>
            <div className={`text-xs mt-1 font-medium ${teamCount ? 'text-purple-700' : 'text-gray-400'}`}>{teamCount ? `${teamCount} waiting on a consultant` : 'Nobody behind'}</div>
          </button>
        </div>
      )}

      <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
        {tabs.map(t => (
          <button key={t.key} onClick={() => { if (t.key !== tab) setTab(t.key); }}
            className={`px-3 py-1.5 text-sm ${tab === t.key ? (view === 'team' ? 'bg-purple-600 text-white' : 'bg-blue-600 text-white') : 'bg-white text-gray-600 hover:bg-gray-50'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {loading ? <LoadingSpinner /> : queries.length === 0 ? (
        <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-sm text-gray-400">
          <FiHelpCircle className="mx-auto mb-2" size={28} />
          Nothing here.
        </div>
      ) : (
        <div className={`bg-white rounded-xl border divide-y divide-gray-100 ${view === 'team' ? 'border-purple-100' : 'border-gray-100'}`}>
          {queries.map(q => {
            const st = queryStatusLabel(q.status, { isOffice, isMine: view !== 'team', consultantName: q.consultant?.name });
            return (
              <button key={q.id} onClick={() => setThreadSaleId(q.saleId)} className="w-full text-left p-3 flex items-center gap-3 hover:bg-gray-50">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-gray-800">{q.order.orderNumber}</span>
                    <span className="text-gray-600 text-sm">{q.order.customerName}</span>
                    {(isOffice || view === 'team') && <span className="text-xs text-gray-500">· {q.consultant?.name}'s order</span>}
                    <span className={`text-[11px] px-1.5 py-0.5 rounded-full border ${st.className}`}>{st.label}</span>
                  </div>
                  {q.lastMessage && (
                    <p className="text-sm text-gray-500 truncate mt-0.5">
                      <span className="text-gray-700">{q.lastMessage.authorName}{q.lastMessage.authorRole === 'supervisor' ? ' (supervisor)' : ''}:</span> {q.lastMessage.message}
                    </p>
                  )}
                  <p className="text-xs text-gray-400 mt-0.5">
                    {q.order.balance > 0 ? `${formatMoney(q.order.balance)} still owed` : 'Paid in full'} · {q.order.paymentStatus} · updated {formatDateTime(q.updatedAt)}
                  </p>
                </div>
                <FiChevronRight className="text-gray-400 shrink-0" />
              </button>
            );
          })}
        </div>
      )}

      <OrderQueryModal saleId={threadSaleId} isOpen={!!threadSaleId} onClose={() => setThreadSaleId(null)} onChanged={() => load()} />
    </div>
  );
}
