import assert from 'node:assert/strict';
import test from 'node:test';
import { isLiveRun, paneIsWorking } from './work-state.js';

test('a run is live while it starts or works', () => {
  assert.equal(isLiveRun({ state: 'starting' }), true);
  assert.equal(isLiveRun({ state: 'working' }), true);
  assert.equal(isLiveRun({ state: 'done' }), false);
  assert.equal(isLiveRun(undefined), false);
});

test('a docked pane works while what it shows works', () => {
  const activeThreadIds = new Set(['t1']);
  assert.equal(paneIsWorking('runs', { liveRuns: 1 }), true);
  assert.equal(paneIsWorking('runs', { liveRuns: 0 }), false);
  assert.equal(paneIsWorking('sessions', { activeThreadIds }), true);
  assert.equal(paneIsWorking('sessions', { activeThreadIds: new Set() }), false);
  assert.equal(paneIsWorking('chat:t1', { activeThreadIds }), true);
  assert.equal(paneIsWorking('chat:t2', { activeThreadIds }), false);
  assert.equal(paneIsWorking('terminal', { liveRuns: 3, activeThreadIds }), false);
});

test('a chat is working while it starts, runs or responds, whatever the casing', async () => {
  const { isChatWorking } = await import('./work-state.js');
  for (const state of ['working', 'Responding', 'RUNNING', 'starting']) assert.equal(isChatWorking({ state }), true);
  for (const state of ['idle', 'completed', 'failed', '', undefined]) assert.equal(isChatWorking({ state }), false);
  assert.equal(isChatWorking(null), false);
});
