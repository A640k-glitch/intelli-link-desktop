import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequestGate } from './request-gate.mjs';

const token = 'a'.repeat(64);
const gate = (options = {}) => createRequestGate({ token, port: 4174, ...options });
const request = (overrides = {}) => ({ method: 'GET', pathname: '/threads', host: '127.0.0.1:4174', origin: undefined, token: undefined, ...overrides });

test('a loopback request without the token is rejected', () => {
  assert.deepEqual(gate().check(request()), { allow: false, status: 401 });
});

test('a request with the session token is allowed', () => {
  assert.deepEqual(gate().check(request({ token })), { allow: true });
});

test('a request from a trusted local origin still needs the token', () => {
  assert.deepEqual(gate().check(request({ origin: 'http://127.0.0.1:8899' })), { allow: false, status: 401 });
  assert.deepEqual(gate().check(request({ origin: 'http://127.0.0.1:8899', token })), { allow: true });
});

test('a foreign web origin is refused even with the token', () => {
  assert.deepEqual(gate().check(request({ origin: 'https://evil.example', token })), { allow: false, status: 403 });
});

test('a rebinding host name is refused even with the token', () => {
  assert.deepEqual(gate().check(request({ host: 'evil.example:4174', token })), { allow: false, status: 403 });
});

test('health stays public', () => {
  assert.deepEqual(gate().check(request({ pathname: '/health' })), { allow: true });
});

test('the token is not handed out unless development pairing is on', () => {
  for (const pathname of ['/pair-token', '/token', '/pair']) {
    assert.deepEqual(gate().check(request({ pathname })), { allow: false, status: 404 });
    assert.deepEqual(gate({ devPairing: true }).check(request({ pathname })), { allow: true });
  }
});
