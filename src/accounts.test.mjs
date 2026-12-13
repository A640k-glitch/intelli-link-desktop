import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountLimits,
  applyFolderAccountTint,
  chatProviderFor,
  isHiddenOpenCodeIntegration,
  limitResetLabel,
  wireAccounts,
} from './accounts.js';

const now = new Date(2026, 11, 6, 14, 0);

test('a limit that resets later today names only the time', () => {
  const label = limitResetLabel(new Date(2026, 11, 6, 19, 0), now);
  assert.match(label, /^Resets 7:00\s?PM$/i);
});

test('a limit that resets on another day names the day and time', () => {
  const label = limitResetLabel(new Date(2026, 11, 9, 9, 30), now);
  assert.match(label, /^Resets Wed,? 9:30\s?AM$/i);
});

test('an unknown or past reset says nothing', () => {
  assert.equal(limitResetLabel(null, now), '');
  assert.equal(limitResetLabel(new Date('x'), now), '');
  assert.equal(limitResetLabel(new Date(2026, 11, 6, 13, 0), now), '');
});

test('a Claude window whose reset has passed is no longer reported as limited', () => {
  const claudeLimits = {
    five_hour: { status: 'rejected', usedPercent: null, resetsAt: new Date(2026, 11, 6, 13, 0).toISOString() },
    seven_day: { status: 'allowed_warning', usedPercent: 82, resetsAt: new Date(2026, 11, 9, 9, 0).toISOString() },
  };
  const rows = accountLimits({ provider: 'claude', id: 'a' }, { claudeLimits, now });
  assert.deepEqual(
    rows.map((row) => [row.label, row.status, row.used]),
    [
      ['5-hour', 'allowed', null],
      ['Weekly', 'allowed_warning', 82],
    ],
  );
});

test('OpenCode usage windows show on the active account for that provider only', () => {
  const openCodeLimits = {
    integrationID: 'opencode',
    rows: [
      { label: '5-hour', usedPercent: 40, limited: false, resetsAt: new Date(2026, 11, 6, 19, 0).toISOString() },
      { label: 'Weekly', usedPercent: 100, limited: true, resetsAt: new Date(2026, 11, 6, 13, 0).toISOString() },
    ],
  };
  const account = { provider: 'opencode', integrationID: 'opencode', active: true };
  const rows = accountLimits(account, { openCodeLimits, now });
  assert.deepEqual(
    rows.map((row) => [row.label, row.used, row.status]),
    [
      ['5-hour', 40, 'allowed'],
      ['Weekly', null, 'allowed'],
    ],
  );
  assert.deepEqual(accountLimits({ ...account, active: false }, { openCodeLimits, now }), []);
  assert.deepEqual(accountLimits({ ...account, integrationID: 'openai' }, { openCodeLimits, now }), []);
});

test('chatProviderFor resolves Antigravity, OpenCode, Claude and Codex models cleanly without provider mismatch', () => {
  assert.equal(chatProviderFor({ provider: 'antigravity' }, 'gpt-5'), 'antigravity');
  assert.equal(chatProviderFor(null, 'antigravity/gemini-4-neon-low'), 'antigravity');
  assert.equal(chatProviderFor({ model: 'antigravity/claude-opus-5-5-high' }, 'gpt-5'), 'antigravity');
  assert.equal(chatProviderFor(null, 'opencode/openai/gpt-5.3'), 'opencode');
  assert.equal(chatProviderFor(null, 'opencode-agent/build'), 'opencode');
  assert.equal(chatProviderFor(null, 'opencode'), 'opencode');
  assert.equal(chatProviderFor(null, 'claude-sonnet-4-6'), 'claude');
  assert.equal(chatProviderFor(null, 'anthropic/claude-opus-5-5'), 'claude');
  assert.equal(chatProviderFor(null, 'gpt-5.4'), 'codex');
});

test('OpenCode external OpenAI/Codex/ChatGPT/Anthropic credentials stay hidden from the OpenCode group', () => {
  for (const id of ['openai', 'OpenAI', 'openai-codex', 'chatgpt', 'codex', 'anthropic']) {
    assert.equal(isHiddenOpenCodeIntegration(id), true, `expected ${id} to be hidden`);
  }
  assert.equal(isHiddenOpenCodeIntegration('groq'), false);
  assert.equal(isHiddenOpenCodeIntegration('opencode'), false);
});

test('wireAccounts exposes both claudeLimits() and getClaudeLimits() after refresh', async () => {
  const savedDoc = globalThis.document;
  globalThis.document = { getElementById: () => null };
  try {
    const limits = { five_hour: { usedPercent: 25, status: 'allowed' } };
    const ctrl = wireAccounts({
      api: async () => ({
        accounts: [
          {
            id: 'agy-1',
            provider: 'antigravity',
            kind: 'google',
            label: 'Antigravity subscription',
            color: '#c6f47c',
            active: true,
          },
        ],
        palette: ['#c6f47c'],
        claudeLimits: limits,
      }),
      state: { connected: true, rateLimits: null, chat: null, selectedModel: 'antigravity/gemini-4-neon-low' },
      toast: () => {},
      errorMessage: (e) => String(e),
    });
    await ctrl.refresh();
    assert.deepEqual(ctrl.claudeLimits(), limits);
    assert.deepEqual(ctrl.getClaudeLimits(), limits);
    assert.equal(ctrl.accounts().length, 1);
    assert.equal(ctrl.accounts()[0].provider, 'antigravity');
  } finally {
    globalThis.document = savedDoc;
  }
});

test('applyFolderAccountTint colors the folder SVG outline and appends active account to tooltip, clearing when unset', () => {
  const svg = { style: {} };
  const btn = { title: 'Change working folder' };
  const props = new Map();
  const folder = {
    title: 'C:\\repo\\app',
    dataset: {},
    style: {
      setProperty: (k, v) => props.set(k, v),
      removeProperty: (k) => props.delete(k),
    },
    querySelector: (sel) => (sel.includes('svg') ? svg : sel.includes('button') ? btn : null),
  };

  applyFolderAccountTint(folder, { label: 'Antigravity Personal', color: '#38bdf8' });
  assert.equal(props.get('--account-folder-color'), '#38bdf8');
  assert.equal(folder.dataset.accountColor, '#38bdf8');
  assert.equal(folder.dataset.accountLabel, 'Antigravity Personal');
  assert.equal(svg.style.color, '#38bdf8');
  assert.equal(svg.style.stroke, '#38bdf8');
  assert.equal(folder.title, 'C:\\repo\\app · Account: Antigravity Personal');
  assert.equal(btn.title, 'Change working folder · Account: Antigravity Personal');

  // Re-applying with a renamed account updates cleanly without duplicating the suffix.
  applyFolderAccountTint(folder, { label: 'Work Team', color: '#f97316' });
  assert.equal(folder.title, 'C:\\repo\\app · Account: Work Team');
  assert.equal(svg.style.stroke, '#f97316');

  // Clearing falls back cleanly to default outline and base tooltip.
  applyFolderAccountTint(folder, null);
  assert.equal(props.has('--account-folder-color'), false);
  assert.equal(folder.dataset.accountColor, undefined);
  assert.equal(svg.style.color, '');
  assert.equal(svg.style.stroke, '');
  assert.equal(folder.title, 'C:\\repo\\app');
  assert.equal(btn.title, 'Change working folder');
});
