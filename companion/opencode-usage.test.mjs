import assert from 'node:assert/strict';
import test from 'node:test';
import { openCodeUsage, replyTokens } from './opencode-usage.mjs';

const reply = (input, output, read = 0, write = 0, reasoning = 0) => ({
  input,
  output,
  reasoning,
  cache: { read, write },
});

test('the context is what the latest reply was sent, not the sum of every reply', () => {
  const usage = openCodeUsage([reply(1000, 50), reply(1500, 70, 400, 100)], 200_000);
  assert.equal(usage.last_token_usage.input_tokens, 2000);
  assert.equal(usage.total_token_usage.input_tokens, 2500);
  assert.equal(usage.total_token_usage.output_tokens, 120);
  assert.equal(usage.total_token_usage.cached_input_tokens, 400);
  assert.equal(usage.context_window, 200_000);
});

test('a partial read refreshes the context and keeps the earlier totals', () => {
  const full = openCodeUsage([reply(1000, 50), reply(1500, 70)], 100);
  const partial = openCodeUsage([reply(1500, 70), reply(1800, 20)], 100, { complete: false, previous: full });
  assert.equal(partial.last_token_usage.input_tokens, 1800);
  assert.deepEqual(partial.total_token_usage, full.total_token_usage);
});

test('a chat with no token data keeps its previous usage', () => {
  assert.equal(openCodeUsage([null, {}], 100), null);
  const previous = { context_window: 5 };
  assert.equal(openCodeUsage([undefined], 100, { previous }), previous);
  assert.equal(replyTokens({ input: 'x' }), null);
});
