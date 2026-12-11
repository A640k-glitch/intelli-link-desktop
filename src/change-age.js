// How long ago a file changed, short enough for a row in the Changes list.
export function changeAge(mtimeMs, now = Date.now()) {
  const time = Number(mtimeMs);
  if (!time) return '';
  const seconds = Math.max(0, (now - time) / 1000);
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}d`;
  return new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// "Changed 4h ago", for a row's tooltip and the open file's header.
export function changedPhrase(mtimeMs, now = Date.now()) {
  const age = changeAge(mtimeMs, now);
  if (!age) return '';
  if (age === 'now') return 'Changed just now';
  return /\d$/.test(age) ? `Changed ${age}` : `Changed ${age} ago`;
}
