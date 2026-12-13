// Unified Turn Activity normalizer & grouper for Claude Code, Codex, and OpenCode.
// Collapses consecutive tool/command/instruction rows (both live and historical)
// into a single minimal, persistent progress & action block.

const ACTIVE_STATUS = /^(?:started|running|in[_ -]?progress|pending|working|background process started)$/i;
const FAILED_STATUS = /^(?:failed|error|errored|canceled|cancelled|aborted)$/i;

const EXT_LABELS = new Map([
  ['js', 'JS'],
  ['mjs', 'JS'],
  ['cjs', 'JS'],
  ['jsx', 'JSX'],
  ['ts', 'TS'],
  ['tsx', 'TSX'],
  ['css', 'CSS'],
  ['html', 'HTML'],
  ['json', 'JSON'],
  ['md', 'MD'],
  ['rs', 'RS'],
  ['py', 'PY'],
  ['sh', 'SH'],
  ['ps1', 'PS1'],
  ['yml', 'YML'],
  ['yaml', 'YML'],
  ['toml', 'TOML'],
  ['sql', 'SQL'],
]);

function shortName(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^["'`]|["'`]$/g, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || cleaned;
}

function extOf(name) {
  const match = /\.([a-z0-9]{1,5})(?:#.*)?$/i.exec(name || '');
  return match ? match[1].toLowerCase() : '';
}

function parseCounts(text) {
  const match = /\(\s*\+(\d+)\s*\/\s*[-−](\d+)\s*\)/.exec(text) || /(?:^|\s)\+(\d+)\s+[-−](\d+)(?:\s|$)/.exec(text);
  if (!match) return { added: null, removed: null };
  return { added: Number(match[1]), removed: Number(match[2]) };
}

function stripCounts(text) {
  return text
    .replace(/\s*\(\s*\+\d+\s*\/\s*[-−]\d+\s*\)/g, '')
    .replace(/\s+\+\d+\s+[-−]\d+(?=\s|$)/g, '')
    .trim();
}

function normalizeStepStatus(raw) {
  const value = String(raw || '').toLowerCase();
  if (/^(?:done|completed|complete|finished|passed|success)$/.test(value)) return 'done';
  if (/^(?:in[_ -]?progress|running|working|active|started)$/.test(value)) return 'in_progress';
  if (/^(?:failed|error)$/.test(value)) return 'failed';
  return 'pending';
}

// Extracts structured plan/checklist steps from Claude TodoWrite, Codex
// update_plan, OpenCode todowrite, or JSON step payloads. Returns null when
// the message is not a plan/todo update.
export function extractSteps(message) {
  const head = `${message?.command || ''} ${message?.text || ''}`.trim();
  const candidates = [message?.output, message?.text].filter(
    (value) => typeof value === 'string' && value.includes('{'),
  );
  if (!candidates.length && !/\b(?:todowrite|todo_write|update_plan|update_steps)\b/i.test(head)) return null;
  for (const raw of candidates) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
      continue;
    }
    const list = Array.isArray(parsed?.todos)
      ? parsed.todos
      : Array.isArray(parsed?.plan)
        ? parsed.plan
        : Array.isArray(parsed?.steps)
          ? parsed.steps
          : null;
    if (!list?.length) continue;
    const steps = list
      .map((entry) => {
        const title = String(entry?.title || entry?.content || entry?.step || entry?.text || '').trim();
        if (!title) return null;
        return { title, status: normalizeStepStatus(entry?.status || (entry?.done ? 'done' : 'pending')) };
      })
      .filter(Boolean);
    if (steps.length) return steps;
  }
  return null;
}

export function isToolMessage(message) {
  if (!message) return false;
  const instruction = message.outputType === 'instruction' || message.role === 'instruction';
  return instruction || message.outputType === 'tool' || /tool|command|activity/.test(message.role || '');
}

export function classifyAction(message) {
  const instruction = message?.outputType === 'instruction' || message?.role === 'instruction';
  const status = String(message?.status || '').trim();
  const exitCode = Number.isInteger(message?.exitCode) ? message.exitCode : null;
  const active = ACTIVE_STATUS.test(status);
  const failed = FAILED_STATUS.test(status) || (exitCode !== null && exitCode !== 0);

  if (instruction) {
    return {
      kind: 'instruction',
      verb: 'Loaded',
      target: 'Project instructions',
      detail: 'Project instructions',
      ext: 'md',
      badge: 'MD',
      added: null,
      removed: null,
      active: false,
      failed: false,
      exitCode: null,
      status: 'Loaded',
    };
  }

  const commandLine = String(message?.command || '')
    .split(/\r?\n/, 1)[0]
    .trim();
  const rawText = String(message?.text || '')
    .split(/\r?\n/, 1)[0]
    .trim();
  const source = commandLine || rawText || 'Tool action';
  const { added, removed } = parseCounts(`${rawText} ${commandLine}`);
  const clean = stripCounts(source).replace(/^(?:tool call|calling tool|running command|tool output)\s*:\s*/i, '');

  if (commandLine) {
    return {
      kind: 'command',
      verb: 'Ran',
      target: clean,
      detail: commandLine,
      ext: '',
      badge: '',
      added,
      removed,
      active,
      failed,
      exitCode,
      status,
    };
  }

  const readMatch = /^(?:read(?:_file)?|view_file|analyzed?|inspect(?:ed)?|open(?:ed)?)\s+(.+)$/i.exec(clean);
  if (readMatch) {
    const file = shortName(readMatch[1]);
    const ext = extOf(file);
    return {
      kind: 'read',
      verb: 'Analyzed',
      target: file || readMatch[1],
      detail: readMatch[1],
      ext,
      badge: EXT_LABELS.get(ext) || '',
      added: null,
      removed: null,
      active,
      failed,
      exitCode,
      status,
    };
  }

  const createMatch = /^(?:create(?:d)?|write(?:_file)?|add(?:ed)?)\s+(.+)$/i.exec(clean);
  if (createMatch) {
    const file = shortName(createMatch[1]);
    const ext = extOf(file);
    return {
      kind: 'edit',
      verb: 'Created',
      target: file || createMatch[1],
      detail: createMatch[1],
      ext,
      badge: EXT_LABELS.get(ext) || '',
      added,
      removed,
      active,
      failed,
      exitCode,
      status,
    };
  }

  const editMatch =
    /^(?:edit(?:ed|_file)?|update(?:d)?|patch(?:ed)?|apply_patch|fileChange|modify|modified)\s+(.+)$/i.exec(clean);
  if (editMatch) {
    const file = shortName(editMatch[1]);
    const ext = extOf(file);
    return {
      kind: 'edit',
      verb: 'Edited',
      target: file || editMatch[1],
      detail: editMatch[1],
      ext,
      badge: EXT_LABELS.get(ext) || '',
      added,
      removed,
      active,
      failed,
      exitCode,
      status,
    };
  }

  const searchMatch = /^(?:grep|glob|search(?:ed|_web)?|find|list_dir|ls)\s+(.+)$/i.exec(clean);
  if (searchMatch) {
    return {
      kind: 'search',
      verb: 'Searched',
      target: searchMatch[1].trim(),
      detail: clean,
      ext: '',
      badge: '',
      added: null,
      removed: null,
      active,
      failed,
      exitCode,
      status,
    };
  }

  const cmdTextMatch = /^(?:bash|shell|exec(?:_command)?|run(?:_command)?|commandExecution)\s*:?\s*(.+)$/i.exec(clean);
  if (cmdTextMatch) {
    return {
      kind: 'command',
      verb: 'Ran',
      target: cmdTextMatch[1].trim(),
      detail: clean,
      ext: '',
      badge: '',
      added: null,
      removed: null,
      active,
      failed,
      exitCode,
      status,
    };
  }

  return {
    kind: 'tool',
    verb: '',
    target: clean,
    detail: clean,
    ext: '',
    badge: '',
    added,
    removed,
    active,
    failed,
    exitCode,
    status,
  };
}

function timeMs(value) {
  if (!value) return 0;
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatElapsed(ms) {
  if (!Number.isFinite(ms) || ms < 1000) return '';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec ? `${min}m ${sec}s` : `${min}m`;
}

export function activitySummary(group) {
  const entries = group?.entries || [];
  if (!entries.length) return 'Activity';
  if (group.active) {
    const current = [...entries].reverse().find((entry) => entry.action.active) || entries.at(-1);
    if (
      current.action.kind === 'command' &&
      /^(?:\{|await\b|let\b|const\b|\/\/|text\(|for\b|store\()/i.test(current.action.target || '')
    ) {
      return entries.length === 1 ? 'Running a command' : 'Running commands · ' + entries.length + ' steps';
    }
    const label = [current.action.verb, current.action.target].filter(Boolean).join(' ');
    return label.length > 68 ? `${label.slice(0, 65)}…` : label;
  }
  const counts = { read: 0, edit: 0, command: 0, search: 0, other: 0 };
  for (const { action } of entries) {
    if (action.kind === 'read') counts.read++;
    else if (action.kind === 'edit') counts.edit++;
    else if (action.kind === 'command') counts.command++;
    else if (action.kind === 'search') counts.search++;
    else counts.other++;
  }
  const parts = [];
  if (counts.read) parts.push(`Analyzed ${counts.read}`);
  if (counts.edit) parts.push(`edited ${counts.edit}`);
  if (counts.command) parts.push(`ran ${counts.command}`);
  if (counts.search) parts.push(`searched ${counts.search}`);
  if (!parts.length) return `${entries.length} ${entries.length === 1 ? 'action' : 'actions'}`;
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Groups consecutive tool/instruction messages into Turn Activity blocks while
// preserving user and assistant messages in exact order. Works identically for
// live turns and old recorded chats across Codex, Claude Code, and OpenCode.
export function groupTranscriptItems(messages, { threadId = '', working = false } = {}) {
  const out = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    out.push(current);
    current = null;
  };
  messages.forEach((message, index) => {
    if (!isToolMessage(message)) {
      flush();
      out.push({
        type: 'message',
        key: JSON.stringify([threadId, message.role, message.id || index]),
        message,
        index,
      });
      return;
    }
    const action = classifyAction(message);
    const steps = extractSteps(message);
    const at = timeMs(message.at);
    const completedAt = timeMs(message.completedAt);
    if (!current) {
      current = {
        type: 'activity',
        key: JSON.stringify([threadId, 'activity', message.id || index]),
        entries: [],
        steps: null,
        active: false,
        startedAt: at,
        endedAt: completedAt || at,
      };
    }
    if (steps) current.steps = steps;
    else current.entries.push({ message, index, action });
    if (working && action.active) current.active = true;
    if (at && (!current.startedAt || at < current.startedAt)) current.startedAt = at;
    const end = completedAt || at;
    if (end && end > current.endedAt) current.endedAt = end;
  });
  flush();
  // If a group only had plan/step updates with no other actions, still keep it!
  // If the chat is actively working and the last item in the transcript is an
  // activity group, keep the summary live without changing its disclosure state.
  const last = out.at(-1);
  if (working && last?.type === 'activity') last.active = true;
  return out;
}
