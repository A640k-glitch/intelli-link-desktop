// Agent runs board (Figma v2 "Agent runs" 24:1538): the stat tiles, the
// All / Running / Done / Failed filter, and the time shown on each row.

const ACTIVE = new Set(['queued', 'starting', 'working', 'responding', 'running', 'inprogress', 'in_progress']);
const WAITING = new Set(['blocked', 'waiting', 'needs_input', 'approval']);
const FAILED = new Set(['failed', 'error']);

export function orderRunsByActivity(runs) {
  const time = (run) => Date.parse(run.lastActivityAt || run.startedAt) || 0;
  return [...runs].sort((a, b) => time(b) - time(a));
}

export function runGroup(run) {
  const state = String(run?.state || '').toLowerCase();
  if (WAITING.has(state) || run?.pendingApproval) return 'attention';
  if (ACTIVE.has(state)) return 'running';
  if (['interrupted', 'stopped', 'canceled', 'cancelled'].includes(state)) return 'stopped';
  if (FAILED.has(state)) return 'failed';
  return ['completed', 'done', 'succeeded', 'success'].includes(state) ? 'done' : 'unknown';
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
    else if (group === 'done') {
      const started = new Date(run.completedAt || run.lastActivityAt || run.startedAt);
      if (Number.isFinite(started.getTime()) && sameDay(started, now)) stats.doneToday += 1;
    }
  }
  return stats;
}

export function runMatchesFilter(run, filter) {
  return !filter || filter === 'all' || runGroup(run) === filter;
}

function formatDurationSeconds(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const minutes = Math.floor(s / 60);
  if (minutes < 60) return `${minutes}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function runStateLabel(run) {
  const raw = String(run?.state || '').toLowerCase();
  const group = runGroup(run);
  if (group === 'running') {
    if (raw === 'queued') return 'Queued';
    if (raw === 'starting') return 'Starting';
    return 'Running';
  }
  return { attention: 'Needs input', failed: 'Failed', done: 'Done', stopped: 'Stopped', unknown: 'Unknown' }[group];
}

export function runDurationLabel(run, now = Date.now()) {
  const started = new Date(run?.startedAt).getTime();
  if (!Number.isFinite(started)) return '';
  if (runGroup(run) === 'running') return formatDurationSeconds((now - started) / 1000);
  const endedRaw = run?.completedAt || run?.finishedAt || run?.lastActivityAt;
  const ended = endedRaw ? new Date(endedRaw).getTime() : NaN;
  if (!Number.isFinite(ended) || ended <= started) return '';
  return formatDurationSeconds((ended - started) / 1000);
}

export function runActiveSnippet(run, max = 110) {
  const group = runGroup(run);
  const trim = (value) => {
    const line = String(value || '')
      .split(/\r?\n/)
      .map((part) => part.replace(/^#+\s*/, '').trim())
      .find(Boolean);
    if (!line) return '';
    return line.length > max ? `${line.slice(0, max - 1)}…` : line;
  };
  if (group === 'attention') return run?.pendingApproval ? 'Approval requested' : 'Waiting for your input';
  if (group === 'running') {
    const cmds = Array.isArray(run?.commands) ? run.commands : [];
    const active = [...cmds].reverse().find((item) => item && item.exitCode == null);
    return trim(active?.command || cmds.at(-1)?.command || '');
  }
  if (group === 'failed') return trim(run?.error || '');
  if (group === 'done') return trim(run?.answer || '');
  return '';
}

// Active runs show how long they have run ("4m 12s"); finished ones how
// long ago they started ("2h ago").
export function runTimeLabel(run, now = Date.now()) {
  const started = new Date(run?.startedAt).getTime();
  if (!Number.isFinite(started)) return '';
  const seconds = Math.max(0, Math.round((now - started) / 1000));
  if (runGroup(run) === 'running') return formatDurationSeconds(seconds);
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

// Store IDs and status only. The initial inventory is history, not a burst of notifications.
export function runNotices(previous, runs, viewing = false) {
  const entries = Object.create(null);
  const events = [];
  let unread = 0,
    attention = 0,
    running = 0;
  for (const run of runs) {
    if (!run.id) continue;
    const group = runGroup(run);
    const old = previous?.[run.id];
    const terminal = ['done', 'failed', 'stopped'].includes(group);
    const changed = old?.group !== group && (old || previous || group === 'attention');
    const pending = Boolean(!viewing && terminal && (changed || old?.pending));
    if (!viewing && changed && (terminal || group === 'attention')) events.push(group);
    if (pending) unread++;
    if (group === 'attention') attention++;
    if (group === 'running') running++;
    entries[run.id] = { group, pending };
  }
  return { entries, events, unread, attention, running };
}

// What an empty board says for each filter tab, so cycling the tabs never
// shows the same sentence twice.
const EMPTY_COPY = {
  all: {
    title: 'No runs yet',
    body: 'Use New run to give one agent a task in a folder you choose, or to start a team. To carry on a chat with another model, use Fork in that chat\u2019s menu.',
  },
  running: {
    title: 'Nothing running',
    body: 'Runs that are working right now appear here with live progress and a Stop button.',
  },
  attention: {
    title: 'Nothing needs your input',
    body: 'Runs waiting for an approval or an answer appear here, with the question and what it would change.',
  },
  stopped: {
    title: 'No stopped runs',
    body: 'Runs you stopped, or that ended when the app closed, appear here. Their folder and branch stay on disk.',
  },
  done: {
    title: 'No finished runs',
    body: 'Runs that completed successfully appear here with their result and the folder they changed.',
  },
  failed: {
    title: 'No failed runs',
    body: 'Runs that errored or could not start appear here with the reason, so you can fix it and try again.',
  },
};

export function runsEmptyCopy(filter) {
  return EMPTY_COPY[filter] || EMPTY_COPY.all;
}
