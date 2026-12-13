import assert from 'node:assert/strict';
import test from 'node:test';

import { launchRun, onRunEvent } from './agent-runs.mjs';

test('scheduled Codex launch sends fixed read-only permissions despite interactive full mode', async () => {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'thread/start') return { thread: { id: 'scheduled-thread' }, model: 'gpt-5-codex' };
    return { turn: { id: 'scheduled-turn' } };
  };

  const run = await launchRun(
    {
      task: 'Report repository state without changes.',
      cwd: process.cwd(),
      permissionMode: 'full',
      unattendedPolicyVersion: 'codex-read-only-v1',
      model: 'gpt-5-codex',
      effort: 'medium',
    },
    rpc,
    'Interactive user instructions that must not be injected.',
  );

  const threadStart = calls.find((call) => call.method === 'thread/start').params;
  const turnStart = calls.find((call) => call.method === 'turn/start').params;
  assert.equal(threadStart.sandbox, 'read-only');
  assert.equal(threadStart.approvalPolicy, 'never');
  assert.doesNotMatch(threadStart.developerInstructions, /Interactive user instructions/);
  assert.deepEqual(turnStart.sandboxPolicy, { type: 'readOnly', networkAccess: false });
  assert.equal(run.policyVersion, 'codex-read-only-v1');
  onRunEvent('turn/completed', { threadId: run.threadId, turn: { status: 'completed' } });
});

test('unsupported unattended policy never reaches Codex', async () => {
  let calls = 0;
  await assert.rejects(
    launchRun(
      { task: 'Report.', cwd: process.cwd(), unattendedPolicyVersion: 'full-access' },
      async () => {
        calls += 1;
      },
      '',
    ),
    /unattended Codex policy is unavailable/,
  );
  assert.equal(calls, 0);
});

test('a full-access run never reaches Codex without per-run confirmation', async () => {
  let calls = 0;
  await assert.rejects(
    launchRun(
      { task: 'Refactor.', cwd: process.cwd(), permissionMode: 'full' },
      async () => {
        calls += 1;
      },
      '',
    ),
    /full computer access/i,
  );
  assert.equal(calls, 0);
});

test('a confirmed full-access run starts without the sandbox', async () => {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ method, params });
    if (method === 'thread/start') return { thread: { id: 'full-thread' }, model: 'gpt-5-codex' };
    return { turn: { id: 'full-turn' } };
  };
  const run = await launchRun(
    { task: 'Refactor.', cwd: process.cwd(), permissionMode: 'full', confirmedFullAccess: true },
    rpc,
    '',
  );
  assert.equal(calls.find((call) => call.method === 'thread/start').params.sandbox, 'danger-full-access');
  onRunEvent('turn/completed', { threadId: run.threadId, turn: { status: 'completed' } });
});

test('early Stop retries only the original turn until the provider can interrupt', async () => {
  const { interruptRun } = await import('./agent-runs.mjs');
  const run = await launchRun(
    { task: 'Early stop', cwd: process.cwd() },
    async (method) => (method === 'thread/start' ? { thread: { id: 'early' } } : { turn: { id: 'one' } }),
    '',
  );
  const calls = [];
  await interruptRun(run.id, async (method, params) => {
    calls.push([method, params.turnId]);
    if (calls.length === 1) throw Error('no active turn to interrupt');
  });
  assert.deepEqual(calls, [
    ['turn/interrupt', 'one'],
    ['turn/interrupt', 'one'],
  ]);
  let attempts = 0;
  await assert.rejects(
    interruptRun(run.id, async () => {
      attempts++;
      onRunEvent('turn/started', { threadId: 'early', turn: { id: 'two' } });
      throw Error('no active turn to interrupt');
    }),
    /no active turn/i,
  );
  assert.equal(attempts, 1);
  onRunEvent('turn/completed', { threadId: 'early', turn: { id: 'two', status: 'interrupted' } });
});
