// How long a Terminal command has run, as the short "8s" / "2m 16s" / "1h 59m 21s" shown on its row.
export function formatElapsed(ms) {
  if (!Number.isFinite(ms)) return '';
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

// A running command counts up to `now`; a finished one shows its final time; one with no start time shows none.
export function commandElapsed(entry, now = Date.now()) {
  if (!Number.isFinite(entry?.startedAt)) return '';
  if (entry.status === 'running') return formatElapsed(now - entry.startedAt);
  return Number.isFinite(entry.endedAt) ? formatElapsed(entry.endedAt - entry.startedAt) : '';
}
