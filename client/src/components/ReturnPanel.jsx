import { useState } from 'react';
import toast from 'react-hot-toast';
import { FiRotateCcw } from 'react-icons/fi';
import { createReturn, completeReturn, rejectReturn } from '../services/api';
import { formatMoney, formatDate, PAYMENT_METHODS } from '../utils/format';

// Goods coming back on one order, inside the order view. The office records a return outright; the
// sales supervisor does too within 14 days of delivery (older ones go to the office); a consultant
// asks for one on their own order and the office or supervisor completes or rejects it.

export const RETURN_REASONS = {
  faulty: 'Faulty', wrong_item: 'Wrong item sent', changed_mind: 'Customer changed their mind',
  failed_delivery: 'Failed delivery', other: 'Other',
};
// Who carries the cost unless the person recording it says otherwise.
const DEFAULT_BEARER = { faulty: 'business', wrong_item: 'business', changed_mind: 'consultant', failed_delivery: 'consultant', other: 'business' };
const RETURNABLE = ['Shipped', 'Delivered'];

const n = (v) => parseFloat(v || 0) || 0;
const input = 'border border-gray-300 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-rose-400';

// The money side, which only whoever completes a return decides.
function Terms({ terms, setTerms, reason, maxRefund, deliveryCost }) {
  const set = (k) => (e) => setTerms({ ...terms, [k]: e.target.value });
  // Left blank, the consultant is charged for getting it there and getting it back.
  const defaultRecovery = n(deliveryCost) + n(terms.returnFare);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-gray-600">Refund to customer (up to {formatMoney(maxRefund)})
          <input type="number" min="0" step="0.01" max={maxRefund} value={terms.refundAmount} onChange={set('refundAmount')} className={`${input} w-full mt-1`} />
        </label>
        <label className="text-xs text-gray-600">Paid back by
          <select value={terms.refundMethod} onChange={set('refundMethod')} className={`${input} w-full mt-1`} disabled={!n(terms.refundAmount)}>
            <option value="">Method</option>
            {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      </div>
      {n(terms.refundAmount) > 0 && (
        <input type="text" placeholder="Refund reference (optional)" value={terms.refundReference} onChange={set('refundReference')} className={`${input} w-full`} />
      )}
      <label className="text-xs text-gray-600 block">Return fare (what it cost to bring it back)
        <input type="number" min="0" step="0.01" placeholder="0" value={terms.returnFare} onChange={set('returnFare')} className={`${input} w-full mt-1`} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-gray-600">Cost carried by
          <select value={terms.costBearer || DEFAULT_BEARER[reason]} onChange={set('costBearer')} className={`${input} w-full mt-1`}>
            <option value="business">The business</option>
            <option value="consultant">The consultant</option>
          </select>
        </label>
        {(terms.costBearer || DEFAULT_BEARER[reason]) === 'consultant' && (
          <label className="text-xs text-gray-600">Recover from their pay
            <input type="number" min="0" step="0.01" placeholder={`${formatMoney(defaultRecovery)} (delivery + return fare)`} value={terms.recoveryAmount} onChange={set('recoveryAmount')} className={`${input} w-full mt-1`} />
          </label>
        )}
      </div>
    </div>
  );
}

const emptyTerms = { refundAmount: '', refundMethod: '', refundReference: '', costBearer: '', recoveryAmount: '', returnFare: '' };
const termsBody = (t) => ({
  refundAmount: n(t.refundAmount), refundMethod: t.refundMethod || null, refundReference: t.refundReference || null,
  ...(t.costBearer && { costBearer: t.costBearer }),
  ...(t.recoveryAmount !== '' && { recoveryAmount: n(t.recoveryAmount) }),
  ...(t.returnFare !== '' && { returnFare: n(t.returnFare) }),
});

export default function ReturnPanel({ sale, user, onChanged }) {
  const office = user?.role === 'admin' || user?.role === 'superadmin';
  const supervisor = user?.role === 'consultant' && !!user?.isSupervisor;
  const own = user?.role === 'consultant' && sale.consultantId === user?.consultantId;
  const decides = office || supervisor;
  const returns = sale.returns || [];
  const waiting = returns.find(r => r.status === 'requested');

  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState({});
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [condition, setCondition] = useState('sellable');
  const [terms, setTerms] = useState(emptyTerms);
  const [completing, setCompleting] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [rejectWhy, setRejectWhy] = useState('');
  const [busy, setBusy] = useState(false);

  const canStart = RETURNABLE.includes(sale.status) && !waiting && (decides || own);
  if (!returns.length && !canStart) return null;

  const lines = (sale.items || []).map(i => ({ item: i, qty: Math.min(i.qty, Math.max(0, parseInt(qty[i.id] || 0, 10) || 0)) })).filter(l => l.qty > 0);
  const value = lines.reduce((s, l) => s + l.qty * n(l.item.unitPrice), 0);
  const full = lines.length && (sale.items || []).every(i => lines.some(l => l.item.id === i.id && l.qty === i.qty));
  const maxRefund = Math.min(n(sale.amountPaid), full ? n(sale.totalPrice) : value);

  const reset = () => { setOpen(false); setQty({}); setReason(''); setNote(''); setCondition('sellable'); setTerms(emptyTerms); setCompleting(null); };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!lines.length) return toast.error('Choose what is coming back');
    setBusy(true);
    try {
      const { data } = await createReturn({
        saleId: sale.id, reason, note: note || null, condition,
        items: lines.map(l => ({ saleItemId: l.item.id, qty: l.qty })),
        ...(decides && termsBody(terms)),
      });
      toast.success(data.message || 'Return recorded');
      reset();
      onChanged?.();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not record the return'); }
    finally { setBusy(false); }
  };

  const complete = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await completeReturn(completing.id, { condition, ...termsBody(terms) });
      toast.success('Return completed');
      reset();
      onChanged?.();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not complete the return'); }
    finally { setBusy(false); }
  };

  const reject = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await rejectReturn(rejecting.id, rejectWhy);
      toast.success('Return rejected');
      setRejecting(null); setRejectWhy('');
      onChanged?.();
    } catch (err) { toast.error(err.response?.data?.error || 'Could not reject the return'); }
    finally { setBusy(false); }
  };

  // What the request being completed is worth, for the refund ceiling.
  const completingValue = completing ? completing.items.reduce((s, i) => s + i.qty * n(i.unitPrice), 0) : 0;
  const completingFull = completing?.kind === 'full';
  const completingMax = Math.min(n(sale.amountPaid), completingFull ? n(sale.totalPrice) : completingValue);

  return (
    <div className="bg-rose-50 border border-rose-200 rounded-lg p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="font-semibold text-rose-800 flex items-center gap-2"><FiRotateCcw size={14} /> Returns</h4>
        {canStart && !open && (
          <button onClick={() => setOpen(true)} className="text-xs bg-rose-600 text-white px-3 py-1 rounded-lg hover:bg-rose-700">
            {decides ? 'Record a return' : 'Ask for a return'}
          </button>
        )}
      </div>

      {returns.map(r => (
        <div key={r.id} className="bg-white rounded-lg px-3 py-2 text-xs space-y-1">
          <div className="flex justify-between gap-2">
            <span className="font-medium text-gray-800">
              {r.kind === 'full' ? 'All of it' : 'Part'} · {RETURN_REASONS[r.reason] || r.reason} · {r.condition === 'damaged' ? 'damaged' : 'back in stock'}
            </span>
            <span className={r.status === 'completed' ? 'text-rose-700' : r.status === 'requested' ? 'text-amber-700' : 'text-gray-500'}>
              {r.status === 'requested' ? 'waiting for the office' : r.status}
            </span>
          </div>
          <div className="text-gray-600">{(r.items || []).map(i => `${i.qty} × ${[i.product?.name, i.product?.variantLabel].filter(Boolean).join(' - ') || 'item'}`).join(', ')}</div>
          {r.note && <div className="text-gray-500">{r.note}</div>}
          {r.status === 'completed' && (
            <div className="text-gray-500">
              {n(r.refundAmount) > 0 ? `Refunded ${formatMoney(r.refundAmount)}${r.refundMethod ? ` by ${r.refundMethod}` : ''}` : 'No refund'}
              {n(r.returnFare) > 0 ? ` · return fare ${formatMoney(r.returnFare)}` : ''}
              {r.costBearer === 'consultant' && n(r.recoveryAmount) > 0 ? ` · ${formatMoney(r.recoveryAmount)} recovered from the consultant's pay` : ''}
            </div>
          )}
          {r.status === 'rejected' && r.rejectionReason && <div className="text-gray-500">Rejected: {r.rejectionReason}</div>}
          <div className="text-gray-400">
            {formatDate(r.createdAt)}{r.requestedBy?.name ? ` · asked by ${r.requestedBy.name}` : ''}{r.recordedBy?.name && r.status !== 'requested' ? ` · ${r.status} by ${r.recordedBy.name}` : ''}
          </div>
          {r.status === 'requested' && decides && !completing && !rejecting && (
            <div className="flex gap-2 pt-1">
              <button onClick={() => { setCompleting(r); setCondition(r.condition); setTerms(emptyTerms); }} className="px-2 py-1 bg-rose-600 text-white rounded hover:bg-rose-700">Complete</button>
              <button onClick={() => setRejecting(r)} className="px-2 py-1 border rounded hover:bg-gray-50">Reject</button>
            </div>
          )}
          {rejecting?.id === r.id && (
            <div className="flex gap-2 pt-1">
              <input autoFocus type="text" placeholder="Why, so the consultant knows" value={rejectWhy} onChange={e => setRejectWhy(e.target.value)} className={`${input} flex-1`} />
              <button onClick={() => { setRejecting(null); setRejectWhy(''); }} className="px-2 py-1 border rounded">Cancel</button>
              <button onClick={reject} disabled={busy || !rejectWhy.trim()} className="px-2 py-1 bg-gray-700 text-white rounded disabled:opacity-50">Reject</button>
            </div>
          )}
          {completing?.id === r.id && (
            <form onSubmit={complete} className="pt-2 space-y-2 border-t border-rose-100">
              <ConditionPicker condition={condition} setCondition={setCondition} />
              <Terms terms={terms} setTerms={setTerms} reason={r.reason} maxRefund={completingMax} deliveryCost={sale.shippingCost} />
              <div className="flex gap-2 justify-end">
                <button type="button" onClick={reset} className="px-3 py-1 border rounded-lg">Cancel</button>
                <button type="submit" disabled={busy} className="px-3 py-1 bg-rose-600 text-white rounded-lg disabled:opacity-50">{busy ? 'Saving...' : 'Complete return'}</button>
              </div>
            </form>
          )}
        </div>
      ))}

      {open && (
        <form onSubmit={submit} className="space-y-3 text-sm">
          <div className="space-y-1">
            <div className="text-xs text-gray-600">What is coming back</div>
            {(sale.items || []).map(i => (
              <div key={i.id} className="flex items-center justify-between bg-white rounded px-3 py-1.5">
                <span className="text-gray-700">{i.product?.name || 'Item'} <span className="text-gray-400">({i.qty} sold @ {formatMoney(i.unitPrice)})</span></span>
                <input type="number" min="0" max={i.qty} value={qty[i.id] ?? ''} placeholder="0"
                  onChange={e => setQty({ ...qty, [i.id]: e.target.value })} className={`${input} w-20 text-right`} />
              </div>
            ))}
            {lines.length > 0 && (
              <div className="text-xs text-rose-700">
                {full ? 'The whole order comes back, so it will be cancelled.' : `Worth ${formatMoney(value)}; the order keeps the rest.`}
              </div>
            )}
          </div>
          <select required value={reason} onChange={e => setReason(e.target.value)} className={`${input} w-full`}>
            <option value="">Why is it coming back?</option>
            {Object.entries(RETURN_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input type="text" placeholder={reason === 'other' ? 'What happened? *' : 'Note (optional)'} required={reason === 'other'}
            value={note} onChange={e => setNote(e.target.value)} className={`${input} w-full`} />
          <ConditionPicker condition={condition} setCondition={setCondition} />
          {decides && <Terms terms={terms} setTerms={setTerms} reason={reason} maxRefund={maxRefund} deliveryCost={sale.shippingCost} />}
          {!office && (
            <p className="text-xs text-gray-500">
              {supervisor ? 'More than 14 days after delivery, this goes to the office to complete.' : 'The office or the sales supervisor confirms it, and settles any refund.'}
            </p>
          )}
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={reset} className="px-3 py-1 text-xs border rounded-lg hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={busy} className="px-3 py-1 text-xs bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-50">
              {busy ? 'Saving...' : decides ? 'Record return' : 'Send to the office'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function ConditionPicker({ condition, setCondition }) {
  return (
    <div className="flex gap-4 text-xs text-gray-700">
      <label className="flex items-center gap-1"><input type="radio" checked={condition === 'sellable'} onChange={() => setCondition('sellable')} /> Can be sold again</label>
      <label className="flex items-center gap-1"><input type="radio" checked={condition === 'damaged'} onChange={() => setCondition('damaged')} /> Damaged</label>
    </div>
  );
}
