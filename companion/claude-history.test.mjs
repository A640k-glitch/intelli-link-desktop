import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { listClaudeThreads, readClaudeTranscript } from './claude-history.mjs';

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'intelli-link-claude-'));
  const folder = join(home, '.claude', 'projects', 'C--work-project');
  await mkdir(folder, { recursive: true });
  const sessionId = '2f6786ba-1958-48d1-9792-d193ac5f89d9';
  const lines = [
    { type: 'queue-operation', operation: 'enqueue', sessionId, content: 'say hi' },
    {
      type: 'user',
      isSidechain: false,
      uuid: 'user-1',
      timestamp: '2026-11-19T06:48:07.154Z',
      cwd: 'C:\\work\\project',
      sessionId,
      message: { role: 'user', content: 'Fix the failing test in the parser' },
    },
    {
      type: 'user',
      isSidechain: true,
      uuid: 'side-1',
      timestamp: '2026-11-19T06:48:08.000Z',
      cwd: 'C:\\work\\project',
      sessionId,
      message: { role: 'user', content: 'Subagent sidechain prompt' },
    },
    {
      type: 'assistant',
      isSidechain: false,
      uuid: 'assistant-1',
      timestamp: '2026-11-19T06:48:09.000Z',
      cwd: 'C:\\work\\project',
      sessionId,
      message: {
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [{ type: 'text', text: 'I found the failing assertion.' }],
      },
    },
    {
      type: 'assistant',
      isSidechain: false,
      uuid: 'assistant-2',
      timestamp: '2026-11-19T06:48:10.000Z',
      cwd: 'C:\\work\\project',
      sessionId,
      message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: { path: 'parser.js' } }] },
    },
  ];
  await writeFile(join(folder, `${sessionId}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n'), 'utf8');
  return { home, sessionId };
}

test('Claude Code sessions are listed with their folder, title, and model', async () => {
  const { home, sessionId } = await fixture();
  try {
    const threads = await listClaudeThreads({ home });
    assert.equal(threads.length, 1);
    assert.equal(threads[0].id, sessionId);
    assert.equal(threads[0].provider, 'claude');
    assert.equal(threads[0].name, 'Fix the failing test in the parser');
    assert.equal(threads[0].cwd, 'C:\\work\\project');
    assert.equal(threads[0].model, 'claude-sonnet-4-5');
    assert.equal(threads[0].createdAt, '2026-11-19T06:48:07.154Z');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('Claude transcripts show user and assistant text but skip sidechains and tool-only turns', async () => {
  const { home, sessionId } = await fixture();
  try {
    const transcript = await readClaudeTranscript({ home, sessionId });
    assert.deepEqual(
      transcript.messages.map((message) => [message.role, message.text]),
      [
        ['user', 'Fix the failing test in the parser'],
        ['assistant', 'I found the failing assertion.'],
      ],
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a missing Claude projects folder is an empty history, not an error', async () => {
  const home = await mkdtemp(join(tmpdir(), 'intelli-link-claude-empty-'));
  try {
    assert.deepEqual(await listClaudeThreads({ home }), []);
    assert.equal(await readClaudeTranscript({ home, sessionId: 'missing' }), null);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('listing a huge transcript stops looking for the model once the title is known', async () => {
  const home = await mkdtemp(join(tmpdir(), 'intelli-link-claude-'));
  const folder = join(home, '.claude', 'projects', 'C--work-huge');
  await mkdir(folder, { recursive: true });
  const sessionId = '99999999-8888-7777-6666-555555555555';
  const user = {
    type: 'user',
    isSidechain: false,
    uuid: 'u1',
    timestamp: '2026-11-19T06:48:07.154Z',
    cwd: 'C:\\work\\huge',
    sessionId,
    message: { role: 'user', content: 'Plan the release' },
  };
  const attachment = JSON.stringify({ type: 'attachment', sessionId, text: 'x'.repeat(200_000) });
  const assistant = {
    type: 'assistant',
    isSidechain: false,
    uuid: 'a1',
    sessionId,
    message: { role: 'assistant', model: 'claude-late', content: [{ type: 'text', text: 'ok' }] },
  };
  const lines = [JSON.stringify(user), ...Array.from({ length: 20 }, () => attachment), JSON.stringify(assistant)];
  await writeFile(join(folder, `${sessionId}.jsonl`), lines.join('\n'));
  const near = [JSON.stringify(user), JSON.stringify(assistant)];
  const nearId = '11111111-8888-7777-6666-555555555555';
  await writeFile(join(folder, `${nearId}.jsonl`), near.join('\n').replaceAll(sessionId, nearId));
  try {
    const threads = await listClaudeThreads({ home });
    const huge = threads.find((thread) => thread.sessionId === sessionId);
    assert.equal(huge.name, 'Plan the release');
    assert.equal(huge.model, null);
    assert.equal(threads.find((thread) => thread.sessionId === nearId).model, 'claude-late');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
