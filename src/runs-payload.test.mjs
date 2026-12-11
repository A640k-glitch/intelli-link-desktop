import assert from 'node:assert/strict';
import test from 'node:test';
import { historyOf, runsOf, scheduleState } from './runs-payload.js';

test('a well-formed schedules reply passes through', () => {
  const item = { id: 's1', title: 'Nightly', cadenceKind: 'weekly', daysOfWeek: [1, 3] };
  const state = scheduleState({
    schedules: [item],
    paused: true,
    available: true,
    policyVerified: true,
    uptimeOnly: true,
  });
  assert.deepEqual(state, { schedules: [item], paused: true, available: true, policyVerified: true, uptimeOnly: true });
});

test('a schedules reply of another shape reads as no schedules and scheduling off', () => {
  for (const reply of [{ data: [] }, {}, null, { schedules: 'x' }]) {
    assert.deepEqual(scheduleState(reply), {
      schedules: [],
      paused: false,
      available: false,
      policyVerified: false,
      uptimeOnly: true,
    });
  }
});

test('schedule entries that are not records are dropped, and weekly days default to none', () => {
  const { schedules } = scheduleState({ schedules: [null, 'x', { id: 's2', cadenceKind: 'weekly' }] });
  assert.deepEqual(schedules, [{ id: 's2', cadenceKind: 'weekly', daysOfWeek: [] }]);
});

test('a runs reply without a runs list reads as no runs', () => {
  const run = { id: 'r1' };
  assert.deepEqual(runsOf({ runs: [run, null] }), [run]);
  for (const reply of [{ data: [] }, {}, null, { runs: {} }]) assert.deepEqual(runsOf(reply), []);
});

test('a schedule history reply keeps only record entries', () => {
  const entry = { dueAt: '2026-12-11T00:00:00Z', state: 'completed' };
  assert.deepEqual(historyOf({ history: [entry, null, 'x'] }), [entry]);
  for (const reply of [{}, null, { history: {} }]) assert.deepEqual(historyOf(reply), []);
});
