import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isOpenCodeSessionId, isUuid } from './session-ids.mjs';

test('isUuid accepts 36-character hex ids and rejects everything else', () => {
  assert.equal(isUuid('005c8966-ebbc-4cc0-ad67-25de2cfe07ae'), true);
  assert.equal(isUuid('005C8966-EBBC-4CC0-AD67-25DE2CFE07AE'), true);
  for (const bad of [
    '',
    'abc',
    'ses_abc',
    '../../etc/passwd',
    undefined,
    null,
    5,
    '005c8966-ebbc-4cc0-ad67-25de2cfe07aeX',
  ]) {
    assert.equal(isUuid(bad), false);
  }
});

test('isOpenCodeSessionId accepts ses_ ids made of safe characters only', () => {
  assert.equal(isOpenCodeSessionId('ses_abc-DEF_123'), true);
  for (const bad of ['ses_', 'abc', 'ses_a/b', 'ses_a b', '', undefined]) assert.equal(isOpenCodeSessionId(bad), false);
});
