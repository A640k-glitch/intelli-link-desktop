// Home (Figma v2 "Home"): the greeting and the "Pick up where you left off"
// cards. Pure, so app.js supplies how a chat is judged and labelled.

const STATE_LABELS = { working: 'Working', attention: 'Needs input', finished: 'Finished' };

export function homeRecentCards(threads, { isActive = () => false, needsAttention = () => false, isSubagent = () => false, title = thread => thread.title || 'Untitled chat', age = () => '', limit = 3 } = {}) {
  const time = thread => Number(new Date(thread.lastActivity || thread.created || 0)) || 0;
  return (threads || [])
    .filter(thread => !isSubagent(thread))
    .sort((a, b) => time(b) - time(a))
    .slice(0, limit)
    .map(thread => {
      const state = isActive(thread) ? 'working' : needsAttention(thread) ? 'attention' : 'finished';
      const parts = String(thread.cwd || '').split(/[\\/]+/).filter(Boolean);
      return { id: thread.id, title: title(thread), folder: parts.at(-1) || 'No folder', cwd: thread.cwd || '', age: age(thread), state, label: STATE_LABELS[state] };
    });
}

export function greeting(now = new Date()) {
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  return 'Good evening';
}
