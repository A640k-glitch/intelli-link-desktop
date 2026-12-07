import assert from 'node:assert/strict';
import test from 'node:test';

import { summarizeUsage } from './usage-ledger.mjs';

const DAY = 86_400_000;
const now = Date.parse('2026-12-03T12:00:00Z');
const price = (model, usage) => model === 'priced' ? (usage.inputTokens + usage.outputTokens) / 1_000_000 * 10 : null;

test('usage is totalled for the last 7 and 30 days, with cost only where a price is known', () => {
  const summary = summarizeUsage([
    { at: now - 1 * DAY, model: 'priced', usage: { inputTokens: 600_000, outputTokens: 400_000 } },
    { at: now - 10 * DAY, model: 'priced', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
    { at: now - 40 * DAY, model: 'priced', usage: { inputTokens: 5_000_000, outputTokens: 0 } },
  ], now, price);
  assert.deepEqual(summary.week, { tokens: 1_000_000, costUsd: 10, priced: true });
  assert.deepEqual(summary.month, { tokens: 2_000_000, costUsd: 20, priced: true });
});

test('unpriced usage is counted but its cost is reported as unknown, not zero', () => {
  const summary = summarizeUsage([
    { at: now - DAY, model: 'unknown', usage: { inputTokens: 100, outputTokens: 50 } },
  ], now, price);
  assert.deepEqual(summary.week, { tokens: 150, costUsd: null, priced: false });
});

test('a mix of priced and unpriced usage reports the priced part and says it is partial', () => {
  const summary = summarizeUsage([
    { at: now - DAY, model: 'priced', usage: { inputTokens: 1_000_000, outputTokens: 0 } },
    { at: now - DAY, model: 'unknown', usage: { inputTokens: 500, outputTokens: 0 } },
  ], now, price);
  assert.deepEqual(summary.week, { tokens: 1_000_500, costUsd: 10, priced: false });
});
