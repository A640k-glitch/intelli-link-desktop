import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStateStore } from './state-store.mjs';
import { listRuns, restoreRuns } from './agent-runs.mjs';

test('agent runs survive a companion restart, and a run that was working restores as interrupted', () => {
  const directory = mkdtempSync(join(tmpdir(), 'il-runs-'));
  try {
    const path = join(directory, 'state.sqlite');
    let store = openStateStore(path);
    store.saveAgentRuns([
      { id: 'run-done', title: 'Finished task', state: 'completed', answer: 'Done.', model: 'gpt-test', effort: 'low', branch: 'intelli-link/run-done', startedAt: '2026-12-01T10:00:00.000Z' },
      { id: 'run-live', title: 'Live task', state: 'working', answer: '', model: 'gpt-test', startedAt: '2026-12-01T11:00:00.000Z' },
    ]);
    store.close();

    store = openStateStore(path);
    restoreRuns(store.agentRuns());
    store.close();
    const restored = listRuns();
    assert.equal(restored.find(run => run.id === 'run-done').state, 'completed');
    assert.equal(restored.find(run => run.id === 'run-done').effort, 'low');
    assert.equal(restored.find(run => run.id === 'run-live').state, 'interrupted');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
