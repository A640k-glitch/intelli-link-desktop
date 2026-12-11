import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeSessionIds } from './opencode-active.mjs';

test('OpenCode reports active sessions as a map keyed by session id', () => {
  const ids = activeSessionIds({ data: { ses_a: { type: 'busy' }, ses_b: { type: 'busy' } } });
  assert.deepEqual([...ids].sort(), ['ses_a', 'ses_b']);
});

test('an empty map or an unusable reply means nothing is active', () => {
  assert.equal(activeSessionIds({ data: {} }).size, 0);
  assert.equal(activeSessionIds(null).size, 0);
  assert.equal(activeSessionIds({}).size, 0);
});

test('older servers that list rows still work', () => {
  assert.deepEqual([...activeSessionIds({ data: [{ id: 'ses_a' }, { sessionID: 'ses_b' }] })], ['ses_a', 'ses_b']);
  assert.deepEqual([...activeSessionIds([{ sessionId: 'ses_c' }])], ['ses_c']);
});
