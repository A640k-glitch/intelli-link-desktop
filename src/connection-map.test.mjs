import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentsFor } from './connection-map.js';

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
