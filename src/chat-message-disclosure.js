const CHAT_USER_MESSAGE_COLLAPSE_HEIGHT = 220;

export function syncChatUserMessageDisclosure(row, bubble) {
  if (!row?.classList.contains('me') || !bubble || bubble.hidden) return;
  let button = bubble.querySelector('[data-chat-message-disclosure]');
  if (!button) {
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
  }

  bubble.classList.remove('is-collapsed');
  button.hidden = true;
  const isLong = bubble.scrollHeight > CHAT_USER_MESSAGE_COLLAPSE_HEIGHT + 2;
  if (!isLong) {
    button.remove();
    delete row.dataset.chatMessageExpanded;
    return;
  }

  button.hidden = false;
  const expanded = row.dataset.chatMessageExpanded === 'true';
  bubble.classList.toggle('is-collapsed', !expanded);
  button.textContent = expanded ? 'Show less' : 'Show more';
  button.setAttribute('aria-expanded', String(expanded));
}
