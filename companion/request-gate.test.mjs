import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequestGate } from './request-gate.mjs';

const token = 'a'.repeat(64);
const gate = (options = {}) => createRequestGate({ token, port: 4174, ...options });
const request = (overrides = {}) => ({
  method: 'GET',
  pathname: '/threads',
  host: '127.0.0.1:4174',
  origin: undefined,
  token: undefined,
  ...overrides,
});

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
    assert.deepEqual(gate({ devPairing: true }).check(request({ pathname, fetchSite: 'same-origin' })), {
      allow: true,
    });
  }
});

test('development pairing with no Origin needs a browser that says the request is its own (A1)', () => {
  const dev = gate({ devPairing: true });
  for (const fetchSite of ['same-origin', 'none']) {
    assert.deepEqual(dev.check(request({ pathname: '/pair-token', fetchSite })), { allow: true }, fetchSite);
  }
  // curl and other programs send no Sec-Fetch-Site; a cross-site or same-site page is not the companion's own.
  for (const fetchSite of [undefined, '', 'cross-site', 'same-site']) {
    assert.deepEqual(
      dev.check(request({ pathname: '/pair-token', fetchSite })),
      { allow: false, status: 403 },
      String(fetchSite),
    );
  }
});

test('development pairing hands the token only to the preview page and the companion itself (S3)', () => {
  const dev = gate({ devPairing: true });
  for (const origin of ['http://127.0.0.1:8899', 'http://localhost:8899', 'http://127.0.0.1:4174']) {
    assert.deepEqual(dev.check(request({ pathname: '/pair-token', origin })), { allow: true }, String(origin));
  }
  for (const origin of [
    'http://localhost:3000',
    'http://127.0.0.1:5173',
    'http://app.localhost:8899',
    'https://localhost:8899',
    'tauri://localhost',
  ]) {
    assert.deepEqual(dev.check(request({ pathname: '/pair-token', origin })), { allow: false, status: 403 }, origin);
  }
  assert.deepEqual(
    gate({ devPairing: true, previewPort: 9000 }).check(
      request({ pathname: '/token', origin: 'http://localhost:9000' }),
    ),
    {
      allow: true,
    },
  );
});
