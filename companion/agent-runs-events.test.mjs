import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { onRunChange, onRunEvent, restoreRuns } from './agent-runs.mjs';

test('a live run update notifies subscribers with the changed run id', () => {
  const id = randomUUID();
  const threadId = randomUUID();
  restoreRuns([{ id, threadId, state: 'completed', title: 'Inspect the workspace' }]);
  const updates = [];
  const unsubscribe = onRunChange(update => updates.push(update));
  try {
    onRunEvent('item/agentMessage/delta', { threadId, delta: 'Ready' });
    assert.deepEqual(updates, [{ id, threadId }]);
  } finally {
    unsubscribe();
  }
});
