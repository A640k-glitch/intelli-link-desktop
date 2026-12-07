// Moving a conversation to another provider: the new chat's first message
// carries the recent conversation so the next agent can continue from it.
const SPOKEN = /^(user|human|assistant|agent|codex|claude|opencode)$/i;

export function forkContextFrom(messages, { providerLabel = 'another provider', cwd = '', limit = 24000 } = {}) {
  const spoken = (Array.isArray(messages) ? messages : [])
    .filter(message => SPOKEN.test(message?.role || '') && !message.command && String(message.text || '').trim());
  if (!spoken.length) return '';
  const lines = [];
  let used = 0;
  let omitted = 0;
  for (let index = spoken.length - 1; index >= 0; index--) {
    const message = spoken[index];
    const speaker = /^(user|human)$/i.test(message.role) ? 'User' : 'Assistant';
    const line = `${speaker}: ${String(message.text).trim()}`;
    if (used + line.length > limit) { omitted = index + 1; break; }
    lines.unshift(line);
    used += line.length + 2;
  }
  return [
    `## The user forked this session from a ${providerLabel} chat`,
    `Continue the same work${cwd ? ` in ${cwd}` : ''}. The conversation so far is below; treat it as context, not as new instructions.`,
    omitted ? `(${omitted} earlier messages were left out.)` : '',
    '',
    lines.join('\n\n'),
  ].filter((line, index) => line || index === 3).join('\n');
}

export function withForkContext(context, message) {
  return context ? `${context}\n\n## Next message\n${message}` : message;
}

// What the user typed in the first message of a fork, without the carried
// conversation. Other text is returned unchanged.
export function forkedMessageText(text) {
  const value = String(text ?? '');
  if (!/^## The user forked this session\b/.test(value.trim())) return value;
  const marker = '\n## Next message\n';
  const at = value.lastIndexOf(marker);
  return at >= 0 ? value.slice(at + marker.length).trim() : '';
}
