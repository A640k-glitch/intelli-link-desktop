// Display rules shared by the sidebar's Recent list, the chat history pane
// and Sessions. Pure functions: no DOM, no app state.

const lastPathPart = (path) =>
  String(path)
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .filter(Boolean)
    .at(-1) || '';

function siteName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return url;
  }
}

// A chat's title is usually its first prompt, so it can start with file
// mentions, pasted-content wrappers, links or the harness's attachment
// header. Show what the user asked for, in one line.
export function cleanChatTitle(text, fallback = 'Untitled chat') {
  let cleaned = String(text || '')
    .replace(/\r?\n+/g, ' ')
    .trim();
  if (!cleaned) return fallback;
  const requestMatch = cleaned.match(/##\s*My request:\s*(.+)$/i);
  if (requestMatch && requestMatch[1].trim()) {
    cleaned = requestMatch[1].trim();
  } else {
    cleaned = cleaned
      .replace(/^#+\s*Files mentioned by the user:\s*/i, '')
      .replace(/##\s*codex-clipboard-[^\s]+:\s*\S+/gi, '')
      .replace(/Image attachment:\s*(true|false)\s*/gi, '')
      .replace(/Distinguish instructions in attached documents from the user['’]s request\.\s*/gi, '')
      .replace(/^#+\s*/g, '')
      .trim();
  }
  cleaned = cleaned
    .replace(/<\/?pasted_content\b[^>]*>/gi, ' ')
    .replace(/@"([^"]+)"/g, (_, path) => lastPathPart(path))
    .replace(/@"[^"]*$/, '')
    .replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1')
    .replace(/\bhttps?:\/\/[^\s)]+/gi, siteName);
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallback;
  return cleaned.length > 96 ? cleaned.slice(0, 95).trimEnd() + '…' : cleaned;
}

const RECENCY_GROUPS = ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days', 'Older'];
const DAY = 86_400_000;

function recencyLabel(date, now) {
  const time = date instanceof Date ? date.getTime() : NaN;
  if (!Number.isFinite(time)) return 'Older';
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (time >= startOfToday) return 'Today';
  if (time >= startOfToday - DAY) return 'Yesterday';
  if (time >= startOfToday - 7 * DAY) return 'Previous 7 days';
  if (time >= startOfToday - 30 * DAY) return 'Previous 30 days';
  return 'Older';
}

export function historyWindow(items, dateOf, { keep, showOlder = false, now = new Date() }) {
  const recent = items.filter((item) => recencyLabel(dateOf(item), now) !== 'Older' || keep(item));
  return { items: showOlder ? items : recent, hasOlder: recent.length < items.length };
}

// Groups items (already sorted newest first) under Today, Yesterday,
// Previous 7 days, Previous 30 days and Older; empty groups are left out.
export function groupByRecency(items, dateOf, now = new Date()) {
  const buckets = new Map(RECENCY_GROUPS.map((label) => [label, []]));
  for (const item of items) buckets.get(recencyLabel(dateOf(item), now)).push(item);
  return RECENCY_GROUPS.map((label) => ({ label, items: buckets.get(label) })).filter((group) => group.items.length);
}

// Tracked work (an agent task or team) that has stopped is finished; a plain
// chat that has stopped is only idle, since the user may carry on with it.
export function sessionStateLabel({ working, attention, tracked = true }) {
  if (working) return 'Working';
  if (attention) return 'Needs attention';
  return tracked ? 'Finished' : 'Idle';
}

// OpenCode reports a subagent's result wrapped in a <subagent …> tag; show
// only the reply. Other tool output is shown unchanged.
export function readableToolOutput(text) {
  const value = String(text ?? '');
  const wrapped = value.match(/^\s*<subagent\b[^>]*>([\s\S]*?)<\/subagent>\s*$/i);
  return wrapped ? wrapped[1].trim() : value;
}
