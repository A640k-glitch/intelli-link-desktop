const CHAT_USER_MESSAGE_COLLAPSE_HEIGHT = 220;

function disclosureButton(row, bubble) {
  let button = bubble.querySelector('[data-chat-message-disclosure]');
  if (button) return button;
  button = document.createElement('button');
  button.type = 'button';
  button.className = 'chat-message-disclosure';
  button.dataset.chatMessageDisclosure = '';
  button.setAttribute('aria-expanded', 'false');
  button.textContent = 'Show more';
  button.addEventListener('click', () => {
    const expanded = row.dataset.chatMessageExpanded !== 'true';
    row.dataset.chatMessageExpanded = String(expanded);
    bubble.classList.toggle('is-collapsed', !expanded);
    button.textContent = expanded ? 'Show less' : 'Show more';
    button.setAttribute('aria-expanded', String(expanded));
  });
  bubble.append(button);
  return button;
}

// Long user messages fold to a "Show more" row. A list of them is handled in three passes (reset, measure,
// apply) so the browser lays out once, not once per message: measuring each message right after changing it
// forced a full layout every time and took half a second on a long chat.
export function syncChatUserMessageDisclosures(pairs) {
  const items = [];
  for (const [row, bubble] of pairs) {
    if (!row?.classList.contains('me') || !bubble || bubble.hidden) continue;
    const button = bubble.querySelector('[data-chat-message-disclosure]');
    if (bubble.classList.contains('is-collapsed')) bubble.classList.remove('is-collapsed');
    if (button && !button.hidden) button.hidden = true;
    items.push({ row, bubble, button });
  }
  const isLong = items.map(({ bubble }) => bubble.scrollHeight > CHAT_USER_MESSAGE_COLLAPSE_HEIGHT + 2);
  items.forEach(({ row, bubble, button }, index) => {
    if (!isLong[index]) {
      if (button) button.remove();
      if ('chatMessageExpanded' in row.dataset) delete row.dataset.chatMessageExpanded;
      return;
    }
    const control = button || disclosureButton(row, bubble);
    control.hidden = false;
    const expanded = row.dataset.chatMessageExpanded === 'true';
    bubble.classList.toggle('is-collapsed', !expanded);
    control.textContent = expanded ? 'Show less' : 'Show more';
    control.setAttribute('aria-expanded', String(expanded));
  });
}

export function syncChatUserMessageDisclosure(row, bubble) {
  syncChatUserMessageDisclosures([[row, bubble]]);
}
