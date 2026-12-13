// What the app stores of a chat. Codex, Claude Code and OpenCode keep every transcript in their
// own stores and the companion re-reads it when a chat opens, so the app keeps no second copy of
// those messages. A chat only the app holds (Claude through the direct API, or no provider id
// yet) keeps its messages, because nothing else has them.

const OPENCODE_SESSION = /^ses_[a-zA-Z0-9_-]+$/;
const RECOVERY_STATES = new Set([
  'starting',
  'working',
  'responding',
  'running',
  'failed',
  'error',
  'interrupted',
  'stopped',
  'cancelled',
]);

export function hasRecoveryMessages(chat) {
  return Boolean(chat?.messages?.length) && RECOVERY_STATES.has(chat.state);
}

export function providerKeepsHistory(chat) {
  if (!chat?.threadId) return false;
  if (chat.provider === 'antigravity') return false;
  if (chat.provider === 'codex') return true;
  if (chat.provider === 'opencode') return OPENCODE_SESSION.test(String(chat.sessionId || ''));
  if (chat.provider === 'claude') {
    const apiOnly = Array.isArray(chat.messages) && chat.messages.some((message) => message?.providerContent);
    return Boolean(chat.sessionId) && chat.claudeTransport !== 'api' && !apiOnly;
  }
  return false;
}

// The copy to persist; the live chat object is never changed.
export function forStorage(chat) {
  if (!providerKeepsHistory(chat) || hasRecoveryMessages(chat) || !chat.messages?.length) return chat;
  if (
    !chat.historyFromBackup &&
    (chat.messages.length > 2000 || chat.messages.some((message) => message?.text?.length > 8000))
  )
    return chat;
  const title =
    chat.title ||
    chat.messages
      .find((message) => message.role === 'user' && message.text)
      ?.text.replace(/\s+/g, ' ')
      .slice(0, 90);
  const { historyFromBackup, ...metadata } = chat;
  return { ...metadata, ...(title ? { title } : {}), messages: [] };
}
