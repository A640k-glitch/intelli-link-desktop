import test from 'node:test';
import assert from 'node:assert/strict';
import { runGroup, runStats, runMatchesFilter, runTimeLabel, runSteps } from './runs-board.js';

const now = new Date(2026, 11, 6, 15, 0, 0);
const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * 3600_000).toISOString();

test('run states fall into running, needs input, done and failed', () => {
  assert.equal(runGroup({ state: 'starting' }), 'running');
  assert.equal(runGroup({ state: 'working' }), 'running');
  assert.equal(runGroup({ state: 'responding' }), 'running');
  assert.equal(runGroup({ state: 'inProgress' }), 'running');
  assert.equal(runGroup({ state: 'blocked' }), 'attention');
  assert.equal(runGroup({ state: 'completed', pendingApproval: true }), 'attention');
  assert.equal(runGroup({ state: 'failed' }), 'failed');
  assert.equal(runGroup({ state: 'completed' }), 'done');
  assert.equal(runGroup({ state: 'interrupted' }), 'done');
});

test('the stat tiles count running, needs input, done today and failed', () => {
  const runs = [
    { state: 'working', startedAt: at(1) },
    { state: 'starting', startedAt: at(0) },
    { state: 'blocked', startedAt: at(2) },
    { state: 'completed', startedAt: at(3) },
    { state: 'completed', startedAt: at(30) },
    { state: 'failed', startedAt: at(40) },
  ];
  assert.deepEqual(runStats(runs, now), { running: 2, attention: 1, doneToday: 1, failed: 1 });
  assert.deepEqual(runStats([], now), { running: 0, attention: 0, doneToday: 0, failed: 0 });
});

test('the filter keeps waiting runs under Running and splits finished ones', () => {
  const runs = ['working', 'blocked', 'completed', 'failed'].map((state) => ({ state }));
  const kept = (filter) => runs.filter((run) => runMatchesFilter(run, filter)).map((run) => run.state);
  assert.deepEqual(kept('all'), ['working', 'blocked', 'completed', 'failed']);
  assert.deepEqual(kept('running'), ['working', 'blocked']);
  assert.deepEqual(kept('done'), ['completed']);
  assert.deepEqual(kept('failed'), ['failed']);
});

test('active runs show elapsed time; finished runs show how long ago they started', () => {
  const ms = now.getTime();
  assert.equal(runTimeLabel({ state: 'working', startedAt: new Date(ms - 252_000).toISOString() }, ms), '4m 12s');
  assert.equal(runTimeLabel({ state: 'working', startedAt: new Date(ms - 9_000).toISOString() }, ms), '9s');
  assert.equal(runTimeLabel({ state: 'working', startedAt: new Date(ms - 3_900_000).toISOString() }, ms), '1h 5m');
  assert.equal(runTimeLabel({ state: 'completed', startedAt: new Date(ms - 7_200_000).toISOString() }, ms), '2h ago');
  assert.equal(runTimeLabel({ state: 'completed', startedAt: 'garbage' }, ms), '');
});

test('commands become steps marked done, failed or running', () => {
  const steps = runSteps({
    commands: [
      { command: 'npm test', exitCode: 0 },
      { command: 'npm run lint', exitCode: 2 },
      { command: 'git status', status: 'inProgress' },
      { command: '  ', status: 'completed' },
    ],
  });
  assert.deepEqual(steps, [
    { text: 'npm test', state: 'done' },
    { text: 'npm run lint', state: 'failed' },
    { text: 'git status', state: 'running' },
    { text: 'Command', state: 'done' },
  ]);
  assert.deepEqual(runSteps({}), []);
});

test('the list groups runs as Active, Today and Earlier', async () => {
  const { runListGroups } = await import('./runs-board.js');
  const runs = [
    { id: 'a', state: 'working', startedAt: at(1) },
    { id: 'b', state: 'blocked', startedAt: at(50) },
    { id: 'c', state: 'completed', startedAt: at(2) },
    { id: 'd', state: 'failed', startedAt: at(30) },
  ];
  assert.deepEqual(
    runListGroups(runs, now).map((group) => [group.label, group.runs.map((run) => run.id)]),
    [
      ['Active', ['a', 'b']],
      ['Today', ['c']],
      ['Earlier', ['d']],
    ],
  );
  assert.deepEqual(runListGroups([], now), []);
});

test('the detail shows the chosen run, else the first active, else the newest', async () => {
  const { pickSelectedRun } = await import('./runs-board.js');
  const runs = [
    { id: 'x', state: 'completed' },
    { id: 'y', state: 'working' },
  ];
  assert.equal(pickSelectedRun(runs, 'x'), 'x');
  assert.equal(pickSelectedRun(runs, 'gone'), 'y');
  assert.equal(pickSelectedRun([{ id: 'z', state: 'failed' }], ''), 'z');
  assert.equal(pickSelectedRun([], 'x'), '');
});

test('a continued run ranks by its new activity, and active runs stay above newer finished work', async () => {
  const { orderRunsByActivity, runListGroups } = await import('./runs-board.js');
  const runs = [
    { id: 'finished', state: 'completed', startedAt: at(0) },
    { id: 'recent', state: 'working', startedAt: at(8) },
    { id: 'continued', state: 'responding', startedAt: at(72), lastActivityAt: at(1) },
  ];
  assert.deepEqual(
    runListGroups(orderRunsByActivity(runs), now).flatMap((group) => group.runs.map((run) => run.id)),
    ['continued', 'recent', 'finished'],
  );
});
