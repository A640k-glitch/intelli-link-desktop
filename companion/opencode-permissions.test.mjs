import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openCodePermissions } from './opencode-permissions.mjs';

const asked = (over = {}) => ({
  id: 'per_1',
  sessionID: 'chat1',
  action: 'bash',
  resources: ['npm test'],
  save: ['npm *'],
  message: 'Run tests',
  ...over,
});

function setup({ attached = (id) => id === 'chat1', list = [] } = {}) {
  const calls = [];
  const emitted = [];
  const bridge = openCodePermissions(
    async (path, options) => {
      if (!options) return { data: list };
      calls.push([path, options.method, JSON.parse(options.body)]);
    },
    attached,
    (name, data) => emitted.push([name, data]),
  );
  return { bridge, calls, emitted };
}

test('a permission.asked event for an attached chat becomes one shared approval', () => {
  const { bridge, emitted } = setup();
  bridge.event({ type: 'permission.asked', data: asked() });
  bridge.event({ type: 'permission.asked', data: asked() });
  const [pending] = bridge.list();
  assert.equal(bridge.list().length, 1);
  assert.equal(pending.id, 'opencode-permission:chat1:per_1');
  assert.equal(pending.method, 'opencode/permission');
  assert.equal(pending.kind, 'command');
  assert.deepEqual(pending.params, {
    provider: 'opencode',
    threadId: 'chat1',
    tool: 'bash',
    command: 'npm test',
    description: 'Run tests',
  });
  assert.equal(emitted[0][0], 'approval');
});

test('requests from sessions this companion does not own are ignored', () => {
  const { bridge } = setup();
  bridge.event({ type: 'permission.asked', data: asked({ sessionID: 'other' }) });
  assert.equal(bridge.list().length, 0);
});

test('Allow once, Allow for session and Deny map to once, always and reject', async () => {
  for (const [decision, expected] of [
    ['accept', 'once'],
    ['session', 'always'],
    ['deny', 'reject'],
    ['cancel', 'reject'],
  ]) {
    const { bridge, calls } = setup();
    bridge.event({ type: 'permission.asked', data: asked() });
    await bridge.resolve('opencode-permission:chat1:per_1', { decision });
    assert.deepEqual(calls, [['/api/session/chat1/permission/per_1/reply', 'POST', { decision: expected }]]);
    assert.equal(bridge.list().length, 0);
  }
});

test('permission.replied from OpenCode closes the card', () => {
  const { bridge, emitted } = setup();
  bridge.event({ type: 'permission.asked', data: asked() });
  bridge.event({ type: 'permission.replied', data: { sessionID: 'chat1', requestID: 'per_1', reply: 'once' } });
  assert.equal(bridge.list().length, 0);
  assert.deepEqual(emitted.at(-1), ['approval-closed', { id: 'opencode-permission:chat1:per_1' }]);
});

test('recover adopts pending requests and drops ones OpenCode no longer lists', async () => {
  const { bridge } = setup({ list: [asked()] });
  await bridge.recover();
  assert.equal(bridge.list().length, 1);
  const none = setup({ list: [] });
  none.bridge.event({ type: 'permission.asked', data: asked() });
  await none.bridge.recover('chat1');
  assert.equal(none.bridge.list().length, 0);
});

test('answering twice, or an unknown id, is refused', async () => {
  const { bridge } = setup();
  await assert.rejects(bridge.resolve('opencode-permission:chat1:nope', { decision: 'accept' }), /already/i);
});

test('a failed reply keeps the card only if OpenCode still lists the request', async () => {
  const bridge = openCodePermissions(
    async (_path, options) => {
      if (!options) return { data: [asked()] };
      throw new Error('boom');
    },
    () => true,
    () => {},
  );
  bridge.event({ type: 'permission.asked', data: asked() });
  await assert.rejects(bridge.resolve('opencode-permission:chat1:per_1', { decision: 'accept' }), /boom/);
  assert.equal(bridge.list().length, 1);
});

test('auto mode answers a request once, without showing a card', async () => {
  const calls = [];
  const emitted = [];
  const bridge = openCodePermissions(
    async (path, options) => {
      if (options) calls.push([path, JSON.parse(options.body)]);
    },
    (id) => id === 'chat1',
    (name, data) => emitted.push([name, data]),
    () => 'auto',
  );
  bridge.event({ type: 'permission.asked', data: asked() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [['/api/session/chat1/permission/per_1/reply', { decision: 'once' }]]);
  assert.deepEqual(emitted, []);
  assert.deepEqual(bridge.list(), []);
});

test('auto mode falls back to the card when the reply fails', async () => {
  const emitted = [];
  const bridge = openCodePermissions(
    async (_path, options) => {
      if (options) throw Error('offline');
    },
    () => true,
    (name, data) => emitted.push([name, data]),
    () => 'auto',
  );
  bridge.event({ type: 'permission.asked', data: asked() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(emitted.length, 1);
  assert.equal(bridge.list().length, 1);
});

test('auto mode only answers for sessions this app drove; others still ask', async () => {
  const calls = [];
  const emitted = [];
  const bridge = openCodePermissions(
    async (path, init) => {
      calls.push([path, init?.body]);
      return {};
    },
    () => true,
    (type) => emitted.push(type),
    () => 'auto',
    (id) => id === 'driven',
  );
  bridge.event({
    type: 'permission.asked',
    data: { id: 'p1', sessionID: 'viewed', action: 'bash', resources: 'not-an-array' },
  });
  bridge.event({
    type: 'permission.asked',
    data: { id: 'p2', sessionID: 'driven', action: 'bash', resources: ['ls'] },
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(emitted, ['approval']);
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /driven\/permission\/p2/);
});

test('a recover that listed a request before it was auto-approved does not add it back', async () => {
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  const calls = [];
  const emitted = [];
  const bridge = openCodePermissions(
    async (path) => {
      if (path === '/api/permission/request') {
        await gate;
        return { data: [{ id: 'p1', sessionID: 's' }] };
      }
      calls.push(path);
      return {};
    },
    () => true,
    (type) => emitted.push(type),
    () => 'auto',
  );
  const recovering = bridge.recover('s');
  bridge.event({ type: 'permission.asked', data: { id: 'p1', sessionID: 's', action: 'bash' } });
  await new Promise((r) => setTimeout(r, 5));
  release();
  await recovering;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls.length, 1);
  assert.deepEqual(emitted, []);
});
