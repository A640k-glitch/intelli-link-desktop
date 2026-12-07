import assert from 'node:assert/strict';
import test from 'node:test';

import { nextOccurrence } from './schedule-clock.mjs';

const daily = (overrides = {}) => ({
  cadenceKind: 'daily', timeOfDay: '08:00', daysOfWeek: [], timezone: 'Africa/Johannesburg',
  ...overrides,
});

test('daily wall-clock time resolves in the selected timezone', () => {
  const next = nextOccurrence(daily(), '2026-11-26T05:59:00.000Z');
  assert.equal(next.toISOString(), '2026-11-26T06:00:00.000Z');
});

test('weekly schedules select only configured local weekdays', () => {
  const next = nextOccurrence(daily({ cadenceKind: 'weekly', daysOfWeek: [1] }), '2026-11-26T00:00:00.000Z');
  assert.equal(next.toISOString(), '2026-11-30T06:00:00.000Z');
});

test('a nonexistent spring wall time resolves to the first valid local minute', () => {
  const next = nextOccurrence(daily({
    timeOfDay: '02:30', timezone: 'America/New_York',
  }), '2026-03-07T12:00:00.000Z');
  assert.equal(next.toISOString(), '2026-03-08T07:00:00.000Z');
});

test('an ambiguous autumn wall time resolves to its first occurrence', () => {
  const next = nextOccurrence(daily({
    timeOfDay: '01:30', timezone: 'America/New_York',
  }), '2026-11-01T00:00:00.000Z');
  assert.equal(next.toISOString(), '2026-11-01T05:30:00.000Z');
});
