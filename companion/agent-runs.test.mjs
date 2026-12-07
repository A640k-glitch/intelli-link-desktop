import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { listRuns, listTeams, startTeam } from './agent-runs.mjs';

test('a team in a non-Git folder is rejected before any member starts', async () => {
  const teamsBefore = listTeams().length;
  const runsBefore = listRuns().length;
  const cwd = await mkdtemp(join(tmpdir(), 'il-team-non-git-'));
  let rpcCalls = 0;

  try {
    await assert.rejects(startTeam({
      goal: 'Read-only inspection of the Sessions navigation and activity rendering.',
      cwd,
      workers: [
        'Inspect src/app.js; report Sessions navigation and scroll order. No edits or commands.',
        'Inspect src/style.css; report Sessions hierarchy and tooltip selectors. No edits or commands.'
      ]
    }, async () => { rpcCalls += 1; }, ''), /Git project folder/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }

  assert.equal(rpcCalls, 0);
  assert.equal(listTeams().length, teamsBefore);
  assert.equal(listRuns().length, runsBefore);
});
