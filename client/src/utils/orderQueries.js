// How a query thread's status reads, depending on who is looking at it.
//
// Three viewers: the office, the consultant the thread is addressed to, and the sales supervisor
// looking at a colleague's thread. Only the second is ever told "Needs your reply": the supervisor
// follows a colleague's question up, she does not owe the answer.
//
// isMine: the thread is about one of the viewer's own orders. Ignored for the office.
export function queryStatusLabel(status, { isOffice = false, isMine = true, consultantName } = {}) {
  const who = consultantName || 'consultant';
  if (status === 'closed') return { label: 'Closed', className: 'bg-gray-100 text-gray-500 border-gray-200' };
  if (isOffice) {
    return status === 'answered'
      ? { label: 'Replied', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
      : { label: `Waiting on ${who}`, className: 'bg-amber-50 text-amber-700 border-amber-200' };
  }
  if (!isMine) {
    return status === 'open'
      ? { label: `Waiting on ${who}`, className: 'bg-amber-50 text-amber-700 border-amber-200' }
      : { label: `${who} replied · with office`, className: 'bg-blue-50 text-blue-700 border-blue-200' };
  }
  return status === 'open'
    ? { label: 'Needs your reply', className: 'bg-red-50 text-red-700 border-red-200' }
    : { label: 'Sent to office', className: 'bg-blue-50 text-blue-700 border-blue-200' };
}
