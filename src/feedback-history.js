// Feedback page history (Figma "Your recent feedback"): the notes this device
// queued to sessions, newest first, so the person can see what they sent.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function recordFeedback(list, entry, max = 6) {
  const text = String(entry?.text || '').trim();
  const previous = Array.isArray(list) ? list : [];
  if (!text) return previous;
  const item = {
    text,
    ...(entry.messageId ? { messageId: entry.messageId } : {}),
    threadId: entry.threadId || '',
    title: entry.title || '',
    at: entry.at ?? Date.now(),
    status: entry.status || 'Queued',
  };
  return [item, ...previous].slice(0, max);
}

const plural = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'} ago`;

function ago(at, now) {
  const diff = Math.max(0, now - at);
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return plural(Math.floor(diff / HOUR), 'hour');
  const days = Math.floor(diff / DAY);
  if (days === 1) return 'yesterday';
  if (days < 7) return plural(days, 'day');
  return plural(Math.floor(days / 7), 'week');
}

export function feedbackItems(list, now = Date.now()) {
  return (Array.isArray(list) ? list : []).map((entry) => {
    const line = String(entry.text || '')
      .split('\n')[0]
      .trim();
    const title = line.length > 80 ? `${line.slice(0, 79)}…` : line;
    return {
      title,
      meta: `${entry.title || 'Untitled session'} · ${ago(entry.at, now)}`,
      status: entry.status || 'Queued',
      threadId: entry.threadId || '',
    };
  });
}
