import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderAlerts, providerBlocked } from './provider-alerts.js';

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const HOUR = 3_600_000;
const make = () => createProviderAlerts({ now: () => NOW, formatTime: (at) => `T+${Math.round((at - NOW) / HOUR)}h` });
const codex = (over = {}) => ({
  id: 'codex',
  name: 'ChatGPT / Codex',
  installed: true,
  connected: true,
  chatReady: true,
  ...over,
});
const claude = (over = {}) => ({
  id: 'claude',
  name: 'Claude Code',
  installed: true,
  connected: true,
  chatReady: true,
  ...over,
});

test('a provider that is out of usage is announced once, with when it returns', () => {
  const alerts = make();
  const block = { key: 'codex', provider: 'codex', model: null, resetAt: NOW + 2 * HOUR, error: 'limit' };
  const first = alerts.update({ providers: [codex()], usageBlocks: [block] });
  assert.equal(first.length, 1);
  assert.equal(first[0].tone, 'err');
  assert.match(first[0].message, /ChatGPT \/ Codex is out of usage/);
  assert.match(first[0].message, /T\+2h/);
  assert.deepEqual(alerts.update({ providers: [codex()], usageBlocks: [block] }), []);
});

test('a new reset time or a different model is a new announcement', () => {
  const alerts = make();
  const whole = { key: 'claude', provider: 'claude', model: null, resetAt: NOW + HOUR };
  alerts.update({ providers: [claude()], usageBlocks: [whole] });
  const model = { key: 'claude:opus', provider: 'claude', model: 'opus', resetAt: NOW + HOUR };
  const next = alerts.update({ providers: [claude()], usageBlocks: [whole, model] });
  assert.equal(next.length, 1);
  assert.match(next[0].message, /opus/);
});

test('an expired block is not announced', () => {
  const alerts = make();
  const stale = { key: 'codex', provider: 'codex', resetAt: NOW - 1 };
  assert.deepEqual(alerts.update({ providers: [codex()], usageBlocks: [stale] }), []);
});

test('a provider that stops working is announced once, and again when it is back', () => {
  const alerts = make();
  assert.deepEqual(alerts.update({ providers: [claude()], usageBlocks: [] }), []);
  const down = claude({ connected: false, chatReady: false, detail: 'Sign in to Claude.' });
  const lost = alerts.update({ providers: [down], usageBlocks: [] });
  assert.equal(lost.length, 1);
  assert.equal(lost[0].tone, 'err');
  assert.match(lost[0].message, /Claude Code is unavailable/);
  assert.match(lost[0].message, /Sign in to Claude/);
  assert.deepEqual(alerts.update({ providers: [down], usageBlocks: [] }), []);
  const back = alerts.update({ providers: [claude()], usageBlocks: [] });
  assert.equal(back.length, 1);
  assert.equal(back[0].tone, 'ok');
  assert.match(back[0].message, /Claude Code is available again/);
});

test('a provider that was never usable or is not installed stays quiet', () => {
  const alerts = make();
  const idle = claude({ connected: false, chatReady: false });
  assert.deepEqual(alerts.update({ providers: [idle], usageBlocks: [] }), []);
  assert.deepEqual(alerts.update({ providers: [{ ...idle, installed: false }], usageBlocks: [] }), []);
});

test('usage returning is announced after a limit was', () => {
  const alerts = make();
  const block = { key: 'codex', provider: 'codex', resetAt: NOW + HOUR };
  alerts.update({ providers: [codex()], usageBlocks: [block] });
  const back = alerts.update({ providers: [codex()], usageBlocks: [] });
  assert.equal(back.length, 1);
  assert.equal(back[0].tone, 'ok');
  assert.match(back[0].message, /ChatGPT \/ Codex can be used again/);
});

test('providerBlocked tells why a model cannot be chosen right now', () => {
  const blocks = [
    { key: 'codex', provider: 'codex', model: null, resetAt: NOW + 2 * HOUR },
    { key: 'claude:opus', provider: 'claude', model: 'opus', resetAt: NOW + HOUR },
  ];
  const ctx = {
    providers: [
      codex(),
      claude(),
      { id: 'opencode', installed: true, connected: false, chatReady: false, detail: 'Starting.' },
    ],
    usageBlocks: blocks,
    now: NOW,
    formatTime: (at) => `T+${Math.round((at - NOW) / HOUR)}h`,
  };
  assert.match(providerBlocked(ctx, 'codex', 'gpt-x'), /out of usage · resets T\+2h/);
  assert.match(providerBlocked(ctx, 'claude', 'opus'), /needs usage credits · resets T\+1h/);
  assert.equal(providerBlocked(ctx, 'claude', 'sonnet'), '');
  assert.match(providerBlocked(ctx, 'opencode', 'free'), /unavailable/);
  assert.equal(providerBlocked({ ...ctx, usageBlocks: [] }, 'codex', 'gpt-x'), '');
});
