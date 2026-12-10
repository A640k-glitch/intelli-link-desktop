import test from 'node:test';
import assert from 'node:assert/strict';
import { createUsageGate, usageLimitReset } from './usage-gate.mjs';

const CODEX = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 3:28 PM.';
const CLAUDE = 'Fable 5.2 requires usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue.';

test('a Codex usage limit blocks every Codex model until the time it names', () => {
  const now = new Date(2026, 11, 7, 12, 0).getTime();
  const gate = createUsageGate({ now: () => now });
  assert.equal(gate.record({ provider: 'codex', model: 'gpt-6.2-sol', error: CODEX }), true);
  const block = gate.check({ provider: 'codex', model: 'gpt-other' });
  assert.match(block.error, /usage limit/);
  assert.equal(block.resetAt, new Date(2026, 11, 7, 15, 28).getTime());
  assert.equal(gate.check({ provider: 'claude', model: 'claude-sonnet-5-5' }), null);
});

test('a reset time already past today means tomorrow', () => {
  const now = new Date(2026, 11, 7, 16, 0).getTime();
  assert.equal(usageLimitReset(CODEX, now), new Date(2026, 11, 8, 15, 28).getTime());
});

test('a Claude model that needs credits is blocked alone, and the others stay usable', () => {
  const gate = createUsageGate({ now: () => 0 });
  gate.record({ provider: 'claude', model: 'claude-fable-5-2', error: CLAUDE });
  assert.match(gate.check({ provider: 'claude', model: 'claude-fable-5-2' }).error, /requires usage credits/);
  assert.equal(gate.check({ provider: 'claude', model: 'claude-sonnet-5-5' }), null);
});

test('ordinary failures do not block, and a block ends when its time passes or is cleared', () => {
  let now = 0;
  const gate = createUsageGate({ now: () => now, fallbackMs: 1000 });
  assert.equal(gate.record({ provider: 'codex', model: 'm', error: 'The command failed.' }), false);
  gate.record({ provider: 'claude', model: 'x', error: 'Rate limit reached.' });
  now = 1001;
  assert.equal(gate.check({ provider: 'claude', model: 'x' }), null);
  gate.record({ provider: 'codex', model: 'm', error: CODEX });
  gate.clear('codex');
  assert.equal(gate.check({ provider: 'codex', model: 'm' }), null);
});

test('Codex rate limits at 100% block Codex before any run fails, and spare capacity lifts the block', () => {
  const gate = createUsageGate({ now: () => 1_000_000 });
  gate.observeRateLimits({ rateLimits: { primary: { usedPercent: 100, resetsAt: 2000 }, secondary: { usedPercent: 40 } } });
  const block = gate.check({ provider: 'codex', model: 'any' });
  assert.match(block.error, /Codex usage limit/);
  assert.equal(block.resetAt, 2_000_000);
  gate.observeRateLimits({ primary: { usedPercent: 10 }, secondary: { usedPercent: 40 } });
  assert.equal(gate.check({ provider: 'codex', model: 'any' }), null);
});

test('blocks survive a restart through the saved list', () => {
  let saved = [];
  const first = createUsageGate({ now: () => 0, save: list => { saved = list; } });
  first.record({ provider: 'claude', model: 'claude-fable-5-2', error: CLAUDE });
  const second = createUsageGate({ now: () => 0, load: () => saved });
  assert.match(second.check({ provider: 'claude', model: 'claude-fable-5-2' }).error, /credits/);
});

test('a model that needs credits stays blocked for a day, not half an hour', () => {
  let now = 0;
  const gate = createUsageGate({ now: () => now });
  gate.record({ provider: 'claude', model: 'x', error: CLAUDE });
  now = 2 * 60 * 60 * 1000;
  assert.ok(gate.check({ provider: 'claude', model: 'x' }));
});

test('a full window does not block when the account has Codex credits', () => {
  const gate = createUsageGate({ now: () => 0 });
  gate.observeRateLimits({ primary: { usedPercent: 100, resetsAt: 50 }, credits: { hasCredits: true } });
  assert.equal(gate.check({ provider: 'codex' }), null);
});
