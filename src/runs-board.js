// Agent runs board (Figma v2 "Agent runs" 24:1538): the stat tiles, the
// All / Running / Done / Failed filter, and the time shown on each row.

const ACTIVE = new Set(['starting', 'working', 'responding', 'running', 'inprogress', 'in_progress']);
const WAITING = new Set(['blocked', 'waiting', 'needs_input', 'approval']);
const FAILED = new Set(['failed', 'error']);

export function orderRunsByActivity(runs) {
  const time = (run) => Date.parse(run.lastActivityAt || run.startedAt) || 0;
  return [...runs].sort((a, b) => time(b) - time(a));
}

export function runGroup(run) {
  const state = String(run?.state || '').toLowerCase();
  if (ACTIVE.has(state)) return 'running';
  if (WAITING.has(state) || run?.pendingApproval) return 'attention';
  if (FAILED.has(state)) return 'failed';
  return 'done';
}

const sameDay = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export function runStats(runs, now = new Date()) {
  const stats = { running: 0, attention: 0, doneToday: 0, failed: 0 };
  for (const run of runs || []) {
    const group = runGroup(run);
    if (group === 'running') stats.running += 1;
    else if (group === 'attention') stats.attention += 1;
    else if (group === 'failed') stats.failed += 1;
    else {
      const started = new Date(run.startedAt);
      if (Number.isFinite(started.getTime()) && sameDay(started, now)) stats.doneToday += 1;
    }
  }
  return stats;
}

// filter: 'all' | 'running' | 'done' | 'failed'. Runs waiting on the user
// count as running: they are not finished.
export function runMatchesFilter(run, filter) {
  const group = runGroup(run);
  if (filter === 'running') return group === 'running' || group === 'attention';
  if (filter === 'done') return group === 'done';
  if (filter === 'failed') return group === 'failed';
  return true;
}

// Active runs show how long they have run ("4m 12s"); finished ones how
// long ago they started ("2h ago").
export function runTimeLabel(run, now = Date.now()) {
  const started = new Date(run?.startedAt).getTime();
  if (!Number.isFinite(started)) return '';
  const seconds = Math.max(0, Math.round((now - started) / 1000));
  if (runGroup(run) === 'running') {
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  }
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export const STEP_STATE = {
  completed: 'done',
  success: 'done',
  failed: 'failed',
  declined: 'failed',
  inProgress: 'running',
  running: 'running',
};

// A run's commands as steps: what ran and how it ended.
export function runSteps(run) {
  return (run?.commands || []).map((item) => {
    const state =
      item.exitCode == null ? STEP_STATE[item.status] || 'running' : item.exitCode === 0 ? 'done' : 'failed';
    return { text: String(item.command || '').trim() || 'Command', state };
  });
}

// The list's sections: runs still going (or waiting on you), then finished
// runs started today, then older ones. Order within a section is kept.
export function runListGroups(runs, now = new Date()) {
  const groups = [
    ['Active', []],
    ['Today', []],
    ['Earlier', []],
  ];
  for (const run of runs || []) {
    const group = runGroup(run);
    if (group === 'running' || group === 'attention') {
      groups[0][1].push(run);
      continue;
    }
    const started = new Date(run.startedAt);
    groups[Number.isFinite(started.getTime()) && sameDay(started, now) ? 1 : 2][1].push(run);
  }
  return groups.filter(([, list]) => list.length).map(([label, list]) => ({ label, runs: list }));
}

// Which run the detail panel shows.
export function pickSelectedRun(runs, selectedId) {
  if (!runs?.length) return '';
  if (selectedId && runs.some((run) => run.id === selectedId)) return selectedId;
  const active = runs.find((run) => runGroup(run) === 'running' || runGroup(run) === 'attention');
  return (active || runs[0]).id;
}
