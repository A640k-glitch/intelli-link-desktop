import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeAge } from './change-age.js';

const now = Date.UTC(2026, 11, 11, 18, 0, 0);

test('a change time reads as a short age: now, minutes, hours, days, then the date', () => {
  assert.equal(changeAge(now - 20_000, now), 'now');
  assert.equal(changeAge(now - 4 * 60_000, now), '4m');
  assert.equal(changeAge(now - 3 * 3_600_000, now), '3h');
  assert.equal(changeAge(now - 2 * 86_400_000, now), '2d');
  assert.match(changeAge(now - 40 * 86_400_000, now), /^[A-Z][a-z]{2} \d{1,2}$/);
});

test('no time (a deleted file) gives no age', () => {
  assert.equal(changeAge(null, now), '');
  assert.equal(changeAge(0, now), '');
});

test('the phrase for a tooltip or header reads naturally', async () => {
  const { changedPhrase } = await import('./change-age.js');
  assert.equal(changedPhrase(now - 20_000, now), 'Changed just now');
  assert.equal(changedPhrase(now - 3 * 3_600_000, now), 'Changed 3h ago');
  assert.match(changedPhrase(now - 40 * 86_400_000, now), /^Changed [A-Z][a-z]{2} \d{1,2}$/);
  assert.equal(changedPhrase(null, now), '');
});
