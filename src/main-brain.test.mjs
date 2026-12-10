import assert from 'node:assert/strict';
import test from 'node:test';
import { MAIN_BRAIN } from '../companion/agent-instructions.mjs';
import { DEFAULT_MAIN_BRAIN } from './main-brain.js';

test('the Main Brain shown offline is the one agents receive', () => {
  assert.equal(DEFAULT_MAIN_BRAIN, MAIN_BRAIN);
});
