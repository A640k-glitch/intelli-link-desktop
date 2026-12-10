// The approval card: an agent's question or permission request, shown in the
// chat it belongs to instead of a pop-out dialog, so the page stays usable
// while the agent waits. app.js owns the content (renderApproval) and the
// answers; this module decides where the card sits and what a key does.

// 'chat': inside the open chat's flow, above the composer. 'floating': pinned
// to the bottom of the window when another page or another chat is showing.
export function approvalPlacement({ view, selected, threadId }) {
  return view === 'chat' && (!threadId || threadId === selected) ? 'chat' : 'floating';
}

export function approvalKeyAction(event, { isQuestion }) {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) return isQuestion ? 'submit' : null;
  if (event.key === 'Escape') return isQuestion ? 'dismiss' : 'hint';
  return null;
}

export function placeApprovalCard(card, slot, placement) {
  if (!card || !slot) return;
  const floating = placement === 'floating';
  card.classList.toggle('is-floating', floating);
  const home = floating ? document.body : slot;
  if (card.parentElement !== home) home.append(card);
}
