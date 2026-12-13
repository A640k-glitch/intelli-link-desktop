import assert from 'node:assert/strict';
import test from 'node:test';
import { createTurnControl } from './turn-control.mjs';

test('OpenCode refuses an interrupt without a local success transition', async () => {
  const session = { provider: 'opencode', sessionId: 's', state: 'working' };
  const stop = createTurnControl({
    opencodeFetch: async () => ({ data: { interrupted: false } }),
    finishOpenCodeTurn: () => assert.fail(),
  });
  await assert.rejects(stop(session), /did not confirm/);
  assert.equal(session.state, 'working');
});
test('a delayed acknowledgement never settles the next turn', async () => {
  const session = { provider: 'opencode', sessionId: 's', state: 'working', executionId: '1' };
  const stop = createTurnControl({
    opencodeFetch: async () => {
      session.executionId = '2';
      return { data: { interrupted: true } };
    },
    finishOpenCodeTurn: () => assert.fail(),
  });
  await assert.rejects(stop(session), /changed/);
});
test('Claude requires the current cancellation handle, Codex requires the current turn', async () => {
  const handles = new WeakMap(),
    events = [];
  const stop = createTurnControl({ handles, rpc: async (method, params) => events.push([method, params]) });
  const session = { provider: 'claude', state: 'working' };
  await assert.rejects(stop(session), /original/);
  handles.set(session, () => {
    events.push('cancel');
    return true;
  });
  assert.equal((await stop(session)).requested, true);
  assert.equal(session.state, 'working');
  const codex = { provider: 'codex', state: 'working', threadId: 't' };
  await assert.rejects(stop(codex), /turn/);
  codex.turnId = 'abc';
  await stop(codex);
  assert.deepEqual(events, ['cancel', ['turn/interrupt', { threadId: 't', turnId: 'abc' }]]);
});

test('Antigravity stop uses the session WeakMap cancellation handle', async () => {
  const handles = new WeakMap();
  const events = [];
  const stop = createTurnControl({ handles });
  const session = { provider: 'antigravity', state: 'working', threadId: 't-agy' };
  await assert.rejects(stop(session), /Antigravity/);
  handles.set(session, () => {
    events.push('killed-agy');
    return true;
  });
  const result = await stop(session);
  assert.equal(result.requested, true);
  assert.deepEqual(events, ['killed-agy']);
});
