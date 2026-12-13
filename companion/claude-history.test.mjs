import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { claudeUsageEntries, listClaudeThreads, readClaudeImage, readClaudeTranscript } from './claude-history.mjs';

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

test('Claude transcripts show user, assistant, and structured tool actions while skipping sidechains', async () => {
  const { home, sessionId } = await fixture();
  try {
    const transcript = await readClaudeTranscript({ home, sessionId });
    assert.deepEqual(
      transcript.messages.map((message) => [message.role, message.text]),
      [
        ['user', 'Fix the failing test in the parser'],
        ['assistant', 'I found the failing assertion.'],
        ['tool', 'Read parser.js'],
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

test('Claude transcripts pair tool_use with tool_result outputs and expose base64 images via readClaudeImage', async () => {
  const home = await mkdtemp(join(tmpdir(), 'intelli-link-claude-img-'));
  const folder = join(home, '.claude', 'projects', 'C--work-img');
  await mkdir(folder, { recursive: true });
  const sessionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const msgId = '11111111-2222-4333-8444-555555555555';
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVxsAAAAASUVORK5CYII=';
  const lines = [
    JSON.stringify({
      type: 'user',
      isSidechain: false,
      uuid: msgId,
      timestamp: '2026-12-11T10:00:00Z',
      cwd: 'C:\\work\\img',
      sessionId,
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'Check this screenshot' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngB64 } },
        ],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      isSidechain: false,
      uuid: 'a-tool',
      timestamp: '2026-12-11T10:00:02Z',
      sessionId,
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'MEMORY.md' } }],
      },
    }),
    JSON.stringify({
      type: 'user',
      isSidechain: false,
      uuid: 'u-res',
      timestamp: '2026-12-11T10:00:03Z',
      sessionId,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '# Project Memory\nKeep paths explicit.' }],
      },
    }),
  ];
  await writeFile(join(folder, `${sessionId}.jsonl`), `${lines.join('\n')}\n`);
  try {
    const transcript = await readClaudeTranscript({ home, sessionId });
    const userMsg = transcript.messages.find((m) => m.id === msgId);
    assert.equal(userMsg.attachments.length, 1);
    assert.equal(userMsg.attachments[0].provider, 'claude');
    assert.equal(userMsg.attachments[0].mime, 'image/png');
    const img = await readClaudeImage({ home, sessionId, messageId: msgId, index: 0 });
    assert.equal(img.image, `data:image/png;base64,${pngB64}`);

    const toolMsg = transcript.messages.find((m) => m.role === 'tool');
    assert.equal(toolMsg.text, 'Read MEMORY.md');
    assert.match(toolMsg.output, /Project Memory/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a reopened transcript reports the context of its newest call and survives a compaction', async () => {
  const home = await mkdtemp(join(tmpdir(), 'intelli-link-claude-usage-'));
  const folder = join(home, '.claude', 'projects', 'C--work-usage');
  await mkdir(folder, { recursive: true });
  const sessionId = '7a6786ba-1958-48d1-9792-d193ac5f89d9';
  const call = (id, usage) => ({
    type: 'assistant',
    uuid: `u-${id}`,
    sessionId,
    message: { id, model: 'claude-sonnet-5-5', role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage },
  });
  const lines = [
    { type: 'user', uuid: 'u0', sessionId, cwd: 'C:\\work', message: { role: 'user', content: 'go' } },
    call('m1', {
      input_tokens: 4,
      cache_read_input_tokens: 300_000,
      cache_creation_input_tokens: 10,
      output_tokens: 50,
    }),
    call('m1', {
      input_tokens: 4,
      cache_read_input_tokens: 300_000,
      cache_creation_input_tokens: 10,
      output_tokens: 70,
    }),
    {
      type: 'system',
      subtype: 'compact_boundary',
      sessionId,
      compactMetadata: { trigger: 'auto', preTokens: 300_014, postTokens: 40_000 },
    },
    call('m2', {
      input_tokens: 2,
      cache_read_input_tokens: 41_000,
      cache_creation_input_tokens: 500,
      output_tokens: 9,
    }),
  ];
  try {
    await writeFile(join(folder, `${sessionId}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
    const { usage } = await readClaudeTranscript({ home, sessionId });
    assert.equal(
      usage.last.input_tokens + usage.last.cache_read_input_tokens + usage.last.cache_creation_input_tokens,
      41_502,
    );
    assert.equal(usage.totals.turns, 2);
    assert.equal(usage.totals.output_tokens, 79);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('session metadata and usage caches invalidate on size/mtime changes and coalesce concurrent scans', async () => {
  const { home, sessionId } = await fixture();
  try {
    const [a, b] = await Promise.all([listClaudeThreads({ home }), listClaudeThreads({ home })]);
    assert.equal(a.length, 1);
    assert.deepEqual(a, b);
    const file = join(home, '.claude', 'projects', 'C--work-project', `${sessionId}.jsonl`);
    const extra = JSON.stringify({
      type: 'assistant',
      uuid: 'a-usage',
      timestamp: new Date().toISOString(),
      sessionId,
      message: {
        id: 'msg-usage-1',
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: 'Done' }],
        usage: { input_tokens: 50, output_tokens: 10 },
      },
    });
    await writeFile(file, `${await (await import('node:fs/promises')).readFile(file, 'utf8')}\n${extra}\n`, 'utf8');
    const [u1, u2] = await Promise.all([claudeUsageEntries({ home }), claudeUsageEntries({ home })]);
    assert.equal(u1.length, 1);
    assert.equal(u1[0].raw.input_tokens, 50);
    assert.deepEqual(u1, u2);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
