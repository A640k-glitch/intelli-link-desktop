import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { onRunChange, onRunEvent, restoreRuns, unloadCodexThread } from './agent-runs.mjs';

test('removing a run releases its loaded Codex thread once', async () => {
  const calls = [];
  const loaded = new Set(['thread-a', 'thread-b']);
  const rpc = async (method, params) => calls.push([method, params.threadId]);

  assert.equal(await unloadCodexThread({ threadId: 'thread-a' }, rpc, loaded), true);
  assert.deepEqual(calls, [['thread/unsubscribe', 'thread-a']]);
  assert.equal(loaded.has('thread-a'), false);

  assert.equal(await unloadCodexThread({ threadId: 'thread-a' }, rpc, loaded), false);
  assert.equal(
    await unloadCodexThread(
      { threadId: 'thread-b' },
      async () => {
        throw Error('offline');
      },
      loaded,
    ),
    true,
  );
  assert.equal(loaded.has('thread-b'), false, 'a failed unsubscribe is still forgotten locally');
});

test('a live run update notifies subscribers with the changed run id', () => {
  const id = randomUUID();
  const threadId = randomUUID();
  restoreRuns([{ id, threadId, state: 'completed', title: 'Inspect the workspace' }]);
  const updates = [];
  const unsubscribe = onRunChange((update) => updates.push(update));
  try {
    onRunEvent('item/agentMessage/delta', { threadId, delta: 'Ready' });
    assert.deepEqual(updates, [{ id, threadId }]);
  } finally {
    unsubscribe();
  }
});
