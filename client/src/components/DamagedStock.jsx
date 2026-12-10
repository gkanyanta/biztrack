import { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import { FiAlertTriangle } from 'react-icons/fi';
import { getDamagedStock, clearDamagedStock } from '../services/api';
import { formatMoney } from '../utils/format';

// Returned goods that cannot be sold. They never count as stock on hand; they wait here until the
// office writes them off or sends them back to the supplier.
export default function DamagedStock({ currencySymbol }) {
  const [rows, setRows] = useState([]);
  const [clearing, setClearing] = useState(null);
  const [form, setForm] = useState({ qty: '', outcome: 'written_off', note: '' });
  const [busy, setBusy] = useState(false);

  const load = () => getDamagedStock().then(r => setRows(r.data)).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!rows.length) return null;

  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await clearDamagedStock(clearing.id, { ...form, qty: parseInt(form.qty, 10) });
      toast.success(form.outcome === 'written_off' ? 'Written off' : 'Recorded as sent back to the supplier');
      setClearing(null);
      load();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not clear it'); }
    finally { setBusy(false); }
  };

  const fmt = (v) => formatMoney(v, currencySymbol);
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <div className="bg-white rounded-xl border border-rose-200">
      <div className="px-4 py-3 border-b border-rose-100 flex items-center justify-between">
        <h2 className="font-semibold text-rose-800 flex items-center gap-2"><FiAlertTriangle size={16} /> Damaged returns</h2>
        <span className="text-sm text-gray-500">{fmt(total)} at cost · not counted as stock</span>
      </div>
      <div className="divide-y divide-gray-50 text-sm">
        {rows.map(r => (
          <div key={r.id} className="px-4 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-gray-800">{[r.name, r.variantLabel].filter(Boolean).join(' - ')} <span className="text-gray-400 text-xs">{r.sku}</span></span>
              <span className="flex items-center gap-3">
                <span className="font-medium">{r.damagedStock}</span>
                <span className="text-gray-500 w-24 text-right">{fmt(r.value)}</span>
                {clearing?.id !== r.id && (
                  <button onClick={() => { setClearing(r); setForm({ qty: String(r.damagedStock), outcome: 'written_off', note: '' }); }}
                    className="text-xs px-2 py-1 border border-rose-200 text-rose-700 rounded hover:bg-rose-50">Clear</button>
                )}
              </span>
            </div>
            {clearing?.id === r.id && (
              <form onSubmit={save} className="mt-2 flex flex-wrap gap-2 items-center">
                <input type="number" min="1" max={r.damagedStock} required value={form.qty} onChange={e => setForm({ ...form, qty: e.target.value })}
                  className="w-20 border border-gray-300 rounded-lg px-2 py-1 text-sm" />
                <select value={form.outcome} onChange={e => setForm({ ...form, outcome: e.target.value })} className="border border-gray-300 rounded-lg px-2 py-1 text-sm">
                  <option value="written_off">Write off</option>
                  <option value="returned_to_supplier">Sent back to supplier</option>
                </select>
                <input type="text" placeholder="Note (optional)" value={form.note} onChange={e => setForm({ ...form, note: e.target.value })}
                  className="flex-1 min-w-[8rem] border border-gray-300 rounded-lg px-2 py-1 text-sm" />
                <button type="button" onClick={() => setClearing(null)} className="text-xs px-2 py-1 border rounded">Cancel</button>
                <button type="submit" disabled={busy} className="text-xs px-2 py-1 bg-rose-600 text-white rounded disabled:opacity-50">{busy ? 'Saving...' : 'Confirm'}</button>
              </form>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
