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
};

const CLAUDE_METHODS = {
  'api-key': 'API key',
  'oauth-token': 'Setup token',
  'claude.ai': 'Claude account',
};

const capitalize = text => text ? text[0].toUpperCase() + text.slice(1) : '';

export function shortPath(path, home = '') {
  if (!path) return '';
  let value = String(path).replace(/\\/g, '/');
  const guess = value.match(/^([A-Za-z]:\/Users\/[^/]+|\/home\/[^/]+|\/Users\/[^/]+)\//)?.[1] || '';
  const base = String(home || guess).replace(/\\/g, '/').replace(/\/$/, '');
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
  return [configure];
}

// CLIs print versions with names and terminal colour codes around them.
export function cleanVersion(raw) {
  // eslint-disable-next-line no-control-regex
  const text = String(raw || '').replace(/\u001b\[[0-9;]*m/g, '').trim();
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

export function agentCard(provider = {}, { defaultModel = '', accountLabel = '', home = '', usage = null } = {}) {
  const meta = AGENTS[provider.id] || { name: provider.name || provider.id, description: provider.detail || '' };
  const card = {
    id: provider.id,
    name: meta.name,
    description: meta.description,
    version: provider.installed ? cleanVersion(provider.version) : 'Not found',
    status: statusOf(provider),
  };
  if (!provider.installed) {
    card.rows = [];
    card.actions = [];
    if (meta.install) {
      card.rows.push({ label: 'Install', value: meta.install }, { label: 'Docs', value: meta.docs.replace(/^https:\/\//, '') });
      card.actions.push(
        { label: 'Copy install command', action: 'copy-install', primary: true, value: meta.install },
        { label: 'Learn more', action: 'docs', href: meta.docs },
      );
    }
    return card;
  }
  const rows = [provider.id === 'opencode'
    ? { label: 'Service', value: provider.connected ? 'Running' : 'Starting' }
    : { label: 'Signed in', value: signedInValue(provider, accountLabel) }];
  const modelCount = provider.models?.length || 0;
  if (provider.connected && defaultModel) rows.push({ label: 'Default model', value: defaultModel });
  else if (provider.connected && modelCount) rows.push({ label: 'Models', value: `${modelCount} model${modelCount === 1 ? '' : 's'}` });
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
