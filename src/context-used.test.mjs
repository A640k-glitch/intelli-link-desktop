import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastCallContext } from './context-used.js';

test('a normal call: the input it was sent', () => {
  assert.equal(lastCallContext({ input_tokens: 241_551, total_tokens: 241_663 }), 241_551);
  assert.equal(lastCallContext({ inputTokens: 900 }), 900);
});

test('Codex right after a compaction reports input 0 and the compacted size as the total', () => {
  assert.equal(lastCallContext({ input_tokens: 0, total_tokens: 44_363 }), 44_363);
});

test('an empty last call is 0, never a fallback to the sum of the whole chat', () => {
  assert.equal(lastCallContext({ input_tokens: 0, total_tokens: 0 }), 0);
  assert.equal(lastCallContext({}), 0);
});

import { isClaudeUsage } from './context-used.js';

test('Claude usage is told apart from Codex and OpenCode usage even though both have a last call', () => {
  assert.equal(isClaudeUsage({ provider: 'claude', last: { input_tokens: 2 }, totals: {} }), true);
  assert.equal(isClaudeUsage({ last: { input_tokens: 2 }, totals: { turns: 1 } }), true);
  assert.equal(isClaudeUsage({ last_token_usage: { input_tokens: 5 }, total_token_usage: { input_tokens: 9 } }), false);
  assert.equal(isClaudeUsage(null), false);
});
