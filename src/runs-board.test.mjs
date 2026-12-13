import assert from 'node:assert/strict';
import test from 'node:test';
import {
  runActiveSnippet,
  runDurationLabel,
  runGroup,
  runMatchesFilter,
  runStateLabel,
  runStats,
  runSteps,
  runsEmptyCopy,
  runTimeLabel,
} from './runs-board.js';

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
  for (const state of ['interrupted', 'cancelled', 'stopped', 'canceled']) assert.equal(runGroup({ state }), 'stopped');
  assert.equal(runGroup({ state: 'working', pendingApproval: true }), 'attention');
  assert.equal(runGroup({ state: 'disconnected' }), 'unknown');
  assert.equal(
    runStats(
      [
        { state: 'completed', startedAt: at(32), completedAt: at(2) },
        { state: 'cancelled', startedAt: at(1) },
        { state: 'unknown', startedAt: at(0) },
      ],
      now,
    ).doneToday,
    1,
  );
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

test('the filter separates waiting runs from running and finished ones', () => {
  const runs = ['working', 'blocked', 'completed', 'failed'].map((state) => ({ state }));
  const kept = (filter) => runs.filter((run) => runMatchesFilter(run, filter)).map((run) => run.state);
  assert.deepEqual(kept('all'), ['working', 'blocked', 'completed', 'failed']);
  assert.deepEqual(kept('running'), ['working']);
  assert.deepEqual(kept('attention'), ['blocked']);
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

test('run notices track approval, completion and acknowledgement without replays', async () => {
  const { runNotices } = await import('./runs-board.js');
  const live = { id: 'a', state: 'working' };
  const done = { id: 'a', state: 'completed' };
  const waiting = { ...live, pendingApproval: true };
  assert.equal(runNotices(null, [done]).unread, 0);
  const started = runNotices(null, [live]);
  const asked = runNotices(started.entries, [waiting]);
  assert.equal(asked.attention, 1);
  assert.deepEqual(asked.events, ['attention']);
  assert.deepEqual(runNotices(asked.entries, [waiting]).events, []);
  const finished = runNotices(asked.entries, [done]);
  assert.equal(finished.unread, 1);
  assert.equal(runNotices(finished.entries, [done], true).unread, 0);
  assert.equal(runNotices(finished.entries, []).unread, 0);
});

test('every run filter explains its own empty state', () => {
  const filters = ['all', 'running', 'attention', 'stopped', 'done', 'failed'];
  const copies = filters.map((filter) => runsEmptyCopy(filter));
  for (const copy of copies) {
    assert.ok(copy.title && copy.body);
  }
  assert.equal(new Set(copies.map((copy) => copy.title)).size, filters.length);
  assert.equal(new Set(copies.map((copy) => copy.body)).size, filters.length);
  assert.deepEqual(runsEmptyCopy('unknown'), runsEmptyCopy('all'));
  assert.match(runsEmptyCopy('attention').title, /input/i);
});

test('queued runs count as running and every run state produces a crisp label, duration and snippet', () => {
  assert.equal(runGroup({ state: 'queued' }), 'running');
  assert.equal(runStateLabel({ state: 'queued' }), 'Queued');
  assert.equal(runStateLabel({ state: 'starting' }), 'Starting');
  assert.equal(runStateLabel({ state: 'working' }), 'Running');
  assert.equal(runStateLabel({ state: 'blocked' }), 'Needs input');
  assert.equal(runStateLabel({ state: 'completed' }), 'Done');
  assert.equal(runStateLabel({ state: 'interrupted' }), 'Stopped');
  assert.equal(runStateLabel({ state: 'failed' }), 'Failed');

  const ms = now.getTime();
  assert.equal(
    runDurationLabel(
      { state: 'completed', startedAt: new Date(ms - 125_000).toISOString(), completedAt: new Date(ms).toISOString() },
      ms,
    ),
    '2m 05s',
  );
  assert.equal(runDurationLabel({ state: 'working', startedAt: new Date(ms - 42_000).toISOString() }, ms), '42s');
  assert.equal(
    runActiveSnippet({ state: 'working', commands: [{ command: 'npm test', status: 'inProgress' }] }),
    'npm test',
  );
  assert.equal(runActiveSnippet({ state: 'failed', error: 'Exit code 1\nstack trace' }), 'Exit code 1');
  assert.equal(
    runActiveSnippet({ state: 'completed', answer: 'All checks passed cleanly.\nMore details' }),
    'All checks passed cleanly.',
  );
  assert.equal(runActiveSnippet({ state: 'working', pendingApproval: true }), 'Approval requested');
});
