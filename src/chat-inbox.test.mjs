import assert from 'node:assert/strict';
import test from 'node:test';
import { updateInbox } from './chat-inbox.js';

test('old sessions start read, new results stay unread until viewed, stale snapshots cannot revive them', () => {
  const thread = { id: 'thread', time: 1 };
  const first = updateInbox({}, [thread]);
  assert.deepEqual(first.unread, []);
  const more = updateInbox(first.state, [{ ...thread, time: 2, active: true }]);
  assert.deepEqual(more.unread, []);
  const done = updateInbox(more.state, [{ ...thread, time: 2 }]);
  assert.deepEqual(done.unread, ['thread']);
  const read = updateInbox(done.state, [{ ...thread, time: 2 }], 'thread');
  assert.deepEqual(read.unread, []);
  assert.deepEqual(updateInbox(read.state, [thread]).unread, []);
});
test('missing from one inventory and switching providers does not mark all old chats unread', () => {
  const first = updateInbox({}, [{ id: 'a', time: 1 }]);
  const next = updateInbox(first.state, [{ id: 'b', time: 0 }]);
  assert.deepEqual(next.unread, []);
  assert.equal(next.state.a.time, 1);
});
