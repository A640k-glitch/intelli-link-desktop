import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClaudeContext } from './claude-context.mjs';

const call = (id, usage, extra = {}) => ({
  type: 'assistant',
  message: { id, model: 'claude-sonnet-5-5', usage },
  ...extra,
});
const used = (snapshot) =>
  snapshot.last.input_tokens + snapshot.last.cache_creation_input_tokens + snapshot.last.cache_read_input_tokens;

test('the context is the newest call, not the sum of the calls in a turn', () => {
  const context = createClaudeContext();
  context.add(
    call('a', {
      input_tokens: 10,
      cache_read_input_tokens: 40_000,
      cache_creation_input_tokens: 500,
      output_tokens: 20,
    }),
  );
  context.add(
    call('b', {
      input_tokens: 5,
      cache_read_input_tokens: 41_000,
      cache_creation_input_tokens: 300,
      output_tokens: 80,
    }),
  );
  const snapshot = context.snapshot();
  assert.equal(used(snapshot), 41_305);
  assert.equal(snapshot.totals.output_tokens, 100);
  assert.equal(snapshot.model, 'claude-sonnet-5-5');
});

test('streamed lines of one message count once, using the newest numbers', () => {
  const context = createClaudeContext();
  context.add(call('a', { input_tokens: 1, cache_read_input_tokens: 1000, output_tokens: 2 }));
  context.add(call('a', { input_tokens: 1, cache_read_input_tokens: 1000, output_tokens: 90 }));
  const snapshot = context.snapshot();
  assert.equal(snapshot.totals.output_tokens, 90);
  assert.equal(snapshot.totals.turns, 1);
});

test('subagent, synthetic and usage-less lines are ignored', () => {
  const context = createClaudeContext();
  context.add(call('a', { input_tokens: 100 }));
  context.add(call('b', { input_tokens: 9_999_999 }, { isSidechain: true }));
  context.add(call('c', { input_tokens: 9_999_999 }, { parent_tool_use_id: 'toolu_1' }));
  context.add({ type: 'assistant', message: { id: 'd', model: '<synthetic>', usage: { input_tokens: 5_000_000 } } });
  context.add({ type: 'assistant', message: { id: 'e' } });
  context.add({ type: 'user', message: { content: 'hi' } });
  assert.equal(used(context.snapshot()), 100);
});

test('after a compaction the context is the compacted size until the next call', () => {
  const context = createClaudeContext();
  context.add(call('a', { input_tokens: 1, cache_read_input_tokens: 360_000 }));
  context.add({
    type: 'system',
    subtype: 'compact_boundary',
    compactMetadata: { trigger: 'auto', preTokens: 367_435, postTokens: 72_570 },
  });
  assert.equal(used(context.snapshot()), 72_570);
  context.add(call('b', { input_tokens: 3, cache_read_input_tokens: 74_000, cache_creation_input_tokens: 100 }));
  assert.equal(used(context.snapshot()), 74_103);
});

test('a compaction that reports no size clears the stale context instead of keeping it', () => {
  const context = createClaudeContext();
  context.add(call('a', { input_tokens: 1, cache_read_input_tokens: 360_000 }));
  context.add({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'manual', pre_tokens: 360_001 },
  });
  assert.equal(context.snapshot().last, null);
  assert.equal(context.snapshot().totals.input_tokens, 1);
});

test('the live stream spelling of the compaction event works too', () => {
  const context = createClaudeContext();
  context.add(call('a', { input_tokens: 1, cache_read_input_tokens: 360_000 }));
  context.add({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'auto', pre_tokens: 360_001, post_tokens: 50_000 },
  });
  assert.equal(used(context.snapshot()), 50_000);
});

test('the window grows to 1M when a 200K-mapped model is already past it', () => {
  const context = createClaudeContext();
  context.add({
    type: 'assistant',
    message: { id: 'a', model: 'claude-sonnet-4-5-20250929', usage: { input_tokens: 250_000 } },
  });
  assert.equal(context.snapshot().context_window, 1_000_000);
  const small = createClaudeContext();
  small.add({
    type: 'assistant',
    message: { id: 'a', model: 'claude-sonnet-4-5-20250929', usage: { input_tokens: 1000 } },
  });
  assert.equal(small.snapshot().context_window, 200_000);
});

test('an empty tracker reports nothing', () => {
  assert.equal(createClaudeContext().snapshot(), null);
});
