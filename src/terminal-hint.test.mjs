import assert from 'node:assert/strict';
import test from 'node:test';

import { agentCommandRows, createTerminalHint, isStartedCommand } from './terminal-hint.js';

const running = { id: 'a', role: 'tool', command: 'npm test', status: 'running', cwd: 'C:\\p' };

test('only a command or background process that is still starting or running counts as started', () => {
  assert.equal(isStartedCommand(running), true);
  assert.equal(isStartedCommand({ ...running, status: 'Background process started' }), true);
  assert.equal(isStartedCommand({ ...running, status: 'completed' }), false);
  assert.equal(isStartedCommand({ id: 'b', role: 'tool', persistent: true, status: 'running' }), true);
  assert.equal(isStartedCommand({ id: 'c', role: 'tool', text: 'Read file', status: 'running' }), false);
  assert.equal(isStartedCommand({ role: 'assistant', command: 'x', status: 'running' }), false);
});

function hint({ docked = false, stored = 0 } = {}) {
  let count = stored;
  let shown = 0;
  const api = createTerminalHint({
    count: () => count,
    save: (next) => {
      count = next;
    },
    isDocked: () => docked,
    show: () => {
      shown += 1;
    },
  });
  return { api, shown: () => shown, count: () => count };
}

test('the hint appears for the first two commands only, once each', () => {
  const h = hint();
  h.api.note(running);
  h.api.note(running);
  assert.equal(h.shown(), 1, 'the same command is not counted twice');
  h.api.note({ ...running, id: 'b' });
  h.api.note({ ...running, id: 'c' });
  assert.equal(h.shown(), 2);
  assert.equal(h.count(), 2);
});

test('it stays quiet when the Terminal pane is already open, and across restarts once shown twice', () => {
  const docked = hint({ docked: true });
  docked.api.note(running);
  assert.equal(docked.shown(), 0);
  assert.equal(docked.count(), 0, 'a command seen with the pane open does not use up a hint');
  const done = hint({ stored: 2 });
  done.api.note(running);
  assert.equal(done.shown(), 0);
});

test('finished commands never trigger it', () => {
  const h = hint();
  h.api.note({ ...running, status: 'completed' });
  assert.equal(h.shown(), 0);
});

test('agent commands become read-only terminal rows, oldest first', () => {
  const rows = agentCommandRows([
    { id: 'u', role: 'user', text: 'hi' },
    {
      id: 'activity:1',
      role: 'tool',
      command: 'npm test\nsecond line',
      status: 'completed',
      exitCode: 0,
      cwd: 'C:\\p',
      output: 'ok',
    },
    { id: 'x', role: 'tool', text: 'Read file', status: 'completed' },
    { id: 'activity:2', role: 'tool', command: 'node server.js', status: 'running', persistent: true },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.id, row.command, row.status, row.exitCode]),
    [
      ['agent-activity:1', 'npm test', 'done', 0],
      ['agent-activity:2', 'node server.js', 'running', null],
    ],
  );
  assert.equal(rows[0].output, 'ok');
  assert.equal(agentCommandRows(undefined).length, 0);
});

test('a non-zero exit is shown as failed', () => {
  const [row] = agentCommandRows([{ id: 'f', role: 'tool', command: 'npm run lint', status: 'failed', exitCode: 1 }]);
  assert.equal(row.status, 'failed');
});
