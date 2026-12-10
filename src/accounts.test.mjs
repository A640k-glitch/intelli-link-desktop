import assert from 'node:assert/strict';
import test from 'node:test';
import { accountLimits, limitResetLabel } from './accounts.js';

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
      { label: 'Rolling', usedPercent: 40, limited: false, resetsAt: new Date(2026, 11, 6, 19, 0).toISOString() },
      { label: 'Weekly', usedPercent: 100, limited: true, resetsAt: new Date(2026, 11, 6, 13, 0).toISOString() },
    ],
  };
  const account = { provider: 'opencode', integrationID: 'opencode', active: true };
  const rows = accountLimits(account, { openCodeLimits, now });
  assert.deepEqual(
    rows.map((row) => [row.label, row.used, row.status]),
    [
      ['Rolling', 40, 'allowed'],
      ['Weekly', null, 'allowed'],
    ],
  );
  assert.deepEqual(accountLimits({ ...account, active: false }, { openCodeLimits, now }), []);
  assert.deepEqual(accountLimits({ ...account, integrationID: 'openai' }, { openCodeLimits, now }), []);
});
