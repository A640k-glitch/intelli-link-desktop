// Agent connections cards (Figma 25:1886): what each coding agent's card says
// and which real actions it offers, from the companion's provider payload.

const AGENTS = {
  claude: {
    name: 'Claude Code',
    description: 'Anthropic’s agent for coding in your terminal and folders.',
    install: 'npm i -g @anthropic-ai/claude-code',
    docs: 'https://docs.claude.com/en/docs/claude-code',
  },
  codex: {
    name: 'Codex',
    description: 'OpenAI’s coding agent, run locally in your folders.',
    install: 'npm i -g @openai/codex',
    docs: 'https://developers.openai.com/codex',
  },
  opencode: {
    name: 'OpenCode',
    description: 'Open-source agent that works with any model provider.',
    install: 'npm i -g opencode-ai',
    docs: 'https://opencode.ai/docs',
  },
  antigravity: {
    name: 'Antigravity',
    description: 'Google’s agent with Gemini & Claude subscription models.',
    install: 'antigravity.google/docs/getting-started',
    docs: 'https://antigravity.google/docs/getting-started',
  },
};

const CLAUDE_METHODS = {
  'api-key': 'API key',
  'oauth-token': 'Setup token',
  'claude.ai': 'Claude account',
  google: 'Antigravity account',
};

const capitalize = (text) => (text ? text[0].toUpperCase() + text.slice(1) : '');

export function shortPath(path, home = '') {
  if (!path) return '';
  let value = String(path).replace(/\\/g, '/');
  const guess = value.match(/^([A-Za-z]:\/Users\/[^/]+|\/home\/[^/]+|\/Users\/[^/]+)\//)?.[1] || '';
  const base = String(home || guess)
    .replace(/\\/g, '/')
    .replace(/\/$/, '');
  if (base && value.toLowerCase().startsWith(base.toLowerCase() + '/')) value = '~' + value.slice(base.length);
  const parts = value.split('/');
  return parts.length > 4 ? [parts[0], parts[1], '…', parts.at(-1)].join('/') : value;
}

function statusOf(provider) {
  if (!provider.installed) return { label: 'Not installed', tone: 'off' };
  if (provider.id === 'codex' && provider.accountKnown === false) return { label: 'Status unknown', tone: 'warn' };
  if (provider.chatReady) return { label: 'Connected', tone: 'ok' };
  if (provider.connected) return { label: 'Loading models', tone: 'warn' };
  return { label: provider.id === 'opencode' ? 'Starting' : 'Not signed in', tone: 'warn' };
}

function signedInValue(provider, accountLabel) {
  if (provider.id === 'codex') {
    if (!provider.connected) return 'Not yet';
    const plan = capitalize(provider.plan || '');
    return plan ? `ChatGPT ${plan}` : capitalize(provider.accountType || '') || 'ChatGPT';
  }
  if (!provider.connected) return 'Not yet';
  return accountLabel || CLAUDE_METHODS[provider.authMethod] || 'Signed in';
}

function actionsOf(provider) {
  const configure = { label: 'Configure', action: provider.id === 'claude' ? 'claude-manage' : 'configure' };
  if (provider.id === 'codex') {
    if (provider.accountKnown === false) return [configure, { label: 'Check account', action: 'codex-refresh' }];
    if (!provider.connected) return [{ label: 'Sign in', action: 'codex-login', primary: true }, configure];
    return [configure, { label: 'Check account', action: 'codex-refresh' }];
  }
  if (provider.id === 'claude') {
    return provider.connected ? [configure] : [{ label: 'Connect', action: 'claude-manage', primary: true }];
  }
  if (provider.id === 'opencode' && !provider.connected) {
    return [{ label: 'Start service', action: 'opencode-start', primary: true }, configure];
  }
  if (provider.id === 'antigravity') {
    if (!provider.connected) return [{ label: 'Sign in', action: 'antigravity-login', primary: true }, configure];
    return [configure, { label: 'Check account', action: 'antigravity-refresh' }];
  }
  return [configure];
}

const ANSI_SGR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

// CLIs print versions with names and terminal colour codes around them.
export function cleanVersion(raw) {
  const text = String(raw || '')
    .replace(ANSI_SGR, '')
    .trim();
  const number = text.match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)?.[0];
  return number ? `v${number}` : text;
}

export function compactTokens(value) {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${Math.round(value / 1e3)}K`;
  return String(value);
}

export function formatCompactQuota(limit = {}) {
  const rawLabel = String(limit.label || '').trim();
  let shortLabel = rawLabel;
  if (/^5-hour\b/i.test(rawLabel)) shortLabel = '5h';
  else if (/^(\d+)-hour\b/i.test(rawLabel)) shortLabel = `${rawLabel.match(/^(\d+)-hour/i)[1]}h`;
  else if (/weekly\s+opus/i.test(rawLabel)) shortLabel = 'Opus';
  else if (/weekly\s+sonnet/i.test(rawLabel)) shortLabel = 'Sonnet';
  else if (/^weekly\b/i.test(rawLabel)) shortLabel = 'Weekly';
  else if (/^usage\s+window$/i.test(rawLabel)) shortLabel = 'Window';

  const usedPercent = Math.max(0, Math.min(100, Math.round(Number(limit.usedPercent ?? 0))));
  const leftPercent = Number.isFinite(Number(limit.leftPercent))
    ? Math.max(0, Math.min(100, Math.round(Number(limit.leftPercent))))
    : 100 - usedPercent;
  const valueText = limit.leftText || `${leftPercent}% left`;

  const rawReset = String(limit.resetText || '').trim();
  let resetText = '';
  if (rawReset) {
    const lower = rawReset.replace(/^Resets\s+/i, 'resets ');
    resetText = lower.replace(/\s*·\s*in\s+(.+)$/i, ' ($1)');
  }
  const tone = limit.tone || (usedPercent >= 100 ? 'err' : usedPercent >= 80 ? 'warn' : 'ok');
  return { shortLabel, valueText, resetText, usedPercent, tone };
}

export function agentCard(
  provider = {},
  { defaultModel = '', accountLabel = '', home = '', usage = null, limits = [] } = {},
) {
  const meta = AGENTS[provider.id] || { name: provider.name || provider.id, description: provider.detail || '' };
  const status = statusOf(provider);
  const exhausted = Array.isArray(limits) && limits.some((item) => Number(item?.usedPercent) >= 100);
  const card = {
    id: provider.id,
    name: meta.name,
    description: meta.description,
    version: provider.installed ? cleanVersion(provider.version) : 'Not found',
    status: exhausted && status.tone === 'ok' ? { label: 'Out of usage', tone: 'err' } : status,
    limits: Array.isArray(limits) ? limits : [],
  };
  if (!provider.installed) {
    card.rows = [];
    card.actions = [];
    if (meta.install) {
      card.rows.push(
        { label: 'Install', value: meta.install },
        { label: 'Docs', value: meta.docs.replace(/^https:\/\//, '') },
      );
      card.actions.push(
        { label: 'Copy install command', action: 'copy-install', primary: true, value: meta.install },
        { label: 'Learn more', action: 'docs', href: meta.docs },
      );
    }
    return card;
  }
  const rows = [
    provider.id === 'opencode'
      ? { label: 'Service', value: provider.connected ? 'Running' : 'Starting' }
      : { label: 'Signed in', value: signedInValue(provider, accountLabel) },
  ];
  const modelCount = provider.models?.length || 0;
  if (provider.connected && defaultModel) rows.push({ label: 'Default model', value: defaultModel });
  else if (provider.connected && modelCount)
    rows.push({ label: 'Models', value: `${modelCount} model${modelCount === 1 ? '' : 's'}` });
  const path = shortPath(provider.path, home);
  if (path) rows.push({ label: 'Path', value: path });
  if (usage?.tokens > 0) {
    const cost = Number.isFinite(usage.costUsd) ? ` · ≈ $${usage.costUsd.toFixed(2)}${usage.priced ? '' : '+'}` : '';
    rows.push({ label: 'Last 7 days', value: `${compactTokens(usage.tokens)} tokens${cost}` });
  }
  card.rows = rows;
  card.actions = actionsOf(provider);
  return card;
}
