import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anthropicCostUsd,
  claudeApiModel,
  claudeContextWindow,
  claudeModelArg,
  claudeUsageSnapshot,
  isClaudeModel,
} from './claude-models.mjs';

test('Claude CLI keeps aliases dynamic and rejects absent or malformed models', () => {
  assert.equal(claudeModelArg('opus'), 'opus');
  assert.equal(claudeModelArg('anthropic/Sonnet'), 'sonnet');
  assert.throws(() => claudeModelArg(''), /Choose a Claude model/);
  assert.throws(() => claudeModelArg('opus; calc.exe'), /Choose a Claude model/);
});

test('new API families pass through without changing the model or guessing an alias', () => {
  assert.equal(claudeApiModel('claude-newfamily-12-0'), 'claude-newfamily-12-0');
  assert.throws(() => claudeApiModel('gpt-4'), /Choose a Claude model/);
  assert.throws(() => claudeApiModel('haiku'), /Choose a Claude model/);
});

test('context windows are 1M for current models and 200k otherwise', () => {
  assert.equal(claudeContextWindow('claude-fable-5-2'), 1_000_000);
  assert.equal(claudeContextWindow('claude-sonnet-5-5'), 1_000_000);
  assert.equal(claudeContextWindow('claude-opus-4-5'), 200_000);
  assert.equal(claudeContextWindow(undefined), 200_000);
});

test('cost uses the matching price row, cache rates, long-prompt rates and no price for a model without a rate', () => {
  const million = 1_000_000;
  assert.equal(anthropicCostUsd('claude-sonnet-5-5', { input_tokens: million, output_tokens: million }), 12);
  assert.ok(
    Math.abs(
      anthropicCostUsd('claude-sonnet-5-5', {
        cache_creation_input_tokens: million,
        cache_read_input_tokens: million,
      }) - 2.6,
    ) < 1e-9,
  );
  assert.ok(
    Math.abs(anthropicCostUsd('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: million }) - 2.6) < 1e-9,
  );
  assert.equal(anthropicCostUsd('mystery-model', { input_tokens: million }), null);
  assert.equal(anthropicCostUsd('claude-sonnet-5-5'), 0);
});

test('usage snapshots add each turn to the running totals', () => {
  const first = claudeUsageSnapshot('claude-sonnet-5-5', { input_tokens: 1_000_000 }, null);
  assert.equal(first.provider, 'claude');
  assert.equal(first.totals.turns, 1);
  assert.equal(first.cost_usd, 2);
  assert.equal(first.cost_kind, 'api');
  assert.equal(first.context_window, 1_000_000);
  const second = claudeUsageSnapshot('claude-sonnet-5-5', { input_tokens: 1_000_000 }, first, { costKind: 'plan' });
  assert.equal(second.totals.turns, 2);
  assert.equal(second.totals.input_tokens, 2_000_000);
  assert.equal(second.cost_usd, 4);
  assert.equal(second.cost_kind, 'plan');
});

test('provider detection accepts Claude ids and short names only', () => {
  for (const id of ['claude-opus-5-5', 'anthropic/foo', 'Opus', 'haiku']) assert.equal(isClaudeModel(id), true, id);
  for (const id of ['gpt-5', '', undefined, null]) assert.equal(isClaudeModel(id), false, String(id));
});

test('bracketed context suffixes are valid model arguments', () => {
  assert.equal(claudeModelArg('claude-opus-5-5[1m]'), 'claude-opus-5-5[1m]');
});

test('context windows cover every pricing family branch', () => {
  for (const id of [
    'claude-opus-5-1',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-opus-4-6',
    'claude-sonnet-5',
    'claude-sonnet-4-6',
    'claude-mythos-5-2',
  ]) {
    assert.equal(claudeContextWindow(id), 1_000_000, id);
  }
  for (const id of ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-1'])
    assert.equal(claudeContextWindow(id), 200_000, id);
});
