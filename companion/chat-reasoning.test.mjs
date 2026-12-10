import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startTestCompanion } from './test-harness.mjs';

test('GET /chat/reasoning refuses bad ids and answers an unknown chat with an empty string', {
  timeout: 60_000,
}, async (t) => {
  const { request } = await startTestCompanion(t);
  assert.equal((await request('/chat/reasoning?threadId=..%2F..%2Fx&id=m1')).status, 400);
  assert.equal((await request('/chat/reasoning?threadId=01a25005-e3b8-75b2-a782-6a0524e40d61')).status, 400);
  assert.equal(
    (await request(`/chat/reasoning?threadId=01a25005-e3b8-75b2-a782-6a0524e40d61&id=${'x'.repeat(201)}`)).status,
    400,
  );
  const unknown = await request('/chat/reasoning?threadId=01a25005-e3b8-75b2-a782-6a0524e40d61&id=m1');
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body, { reasoning: '' });
});

test('a source folder that holds the Codex home is refused', { timeout: 60_000 }, async (t) => {
  const { request, base } = await startTestCompanion(t);
  const refused = await request('/sources', { extra: { skills: base } });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /profile|Codex home/);
});
