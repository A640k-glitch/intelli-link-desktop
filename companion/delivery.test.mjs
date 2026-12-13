import assert from 'node:assert/strict';
import test from 'node:test';
import { drain, enqueue, restoreQueue } from './delivery.mjs';

const save = () => {};
function build() {
  const s = { threadId: 't', provider: 'claude', state: 'working', cwd: 'folder' };
  for (const message of ['one', 'two']) enqueue(s, { message }, save);
  return s;
}
test('only a successful completion advances one queued message in order', async () => {
  const s = build();
  const calls = [];
  const send = async (item) => {
    calls.push(item.message);
    s.state = 'working';
  };
  s.state = 'completed';
  await Promise.all([drain(s, send, save), drain(s, send, save)]);
  assert.deepEqual(calls, ['one']);
  s.state = 'interrupted';
  await drain(s, send, save);
  assert.equal(s.queuePaused, true);
  restoreQueue(s);
  s.state = 'completed';
  await drain(s, send, save);
  assert.deepEqual(calls, ['one']);
  s.queuePaused = false;
  await drain(s, send, save, true);
  assert.deepEqual(calls, ['one', 'two']);
  assert.equal(s.queued, 0);
});
test('lost acknowledgments, crashes and account switches never silently replay', async () => {
  const s = build();
  s.state = 'completed';
  let crash;
  await drain(
    s,
    async () => {
      crash = structuredClone(s);
      throw Error('timeout');
    },
    save,
  );
  for (const session of [s, crash]) {
    restoreQueue(session);
    assert.equal(session.pendingQueue[0].status, 'uncertain');
    assert.equal(session.queueDraining, false);
    await drain(session, async () => assert.fail('replayed'), save);
    assert.equal(session.queued, 2);
  }
  const moved = build();
  moved.state = 'completed';
  moved.accountId = 'another';
  await drain(moved, async () => assert.fail('account'), save);
  assert.equal(moved.queuePaused, true);
  assert.match(moved.queueError, /account/);
});
