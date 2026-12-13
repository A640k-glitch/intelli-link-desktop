// Store activity watermarks only. A partial provider inventory must never clear other chats.
export function updateInbox(previous, threads, viewing = '') {
  const state = Object.assign(Object.create(null), previous);
  const unread = [];
  for (const { id, time, active } of threads) {
    if (!id) continue;
    const old = state[id];
    const latest = Math.max(old?.time || 0, time || 0);
    const seen = !old || viewing === id ? latest : old.seen;
    const pending = viewing !== id && Boolean(old?.pending || (old?.active && !active) || latest > seen);
    state[id] = { time: latest, seen, active: Boolean(active), pending };
    if (pending && !active) unread.push(id);
  }
  const keys = Object.keys(state);
  if (keys.length > 2000)
    for (const key of keys.sort((a, b) => state[b].time - state[a].time).slice(2000)) delete state[key];
  return { state, unread };
}
