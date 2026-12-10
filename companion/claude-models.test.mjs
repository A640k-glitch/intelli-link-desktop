import assert from 'node:assert/strict';
import test from 'node:test';
import {
  anthropicCostUsd,
  CLAUDE_EFFORTS,
  CLAUDE_MODELS,
  claudeApiModel,
  claudeContextWindow,
  claudeModelArg,
  claudeUsageSnapshot,
  isClaudeModel,
} from './claude-models.mjs';

test('model arguments resolve aliases and reject anything that is not a plain model id', () => {
  assert.equal(claudeModelArg('opus'), 'claude-opus-5-5');
  assert.equal(claudeModelArg(''), 'claude-opus-5-5');
  assert.equal(claudeModelArg('anthropic/Sonnet'), 'claude-sonnet-5-5');
  assert.equal(claudeModelArg('claude-fable-5-1'), 'claude-fable-5-1');
  assert.throws(() => claudeModelArg('opus; calc.exe'), /Choose a Claude model/);
});

test('API model ids keep full Claude ids and fall back to Sonnet for anything else', () => {
  assert.equal(claudeApiModel('haiku'), 'claude-haiku-5-5');
  assert.equal(claudeApiModel('claude-opus-4-8'), 'claude-opus-4-8');
  assert.equal(claudeApiModel('gpt-4'), 'claude-sonnet-5-5');
});

test('context windows are 1M for current models and 200k otherwise', () => {
  assert.equal(claudeContextWindow('claude-fable-5-2'), 1_000_000);
  assert.equal(claudeContextWindow('claude-sonnet-5-5'), 1_000_000);
  assert.equal(claudeContextWindow('claude-opus-4-5'), 200_000);
  assert.equal(claudeContextWindow(undefined), 200_000);
});

test('cost uses the matching price row, cache rates, long-prompt rates and a Sonnet fallback', () => {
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
  assert.equal(anthropicCostUsd('mystery-model', { input_tokens: million }), 2);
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

test('the model list shares one effort ladder and starts with Fable 5.2', () => {
  assert.equal(CLAUDE_MODELS[0].id, 'claude-fable-5-2');
  for (const model of CLAUDE_MODELS) {
    assert.equal(model.provider, 'claude');
    assert.deepEqual(
      model.supportedReasoningEfforts.map((item) => item.reasoningEffort),
      CLAUDE_EFFORTS,
    );
  }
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
