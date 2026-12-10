import test from 'node:test';
import assert from 'node:assert/strict';
import { codexLoginRecheckDelay } from './codex-login.js';

const TIMEOUT = 8 * 60 * 1000;

test('a fresh sign-in is re-checked once a minute, not sooner', () => {
  assert.equal(codexLoginRecheckDelay(0, 0, TIMEOUT), 60_000);
});

test('the last re-check lands when the sign-in expires, not up to a minute after', () => {
  assert.equal(codexLoginRecheckDelay(0, TIMEOUT - 15_000, TIMEOUT), 15_000);
  assert.equal(codexLoginRecheckDelay(0, TIMEOUT + 5_000, TIMEOUT), 0);
});
