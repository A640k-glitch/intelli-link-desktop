import assert from 'node:assert/strict';
import test from 'node:test';
import { agentCard, formatCompactQuota, shortPath } from './agent-cards.js';

test('a ready Codex card shows plan, default model and path with configure actions', () => {
  const card = agentCard(
    {
      id: 'codex',
      installed: true,
      version: '0.98.0',
      path: 'C:\\Users\\Ann\\AppData\\Roaming\\npm\\codex.cmd',
      accountKnown: true,
      connected: true,
      chatReady: true,
      plan: 'pro',
      accountType: 'chatgpt',
      models: [{ id: 'gpt-5', displayName: 'GPT-5' }],
    },
    { defaultModel: 'GPT-5 Codex', home: 'C:\\Users\\Ann' },
  );
  assert.equal(card.name, 'Codex');
  assert.equal(card.version, 'v0.98.0');
  assert.deepEqual(card.status, { label: 'Connected', tone: 'ok' });
  assert.deepEqual(card.rows, [
    { label: 'Signed in', value: 'ChatGPT Pro' },
    { label: 'Default model', value: 'GPT-5 Codex' },
    { label: 'Path', value: '~/AppData/…/codex.cmd' },
  ]);
  assert.deepEqual(
    card.actions.map((a) => [a.label, a.action, Boolean(a.primary)]),
    [
      ['Configure', 'configure', false],
      ['Check account', 'codex-refresh', false],
    ],
  );
});

test('a signed-out Codex card asks to sign in first', () => {
  const card = agentCard({
    id: 'codex',
    installed: true,
    version: 'v1.0.0',
    accountKnown: true,
    connected: false,
    models: [],
  });
  assert.equal(card.version, 'v1.0.0');
  assert.deepEqual(card.status, { label: 'Not signed in', tone: 'warn' });
  assert.deepEqual(card.rows[0], { label: 'Signed in', value: 'Not yet' });
  assert.equal(
    card.rows.some((row) => row.label === 'Default model'),
    false,
  );
  assert.deepEqual(card.actions[0], { label: 'Sign in', action: 'codex-login', primary: true });
});

test('Codex with an unknown account says so', () => {
  const card = agentCard({ id: 'codex', installed: true, accountKnown: false, connected: false });
  assert.deepEqual(card.status, { label: 'Status unknown', tone: 'warn' });
  assert.equal(card.actions.at(-1).action, 'codex-refresh');
});

test('Claude card names the sign-in method and opens its account dialog', () => {
  const card = agentCard(
    {
      id: 'claude',
      installed: true,
      connected: true,
      chatReady: true,
      authMethod: 'api-key',
      models: [{ displayName: 'Sonnet 5.5' }],
    },
    { accountLabel: '', defaultModel: 'Opus 5.5' },
  );
  assert.equal(card.name, 'Claude Code');
  assert.deepEqual(card.rows[0], { label: 'Signed in', value: 'API key' });
  assert.deepEqual(card.rows[1], { label: 'Default model', value: 'Opus 5.5' });
  assert.deepEqual(card.actions[0], { label: 'Configure', action: 'claude-manage' });
  const named = agentCard(
    { id: 'claude', installed: true, connected: true, chatReady: true, authMethod: 'claude.ai' },
    { accountLabel: 'Claude Max' },
  );
  assert.equal(named.rows[0].value, 'Claude Max');
  const signedOut = agentCard({ id: 'claude', installed: true, connected: false, authMethod: 'none' });
  assert.deepEqual(signedOut.actions[0], { label: 'Connect', action: 'claude-manage', primary: true });
});

test('a missing agent shows how to install it, never a fake install', () => {
  const card = agentCard({ id: 'opencode', installed: false });
  assert.equal(card.version, 'Not found');
  assert.deepEqual(card.status, { label: 'Not installed', tone: 'off' });
  assert.deepEqual(card.rows, [
    { label: 'Install', value: 'npm i -g opencode-ai' },
    { label: 'Docs', value: 'opencode.ai/docs' },
  ]);
  assert.deepEqual(card.actions, [
    { label: 'Copy install command', action: 'copy-install', primary: true, value: 'npm i -g opencode-ai' },
    { label: 'Learn more', action: 'docs', href: 'https://opencode.ai/docs' },
  ]);
});

test('OpenCode reports its background service', () => {
  const running = agentCard({
    id: 'opencode',
    installed: true,
    version: '0.3.1',
    connected: true,
    chatReady: true,
    models: [],
  });
  assert.deepEqual(running.rows[0], { label: 'Service', value: 'Running' });
  assert.deepEqual(running.status, { label: 'Connected', tone: 'ok' });
  const starting = agentCard({ id: 'opencode', installed: true, connected: false });
  assert.deepEqual(starting.status, { label: 'Starting', tone: 'warn' });
  assert.deepEqual(starting.actions[0], { label: 'Start service', action: 'opencode-start', primary: true });
});

test('shortPath folds the home folder and long middles', () => {
  assert.equal(shortPath('/home/ann/.local/bin/claude', '/home/ann'), '~/.local/bin/claude');
  assert.equal(
    shortPath('C:\\Users\\Ann\\AppData\\Roaming\\npm\\codex.cmd', 'C:\\Users\\Ann'),
    '~/AppData/…/codex.cmd',
  );
  assert.equal(shortPath('', '/home/ann'), '');
  assert.equal(shortPath('/usr/bin/codex'), '/usr/bin/codex');
  assert.equal(shortPath('C:\\Users\\Ann\\.local\\bin\\claude.exe'), '~/.local/bin/claude.exe');
  assert.equal(shortPath('/Users/ann/.local/bin/claude'), '~/.local/bin/claude');
});

test('recent token use shows as a row when the ledger has it', () => {
  const card = agentCard(
    { id: 'claude', installed: true, connected: true, chatReady: true, authMethod: 'api-key' },
    { usage: { tokens: 1_240_000, costUsd: 3.4, priced: true } },
  );
  assert.deepEqual(card.rows.at(-1), { label: 'Last 7 days', value: '1.2M tokens · ≈ $3.40' });
  const unpriced = agentCard(
    { id: 'codex', installed: true, accountKnown: true, connected: true, chatReady: true },
    { usage: { tokens: 5400, costUsd: null } },
  );
  assert.deepEqual(unpriced.rows.at(-1), { label: 'Last 7 days', value: '5K tokens' });
  const none = agentCard(
    { id: 'codex', installed: true, accountKnown: true, connected: true },
    { usage: { tokens: 0 } },
  );
  assert.equal(
    none.rows.some((row) => row.label === 'Last 7 days'),
    false,
  );
});

test('versions are read out of noisy CLI output', () => {
  const v = (version) => agentCard({ id: 'codex', installed: true, accountKnown: true, version }).version;
  assert.equal(v('2.1.328 (Claude Code)'), 'v2.1.328');
  assert.equal(v('codex-cli 0.171.0'), 'v0.171.0');
  assert.equal(v('\u001b[1mopencode\u001b[0m \u001b[2mv\u001b[0m\u001b[1m2.2.6\u001b[0m'), 'v2.2.6');
  assert.equal(v('nightly'), 'nightly');
});

test('without a chosen model the card counts the agent’s models instead of guessing a default', () => {
  const card = agentCard({
    id: 'opencode',
    installed: true,
    connected: true,
    chatReady: true,
    models: [{ displayName: '[OpenCode Agent] Build' }, { displayName: 'Kimi' }],
  });
  assert.deepEqual(card.rows[1], { label: 'Models', value: '2 models' });
  const one = agentCard({
    id: 'codex',
    installed: true,
    accountKnown: true,
    connected: true,
    models: [{ displayName: 'GPT-5' }],
  });
  assert.deepEqual(one.rows[1], { label: 'Models', value: '1 model' });
});

test('Antigravity card supports sign-in, connected models, and quota limit status', () => {
  const signedOut = agentCard({ id: 'antigravity', installed: true, version: '1.5.16', connected: false, models: [] });
  assert.equal(signedOut.name, 'Antigravity');
  assert.equal(signedOut.version, 'v1.5.16');
  assert.deepEqual(signedOut.actions[0], { label: 'Sign in', action: 'antigravity-login', primary: true });

  const ready = agentCard({
    id: 'antigravity',
    installed: true,
    version: '1.5.16',
    connected: true,
    chatReady: true,
    authMethod: 'google',
    models: [{ id: 'antigravity/gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)' }],
  });
  assert.deepEqual(ready.status, { label: 'Connected', tone: 'ok' });
  assert.equal(ready.rows[0].value, 'Antigravity account');
  assert.equal(ready.actions.at(-1).action, 'antigravity-refresh');

  const out = agentCard(
    { id: 'codex', installed: true, accountKnown: true, connected: true, chatReady: true },
    { limits: [{ label: '5-hour usage', usedPercent: 100, leftPercent: 0, resetText: 'Resets 8:04 PM' }] },
  );
  assert.deepEqual(out.status, { label: 'Out of usage', tone: 'err' });
  assert.equal(out.limits.length, 1);
});

test('formatCompactQuota shortens window labels and reset text for dense cards', () => {
  assert.deepEqual(
    formatCompactQuota({
      label: '5-hour usage',
      usedPercent: 100,
      leftPercent: 0,
      resetText: 'Resets 8:04 PM · in 1h 35m',
      tone: 'err',
    }),
    {
      shortLabel: '5h',
      valueText: '0% left',
      resetText: 'resets 8:04 PM (1h 35m)',
      usedPercent: 100,
      tone: 'err',
    },
  );
  assert.deepEqual(
    formatCompactQuota({
      label: 'Weekly usage',
      usedPercent: 42,
      leftPercent: 58,
      resetText: 'Resets Thu, Dec 17, 9:00 AM · in 4d 12h',
      tone: 'ok',
    }),
    {
      shortLabel: 'Weekly',
      valueText: '58% left',
      resetText: 'resets Thu, Dec 17, 9:00 AM (4d 12h)',
      usedPercent: 42,
      tone: 'ok',
    },
  );
  assert.deepEqual(
    formatCompactQuota({
      label: 'Weekly Opus usage',
      usedPercent: 0,
      leftPercent: 100,
      leftText: 'Within limit',
      resetText: 'Resets 9:00 PM',
      tone: 'ok',
    }),
    {
      shortLabel: 'Opus',
      valueText: 'Within limit',
      resetText: 'resets 9:00 PM',
      usedPercent: 0,
      tone: 'ok',
    },
  );
});
