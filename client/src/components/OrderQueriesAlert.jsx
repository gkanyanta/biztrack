import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiHelpCircle, FiChevronRight, FiUsers } from 'react-icons/fi';
import { getOrderQuerySummary } from '../services/api';
import { useAuth } from '../hooks/useAuth';

// On the dashboard: the office sees consultants' replies waiting to be read; a consultant sees
// the office's questions waiting for an answer. The sales supervisor also sees, separately, how
// many of her colleagues' queries are still waiting on them, which she follows up rather than answers.
export default function OrderQueriesAlert() {
  const { user } = useAuth();
  const isOffice = user?.role === 'admin' || user?.role === 'superadmin';
  const [summary, setSummary] = useState(null);
  useEffect(() => { getOrderQuerySummary().then(res => setSummary(res.data)).catch(() => setSummary(null)); }, []);
  const waiting = summary?.waitingOnYou || 0;
  const team = summary?.team?.waitingOnConsultants || 0;
  if (!waiting && !team) return null;
  const text = isOffice
    ? `${waiting} consultant repl${waiting === 1 ? 'y' : 'ies'} to your order queries`
    : `The office has ${waiting} question${waiting === 1 ? '' : 's'} about your own orders`;
  return (
    <div className="space-y-2">
      {waiting > 0 && (
        <Link to="/order-queries"
          className={`flex items-center gap-3 rounded-xl px-4 py-3 text-sm border ${isOffice ? 'bg-emerald-50 border-emerald-200 hover:bg-emerald-100 text-emerald-900' : 'bg-red-50 border-red-200 hover:bg-red-100 text-red-900'}`}>
          <FiHelpCircle className="shrink-0" size={18} />
          <span className="flex-1">{text}</span>
          <span className="font-medium whitespace-nowrap">{isOffice ? 'Read' : 'Reply'}</span>
          <FiChevronRight />
        </Link>
      )}
      {team > 0 && (
        <Link to="/order-queries?view=team"
          className="flex items-center gap-3 rounded-xl px-4 py-3 text-sm border bg-purple-50 border-purple-200 hover:bg-purple-100 text-purple-900">
          <FiUsers className="shrink-0" size={18} />
          <span className="flex-1">Supervisor: {team} team quer{team === 1 ? 'y is' : 'ies are'} still waiting on a consultant</span>
          <span className="font-medium whitespace-nowrap">Follow up</span>
          <FiChevronRight />
        </Link>
      )}
    </div>
  );
}
