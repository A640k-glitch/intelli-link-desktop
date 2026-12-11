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

test('the summary written by a compaction does not set the context; the reply before it is not used either once compacted', () => {
  const reply = (input, extra = {}) => ({ input, output: 10, reasoning: 0, cache: { read: 0, write: 0 }, ...extra });
  const usage = openCodeUsage([reply(300_000), reply(310_000, { summary: true }), reply(45_000)], 1_000_000);
  assert.equal(usage.last_token_usage.input_tokens, 45_000);
  // Right after the compaction there is no reply yet: the summary is the newest message, its size is not the context.
  const justCompacted = openCodeUsage([reply(300_000), reply(310_000, { summary: true })], 1_000_000);
  assert.equal(justCompacted.last_token_usage.input_tokens, 0);
  assert.equal(justCompacted.total_token_usage.input_tokens, 610_000);
});

test('a completed compaction row sets the context to 0 until the next reply', () => {
  const rows = [
    { input: 4, output: 9, cache: { read: 170_000, write: 0 } },
    { input: 4129, output: 800, cache: { read: 167_168 }, summary: true },
  ];
  assert.equal(openCodeUsage(rows, 1_000_000).last_token_usage.input_tokens, 0);
});
