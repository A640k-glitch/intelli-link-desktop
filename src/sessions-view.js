// Pure view-model helpers for the Sessions page (#view-sessions):
// separates real interactive sessions from internal subagent/QA/probe runs,
// keeps untitled sessions clean without duplicating folder/model metadata,
// humanizes model names, and groups sessions by recency or project folder.

const GENERIC_TITLE =
  /^(?:intelli-link\s+session|untitled(?:\s+(?:session|chat))?|new\s+chat|codex|claude|claude\s+code|opencode(?:\s+session)?|antigravity(?:\s+(?:session|chat))?)$/i;

const INTERNAL_TITLE_PATTERNS = [
  /^agent\s+name:\s*/i,
  /^you\s+are\s+a\s+subagent\s+spawned\s+by\b/i,
  /^you\s+are\s+the\s+(?:lead|worker|verifier)\b/i,
  /^\[swarm\]/i,
  /^qa-[a-z0-9_-]+/i,
  /^smoke[-_ ]?test\b/i,
  /^subagent\s+reports,\s+round\s+\d+/i,
  /\bdisposable\s+qa\s+project\b/i,
  /^read\s+route\.txt\b/i,
  /^reply\s+with\s+only\s+ok\b/i,
  /\bapproval[-_ ]?test[-_ ]?ok\b/i,
  /^qa[-_ ]?project\b/i,
  /^probe\b/i,
  /^hello\s+from\s+qa\b/i,
  /^test[-_ ]?(?:run|probe|harness)\b/i,
];

const INTERNAL_CWD_PATTERNS = [
  /^qa[-_ ]?project$/i,
  /^probe(?:[-_ ]?\d+)?$/i,
  /^qa[-_ ]?(?:harness|smoke|tmp|temp)$/i,
  /^test[-_ ]?(?:probe|harness)$/i,
];

const EFFORT_SUFFIXES = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
};

const SPECIAL_WORDS = {
  gpt: 'GPT',
  o1: 'o1',
  o3: 'o3',
  o4: 'o4',
  claude: 'Claude',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  gemini: 'Gemini',
  neon: 'Neon',
  flash: 'Flash',
  pro: 'Pro',
  mini: 'mini',
  codex: 'Codex',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  kimi: 'Kimi',
  llama: 'Llama',
  mistral: 'Mistral',
  free: 'Free',
  astra: 'Astra',
  muse: 'Muse',
  ember: 'Ember',
};

export function sessionFolderName(cwd) {
  const clean = String(cwd || '')
    .trim()
    .replace(/[\\/]+$/, '');
  if (!clean) return '';
  const leaf = clean.split(/[\\/]/).filter(Boolean).at(-1) || '';
  return leaf.replace(/-agent-[0-9a-f]{8}$/i, '') || leaf;
}

function titleCaseToken(token) {
  const lower = token.toLowerCase();
  if (Object.hasOwn(SPECIAL_WORDS, lower)) return SPECIAL_WORDS[lower];
  if (/^\d/.test(token)) return token;
  return token.charAt(0).toUpperCase() + token.slice(1);
}

export function formatModelBadge(model, { displayName = '' } = {}) {
  const explicit = String(displayName || '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .trim();
  if (explicit) return explicit.length > 36 ? `${explicit.slice(0, 35)}…` : explicit;

  const raw = String(model || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (lower === 'opencode' || lower === 'antigravity' || lower === 'codex' || lower === 'claude') return '';
  if (lower.startsWith('opencode-agent/')) {
    const agent = raw.slice('opencode-agent/'.length).trim();
    return agent ? `Agent: ${titleCaseToken(agent)}`.slice(0, 36) : '';
  }
  const clean = raw
    .replace(/^(?:antigravity|opencode)\//i, '')
    .replace(/^(?:openai|anthropic|google)\//i, '')
    .trim();
  if (!clean) return '';

  // GPT-style ids keep hyphens around the version & codename: gpt-6.3-astra -> GPT-6.3-Astra, gpt-5.3 -> GPT-5.3
  const gptMatch = clean.match(/^gpt-(\d+(?:\.\d+)?)(?:-(.+))?$/i);
  if (gptMatch) {
    const ver = gptMatch[1];
    const rest = gptMatch[2]
      ? gptMatch[2]
          .split('-')
          .filter(Boolean)
          .map(titleCaseToken)
          .join('-')
      : '';
    const formatted = rest ? `GPT-${ver}-${rest}` : `GPT-${ver}`;
    return formatted.length > 36 ? `${formatted.slice(0, 35)}…` : formatted;
  }

  const tokens = clean.split('-').filter(Boolean);
  let effort = '';
  if (tokens.length > 1 && Object.hasOwn(EFFORT_SUFFIXES, tokens.at(-1).toLowerCase())) {
    effort = EFFORT_SUFFIXES[tokens.pop().toLowerCase()];
  }

  // Join adjacent integer version pairs like claude-opus-5-5 -> Claude Opus 5.5
  const merged = [];
  for (let i = 0; i < tokens.length; i++) {
    const cur = tokens[i];
    const next = tokens[i + 1];
    if (/^\d+$/.test(cur) && next && /^\d+$/.test(next) && i === tokens.length - 2) {
      merged.push(`${cur}.${next}`);
      i += 1;
    } else {
      merged.push(titleCaseToken(cur));
    }
  }
  const label = effort ? `${merged.join(' ')} (${effort})` : merged.join(' ');
  return label.length > 36 ? `${label.slice(0, 35)}…` : label;
}

export function isInternalRunSession(thread) {
  if (!thread) return false;
  if (thread.parentThreadId) return true;
  if (thread.workType === 'agent') return true;
  if (thread.agentNickname || thread.agentRole) return true;
  const folder = sessionFolderName(thread.cwd);
  if (folder && INTERNAL_CWD_PATTERNS.some((pattern) => pattern.test(folder))) return true;
  const title = String(thread.title || thread.name || '').trim();
  if (title && INTERNAL_TITLE_PATTERNS.some((pattern) => pattern.test(title))) return true;
  const preview = String(thread.raw?.preview || thread.preview || thread.prompt || '').trim();
  if (preview && INTERNAL_TITLE_PATTERNS.some((pattern) => pattern.test(preview))) return true;
  return false;
}

function cleanSnippet(value, max = 96) {
  const oneLine = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!oneLine) return '';
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

export function hasRealSessionTitle(thread, { cleanTitle = null, teamTitle = null } = {}) {
  if (!thread) return false;
  if (teamTitle && teamTitle(thread)) return true;
  const rawTitle = cleanSnippet(cleanTitle ? cleanTitle(thread.title) : thread.title || thread.name || '');
  if (rawTitle && !GENERIC_TITLE.test(rawTitle)) return true;
  const preview = cleanSnippet(thread.raw?.preview || thread.preview || thread.prompt || '');
  if (preview && !GENERIC_TITLE.test(preview)) return true;
  return false;
}

export function sessionDisplayTitle(thread, { cleanTitle = null, teamTitle = null } = {}) {
  if (!thread) return 'Untitled session';
  const fromTeam = teamTitle ? teamTitle(thread) : null;
  if (fromTeam) return fromTeam;
  const rawTitle = cleanSnippet(cleanTitle ? cleanTitle(thread.title) : thread.title || thread.name || '');
  if (rawTitle && !GENERIC_TITLE.test(rawTitle)) return rawTitle;
  const preview = cleanSnippet(thread.raw?.preview || thread.preview || thread.prompt || '');
  if (preview && !GENERIC_TITLE.test(preview)) return preview;
  return 'Untitled session';
}

export function filterAndPartitionSessions(
  threads,
  { provider = 'all', query = '', showInternalRuns = false, providerOf = (t) => String(t?.provider || 'codex') } = {},
) {
  const q = String(query || '').trim().toLowerCase();
  const list = Array.isArray(threads) ? threads : [];
  const matchesBase = (thread) => {
    const prov = providerOf(thread);
    if (provider && provider !== 'all' && prov !== provider) return false;
    if (!q) return true;
    const title = sessionDisplayTitle(thread);
    const rawModel = thread.model || thread.raw?.model || thread.raw?.modelId || '';
    const model = formatModelBadge(rawModel);
    const haystack = `${title} ${thread.title || ''} ${thread.cwd || ''} ${thread.id || ''} ${prov} ${rawModel} ${model} ${thread.agentNickname || ''}`.toLowerCase();
    return haystack.includes(q);
  };
  const matched = list.filter(matchesBase);
  const interactive = [];
  const internal = [];
  for (const thread of matched) {
    if (isInternalRunSession(thread)) internal.push(thread);
    else interactive.push(thread);
  }
  return {
    interactive,
    internal,
    internalCount: internal.length,
    shown: showInternalRuns ? matched : interactive,
  };
}

export function groupSessionsByProject(threads, { when = (t) => new Date(t.lastActivity || t.updated || t.created || 0) } = {}) {
  const timeOf = (thread) => {
    const d = when(thread);
    return d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : 0;
  };
  const buckets = new Map();
  for (const thread of Array.isArray(threads) ? threads : []) {
    const label = sessionFolderName(thread.cwd) || 'Other';
    let entry = buckets.get(label);
    if (!entry) {
      entry = { label, latest: 0, items: [] };
      buckets.set(label, entry);
    }
    const ts = timeOf(thread);
    if (ts > entry.latest) entry.latest = ts;
    entry.items.push(thread);
  }
  return [...buckets.values()]
    .sort((a, b) => {
      if (a.label === 'Other' && b.label !== 'Other') return 1;
      if (b.label === 'Other' && a.label !== 'Other') return -1;
      return b.latest - a.latest || a.label.localeCompare(b.label);
    })
    .map((group) => ({
      label: group.label,
      items: group.items.sort((a, b) => timeOf(b) - timeOf(a)),
    }));
}
