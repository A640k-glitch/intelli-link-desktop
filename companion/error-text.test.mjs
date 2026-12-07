import assert from 'node:assert/strict';
import test from 'node:test';

import { readableError } from './error-text.mjs';

test('a provider error wrapped in JSON reads as its message', () => {
  assert.equal(readableError('unexpected status 429 Too Many Requests: {"error":{"message":"You exceeded your usage limit.","type":"usage_limit_reached"}}'),
    'You exceeded your usage limit. (429 Too Many Requests)');
  assert.equal(readableError('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'), 'Overloaded');
  assert.equal(readableError('{"detail":"Not signed in"}'), 'Not signed in');
});

test('plain messages pass through and unreadable JSON is not shown raw', () => {
  assert.equal(readableError('Codex app-server exited'), 'Codex app-server exited');
  assert.equal(readableError('{"code":-32000,"data":{}}'), 'The agent reported an error (code -32000).');
  assert.equal(readableError('{broken'), '{broken');
});

test('an HTML page parsed as JSON explains the wrong address instead of the parser error', () => {
  assert.match(readableError(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`), /answered with a web page/);
});
