import assert from 'node:assert/strict';
import test from 'node:test';
import { commandElapsed, formatElapsed } from './elapsed.js';

test('formatElapsed shows seconds, then minutes, then hours', () => {
  assert.equal(formatElapsed(0), '0s');
  assert.equal(formatElapsed(999), '0s');
  assert.equal(formatElapsed(8_400), '8s');
  assert.equal(formatElapsed(51_000), '51s');
  assert.equal(formatElapsed(136_000), '2m 16s');
  assert.equal(formatElapsed(120_000), '2m 0s');
  assert.equal(formatElapsed(7_161_000), '1h 59m 21s');
});

test('formatElapsed tolerates a bad or negative span', () => {
  assert.equal(formatElapsed(-5), '0s');
  assert.equal(formatElapsed(Number.NaN), '');
  assert.equal(formatElapsed(undefined), '');
});

test('commandElapsed counts live for a running command and stops at endedAt otherwise', () => {
  assert.equal(commandElapsed({ status: 'running', startedAt: 1_000, endedAt: null }, 9_500), '8s');
  assert.equal(commandElapsed({ status: 'done', startedAt: 1_000, endedAt: 52_000 }, 99_000), '51s');
  assert.equal(commandElapsed({ status: 'stopped', startedAt: 1_000, endedAt: null }, 99_000), '');
  assert.equal(commandElapsed({ status: 'done' }, 99_000), '');
});
