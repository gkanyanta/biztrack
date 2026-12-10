// Goods that came back on an order, beside its status: all of it, some of it, or a request waiting.
export default function ReturnTag({ sale }) {
  const returns = sale?.returns || [];
  if (!returns.length) return null;
  const full = returns.some(r => r.kind === 'full' && r.status === 'completed');
  const part = returns.some(r => r.kind === 'partial' && r.status === 'completed');
  const asked = returns.some(r => r.status === 'requested');
  const tag = full ? ['Returned', 'bg-rose-50 text-rose-700 border-rose-200']
    : asked ? ['Return asked', 'bg-amber-50 text-amber-700 border-amber-200']
    : part ? ['Part returned', 'bg-rose-50 text-rose-700 border-rose-200'] : null;
  if (!tag) return null;
  return <span className={`inline-block mt-1 ml-1 text-[10px] px-1.5 py-0.5 rounded border whitespace-nowrap ${tag[1]}`}>{tag[0]}</span>;
}
