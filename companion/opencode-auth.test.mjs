import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opencodeAuthHeader } from './opencode-auth.mjs';

test('the OpenCode service uses Basic auth with the fixed user name', () => {
  assert.equal(opencodeAuthHeader('secret'), `Basic ${Buffer.from('opencode:secret').toString('base64')}`);
});
