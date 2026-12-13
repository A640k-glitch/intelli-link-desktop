import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentsFor, connectionBusSignature } from './connection-map.js';

test('a map lists the agents its host names, in that order', () => {
  assert.deepEqual(
    agentsFor('claude, codex').map((agent) => agent.id),
    ['claude', 'codex'],
  );
});

test('unknown or repeated names are left out, and no list means Codex and Claude Code', () => {
  assert.deepEqual(
    agentsFor('codex,nope,codex,opencode').map((agent) => agent.id),
    ['codex', 'opencode'],
  );
  assert.deepEqual(
    agentsFor('').map((agent) => agent.id),
    ['codex', 'claude'],
  );
  assert.deepEqual(
    agentsFor(undefined).map((agent) => agent.id),
    ['codex', 'claude'],
  );
});

test('connectionBusSignature is stable for identical geometry and changes on box or state updates', () => {
  const base = {
    width: 640,
    height: 220,
    zoom: 1,
    highlight: '',
    hub: { left: 100, top: 80, right: 200, bottom: 140 },
    app: { left: 10, top: 80, right: 80, bottom: 140 },
    agents: [
      { id: 'codex', left: 320, top: 20, right: 500, bottom: 60, active: true, exhausted: false },
      { id: 'claude', left: 320, top: 80, right: 500, bottom: 120, active: false, exhausted: false },
    ],
  };
  const s1 = connectionBusSignature(base);
  const s2 = connectionBusSignature({ ...base, agents: base.agents.map((a) => ({ ...a })) });
  assert.equal(s1, s2);
  const moved = connectionBusSignature({
    ...base,
    agents: [{ ...base.agents[0], top: 24 }, base.agents[1]],
  });
  assert.notEqual(s1, moved);
  const toggled = connectionBusSignature({
    ...base,
    agents: [base.agents[0], { ...base.agents[1], active: true }],
  });
  assert.notEqual(s1, toggled);
});
