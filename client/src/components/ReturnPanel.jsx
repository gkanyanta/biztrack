import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { FiRotateCcw } from 'react-icons/fi';
import { createReturn, completeReturn, rejectReturn, getProducts, getConsultants } from '../services/api';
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
export const EXCHANGE_TYPES = {
  return: 'Return (nothing goes back out)',
  replacement: 'Replace with the same item',
  swap: 'Swap for something else',
};
const TYPE_SHORT = { return: 'Return', replacement: 'Replacement', swap: 'Swap' };
const itemName = (p) => [p?.name, p?.variantLabel].filter(Boolean).join(' - ') || 'item';

const n = (v) => parseFloat(v || 0) || 0;
const input = 'border border-gray-300 rounded-lg px-3 py-1.5 text-sm outline-none focus:ring-2 focus:ring-rose-400';

// The money side, which only whoever completes a return decides.
function Terms({ terms, setTerms, reason, maxRefund, deliveryCost, type = 'return', swapRefund = 0 }) {
  const set = (k) => (e) => setTerms({ ...terms, [k]: e.target.value });
  // Left blank, the consultant is charged the fare and, when the order is lost, its delivery too.
  const defaultRecovery = (type === 'return' ? n(deliveryCost) : 0) + n(terms.returnFare);
  return (
    <div className="space-y-2">
      {type === 'swap' && swapRefund > 0 && (
        <label className="text-xs text-gray-600 block">Refund the difference ({formatMoney(swapRefund)}) by
          <select value={terms.refundMethod} onChange={set('refundMethod')} className={`${input} w-full mt-1`}>
            <option value="">Method</option>
            {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      )}
      {type === 'return' && <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-gray-600">Refund to customer (up to {formatMoney(maxRefund)})
          <input type="number" min="0" step="0.01" max={maxRefund} value={terms.refundAmount} onChange={set('refundAmount')} className={`${input} w-full mt-1`} />
        </label>
        <label className="text-xs text-gray-600">Paid back by
          <select value={terms.refundMethod} onChange={set('refundMethod')} className={`${input} w-full mt-1`} disabled={!n(terms.refundAmount)}>
            <option value="">Method</option>
            {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      </div>}
      {type === 'return' && n(terms.refundAmount) > 0 && (
        <input type="text" placeholder="Refund reference (optional)" value={terms.refundReference} onChange={set('refundReference')} className={`${input} w-full`} />
      )}
      <label className="text-xs text-gray-600 block">{type === 'return' ? 'Return fare (what it cost to bring it back)' : 'Fares for the exchange (collecting and sending out)'}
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
            <input type="number" min="0" step="0.01" placeholder={`${formatMoney(defaultRecovery)} (${type === 'return' ? 'delivery + return fare' : 'exchange fares'})`} value={terms.recoveryAmount} onChange={set('recoveryAmount')} className={`${input} w-full mt-1`} />
          </label>
        )}
      </div>
    </div>
  );
}

const emptyTerms = { refundAmount: '', refundMethod: '', refundReference: '', costBearer: '', recoveryAmount: '', returnFare: '' };
const termsBody = (t, type = 'return') => ({
  ...(type === 'return' && { refundAmount: n(t.refundAmount) }), refundMethod: t.refundMethod || null, refundReference: t.refundReference || null,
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
  const [type, setType] = useState('return');
  const [outItems, setOutItems] = useState([]);
  const [source, setSource] = useState('');
  const [products, setProducts] = useState([]);
  const [locations, setLocations] = useState([]);

  // What a swap can go out as, and (for the office) where else the new goods can come from.
  useEffect(() => {
    if (!open || type === 'return') return;
    if (type === 'swap' && !products.length) getProducts().then(res => setProducts(res.data.filter(p => p.isActive))).catch(() => {});
    if (office && !locations.length) getConsultants().then(res => setLocations(res.data.filter(c => c.isActive))).catch(() => {});
  }, [open, type]);

  const canStart = RETURNABLE.includes(sale.status) && !waiting && (decides || own);
  if (!returns.length && !canStart) return null;

  const lines = (sale.items || []).map(i => ({ item: i, qty: Math.min(i.qty, Math.max(0, parseInt(qty[i.id] || 0, 10) || 0)) })).filter(l => l.qty > 0);
  const value = lines.reduce((s, l) => s + l.qty * n(l.item.unitPrice), 0);
  const full = lines.length && (sale.items || []).every(i => lines.some(l => l.item.id === i.id && l.qty === i.qty));
  const maxRefund = Math.min(n(sale.amountPaid), full ? n(sale.totalPrice) : value);

  const reset = () => { setOpen(false); setQty({}); setReason(''); setNote(''); setCondition('sellable'); setTerms(emptyTerms); setCompleting(null); setType('return'); setOutItems([]); setSource(''); };

  // A swap's new goods, priced as they will go on the order, and what that does to the total.
  const priceOf = (o) => (office && o.unitPrice !== '' && o.unitPrice !== undefined) ? n(o.unitPrice) : n(products.find(p => p.id === o.productId)?.sellingPrice);
  const outChosen = outItems.filter(o => o.productId && parseInt(o.qty, 10) > 0);
  const outValue = outChosen.reduce((s, o) => s + parseInt(o.qty, 10) * priceOf(o), 0);
  const swapTotal = n(sale.totalPrice) - value + outValue;
  const swapRefund = Math.max(0, n(sale.amountPaid) - swapTotal);
  const swapOwed = Math.max(0, swapTotal - n(sale.amountPaid));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!lines.length) return toast.error('Choose what is coming back');
    setBusy(true);
    try {
      if (type === 'swap' && !outChosen.length) { setBusy(false); return toast.error('Choose what the customer gets instead'); }
      const { data } = await createReturn({
        saleId: sale.id, type, reason, note: note || null, condition,
        items: lines.map(l => ({ saleItemId: l.item.id, qty: l.qty })),
        ...(type === 'swap' && { outItems: outChosen.map(o => ({ productId: o.productId, qty: parseInt(o.qty, 10), ...(office && o.unitPrice !== '' && o.unitPrice !== undefined && { unitPrice: n(o.unitPrice) }) })) }),
        ...(type !== 'return' && source && { stockSourceConsultantId: source }),
        ...(decides && termsBody(terms, type)),
      });
      toast.success(data.message || 'Recorded');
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
      await completeReturn(completing.id, { condition, ...termsBody(terms, completing.type || 'return') });
      toast.success(`${TYPE_SHORT[completing.type || 'return']} completed`);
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
        <h4 className="font-semibold text-rose-800 flex items-center gap-2"><FiRotateCcw size={14} /> Returns and exchanges</h4>
        {canStart && !open && (
          <button onClick={() => setOpen(true)} className="text-xs bg-rose-600 text-white px-3 py-1 rounded-lg hover:bg-rose-700">
            {decides ? 'Record a return or exchange' : 'Ask for a return or exchange'}
          </button>
        )}
      </div>

      {returns.map(r => (
        <div key={r.id} className="bg-white rounded-lg px-3 py-2 text-xs space-y-1">
          <div className="flex justify-between gap-2">
            <span className="font-medium text-gray-800">
              {TYPE_SHORT[r.type || 'return']}{(r.type || 'return') === 'return' ? ` · ${r.kind === 'full' ? 'all of it' : 'part'}` : ''} · {RETURN_REASONS[r.reason] || r.reason} · {r.condition === 'damaged' ? 'damaged' : 'back in stock'}
            </span>
            <span className={r.status === 'completed' ? 'text-rose-700' : r.status === 'requested' ? 'text-amber-700' : 'text-gray-500'}>
              {r.status === 'requested' ? 'waiting for the office' : r.status}
            </span>
          </div>
          <div className="text-gray-600">{(r.outItems || []).length ? 'Back: ' : ''}{(r.items || []).map(i => `${i.qty} × ${itemName(i.product)}`).join(', ')}</div>
          {(r.outItems || []).length > 0 && (
            <div className="text-gray-600">Out: {r.outItems.map(i => `${i.qty} × ${itemName(i.product)} @ ${formatMoney(i.unitPrice)}`).join(', ')}</div>
          )}
          {r.note && <div className="text-gray-500">{r.note}</div>}
          {r.status === 'completed' && (
            <div className="text-gray-500">
              {r.type === 'replacement' ? 'Order unchanged' : n(r.refundAmount) > 0 ? `Refunded ${formatMoney(r.refundAmount)}${r.refundMethod ? ` by ${r.refundMethod}` : ''}` : 'No refund'}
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
              <Terms terms={terms} setTerms={setTerms} reason={r.reason} maxRefund={completingMax} deliveryCost={sale.shippingCost} type={r.type || 'return'}
                swapRefund={r.type === 'swap' ? Math.max(0, n(sale.amountPaid) - (n(sale.totalPrice) - completingValue + (r.outItems || []).reduce((s, o) => s + o.qty * n(o.unitPrice), 0))) : 0} />
              <div className="flex gap-2 justify-end">
                <button type="button" onClick={reset} className="px-3 py-1 border rounded-lg">Cancel</button>
                <button type="submit" disabled={busy} className="px-3 py-1 bg-rose-600 text-white rounded-lg disabled:opacity-50">{busy ? 'Saving...' : `Complete ${TYPE_SHORT[r.type || 'return'].toLowerCase()}`}</button>
              </div>
            </form>
          )}
        </div>
      ))}

      {open && (
        <form onSubmit={submit} className="space-y-3 text-sm">
          <select value={type} onChange={e => { setType(e.target.value); setTerms(emptyTerms); }} className={`${input} w-full`}>
            {Object.entries(EXCHANGE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <div className="space-y-1">
            <div className="text-xs text-gray-600">What is coming back</div>
            {(sale.items || []).map(i => (
              <div key={i.id} className="flex items-center justify-between bg-white rounded px-3 py-1.5">
                <span className="text-gray-700">{i.product?.name || 'Item'} <span className="text-gray-400">({i.qty} sold @ {formatMoney(i.unitPrice)})</span></span>
                <input type="number" min="0" max={i.qty} value={qty[i.id] ?? ''} placeholder="0"
                  onChange={e => setQty({ ...qty, [i.id]: e.target.value })} className={`${input} w-20 text-right`} />
              </div>
            ))}
            {lines.length > 0 && type === 'return' && (
              <div className="text-xs text-rose-700">
                {full ? 'The whole order comes back, so it will be cancelled.' : `Worth ${formatMoney(value)}; the order keeps the rest.`}
              </div>
            )}
            {lines.length > 0 && type === 'replacement' && (
              <div className="text-xs text-rose-700">The same {lines.length > 1 ? 'items go' : 'item goes'} out in {lines.length > 1 ? 'their' : 'its'} place; the order and its price stay as they are.</div>
            )}
          </div>
          {type === 'swap' && (
            <div className="space-y-1">
              <div className="text-xs text-gray-600">What the customer gets instead</div>
              {outItems.map((o, idx) => (
                <div key={idx} className="flex items-center gap-2 bg-white rounded px-2 py-1.5">
                  <select value={o.productId} onChange={e => setOutItems(outItems.map((x, j) => j === idx ? { ...x, productId: e.target.value } : x))} className={`${input} flex-1 min-w-0`}>
                    <option value="">Choose an item</option>
                    {products.map(p => <option key={p.id} value={p.id}>{itemName(p)} · {formatMoney(p.sellingPrice)} · {p.stock} in store</option>)}
                  </select>
                  <input type="number" min="1" value={o.qty} onChange={e => setOutItems(outItems.map((x, j) => j === idx ? { ...x, qty: e.target.value } : x))} className={`${input} w-16 text-right`} />
                  {office && (
                    <input type="number" min="0" step="0.01" placeholder="Price" value={o.unitPrice} onChange={e => setOutItems(outItems.map((x, j) => j === idx ? { ...x, unitPrice: e.target.value } : x))} className={`${input} w-24 text-right`} />
                  )}
                  <button type="button" onClick={() => setOutItems(outItems.filter((_, j) => j !== idx))} className="text-xs text-gray-500 px-1">✕</button>
                </div>
              ))}
              <button type="button" onClick={() => setOutItems([...outItems, { productId: '', qty: '1', unitPrice: '' }])} className="text-xs text-rose-700 hover:underline">+ Add an item</button>
              {lines.length > 0 && outChosen.length > 0 && (
                <div className="text-xs text-rose-700">
                  New order total {formatMoney(swapTotal)}. {swapRefund > 0 ? `Refund ${formatMoney(swapRefund)} to the customer.` : swapOwed > 0 ? `The customer tops up ${formatMoney(swapOwed)}; record it as a payment on the order.` : 'Nothing to pay or refund.'}
                </div>
              )}
            </div>
          )}
          {type !== 'return' && office && (
            <label className="text-xs text-gray-600 block">Take the new goods from
              <select value={source} onChange={e => setSource(e.target.value)} className={`${input} w-full mt-1`}>
                <option value="">Where the original came from</option>
                <option value="main">Main store</option>
                {locations.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          )}
          <select required value={reason} onChange={e => setReason(e.target.value)} className={`${input} w-full`}>
            <option value="">Why is it coming back?</option>
            {Object.entries(RETURN_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input type="text" placeholder={reason === 'other' ? 'What happened? *' : 'Note (optional)'} required={reason === 'other'}
            value={note} onChange={e => setNote(e.target.value)} className={`${input} w-full`} />
          <ConditionPicker condition={condition} setCondition={setCondition} />
          {decides && <Terms terms={terms} setTerms={setTerms} reason={reason} maxRefund={maxRefund} deliveryCost={sale.shippingCost} type={type} swapRefund={swapRefund} />}
          {!office && (
            <p className="text-xs text-gray-500">
              {supervisor ? 'More than 14 days after delivery, this goes to the office to complete.' : 'The office or the sales supervisor confirms it, and settles any refund.'}
            </p>
          )}
          <div className="flex gap-2 justify-end">
            <button type="button" onClick={reset} className="px-3 py-1 text-xs border rounded-lg hover:bg-gray-50">Cancel</button>
            <button type="submit" disabled={busy} className="px-3 py-1 text-xs bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-50">
              {busy ? 'Saving...' : decides ? `Record ${TYPE_SHORT[type].toLowerCase()}` : 'Send to the office'}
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
