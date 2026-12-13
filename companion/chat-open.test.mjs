import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

const companion = join(import.meta.dirname, 'companion.mjs');
const mockCodex = join(import.meta.dirname, '..', 'tools', 'mock-codex.cmd');

function startCompanion(base, extraEnv = {}) {
  const child = spawn(process.execPath, [companion, '--ipc'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {
      ...process.env,
      HOME: base,
      USERPROFILE: base,
      CODEX_HOME: join(base, '.codex'),
      FACTORY_CODEX_PATH: mockCodex,
      CLAUDE_CONFIG_DIR: join(base, '.claude'),
      INTELLI_LINK_DISABLE_OPENCODE: '1',
      ...extraEnv,
    },
  });
  const lines = createInterface({ input: child.stdout });
  let seq = 0;
  function request(path, body) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        lines.off('line', onLine);
        reject(Error('Timed out: ' + path));
      }, 45000);
      function onLine(line) {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (msg.type !== 'res' || msg.id !== id) return;
        clearTimeout(timer);
        lines.off('line', onLine);
        resolve({ status: msg.status, body: typeof msg.body === 'string' ? JSON.parse(msg.body) : msg.body });
      }
      lines.on('line', onLine);
      child.stdin.write(
        JSON.stringify({
          type: 'req',
          id,
          path,
          method: body ? 'POST' : 'GET',
          body: body ? JSON.stringify(body) : null,
        }) + '\n',
      );
    });
  }
  async function stop() {
    if (child.exitCode !== null) return;
    const done = once(child, 'exit');
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5000);
    await done;
    clearTimeout(timer);
  }
  return { request, stop };
}

async function idle(request, threadId) {
  for (let i = 0; i < 80; i++) {
    const chat = (await request(threadId ? `/chat?threadId=${threadId}` : '/chat')).body;
    if (chat.state !== 'working') return chat;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test('a chat can be opened in a side pane without changing the chat selected in the main view', {
  timeout: 150_000,
}, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-chat-open-'));
  await mkdir(join(base, '.codex'), { recursive: true });
  const companion = startCompanion(base);
  t.after(async () => {
    await companion.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  assert.equal((await companion.request('/chat', { message: 'Side chat question', cwd: base })).status, 200);
  const sideThread = (await idle(companion.request)).threadId;
  assert.equal((await companion.request('/chat/new', { cwd: base })).status, 200);
  assert.equal((await companion.request('/chat', { message: 'Main chat question', cwd: base })).status, 200);
  const mainThread = (await idle(companion.request)).threadId;
  assert.notEqual(mainThread, sideThread);

  const opened = await companion.request('/chat/open', { threadId: sideThread, provider: 'codex' });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.threadId, sideThread);
  assert.ok(
    opened.body.messages.some((message) => String(message.text).includes('Side chat question')),
    'the side chat comes back with its messages',
  );
  assert.equal((await companion.request('/chat')).body.threadId, mainThread, 'the main view keeps its chat');
});

test('a side pane can start a new chat without changing the chat selected in the main view', {
  timeout: 150_000,
}, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-chat-start-'));
  await mkdir(join(base, '.codex'), { recursive: true });
  const companion = startCompanion(base);
  t.after(async () => {
    await companion.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  assert.equal((await companion.request('/chat', { message: 'Main chat question', cwd: base })).status, 200);
  const mainThread = (await idle(companion.request)).threadId;

  const started = await companion.request('/chat', { newChat: true, message: 'Side chat question', cwd: base });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.ok(started.body.threadId, 'the new chat names its thread');
  assert.notEqual(started.body.threadId, mainThread);
  const side = await idle(companion.request, started.body.threadId);
  assert.ok(
    side.messages.some((message) => String(message.text).includes('Side chat question')),
    'the new chat holds the message',
  );
  assert.equal((await companion.request('/chat')).body.threadId, mainThread, 'the main view keeps its chat');
});

test('a new side chat needs a working folder', { timeout: 60_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-chat-start-'));
  await mkdir(join(base, '.codex'), { recursive: true });
  const companion = startCompanion(base);
  t.after(async () => {
    await companion.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const started = await companion.request('/chat', { newChat: true, message: 'No folder' });
  assert.equal(started.status, 400);
});

test('concurrent provider settings persist independently and the next Codex request carries its policy', {
  timeout: 120000,
}, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-permission-'));
  const policies = join(base, 'policies.jsonl');
  const home = join(base, '.codex');
  await mkdir(home, { recursive: true });
  const service = startCompanion(base, { MOCK_CODEX_POLICIES: policies, INTELLI_LINK_PREVIEW_STATE_DIR: home });
  t.after(async () => {
    await service.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  });
  const changed = await Promise.all(
    [
      ['codex', 'auto'],
      ['opencode', 'auto'],
      ['claude', 'plan'],
    ].map(([provider, permissionMode]) => service.request('/' + provider + '/config', { permissionMode })),
  );
  assert.deepEqual(
    changed.map((result) => result.status),
    [200, 200, 200],
  );
  const saved = JSON.parse(await readFile(join(home, 'intelli-link', 'library.json'), 'utf8'));
  assert.deepEqual(
    [saved.codexPermissionMode, saved.opencodePermissionMode, saved.claudePermissionMode],
    ['auto', 'auto', 'plan'],
  );
  for (const mode of ['auto', 'ask', 'full']) {
    assert.equal((await service.request('/codex/config', { permissionMode: mode })).body.permissionMode, mode);
    assert.equal((await service.request('/chat', { message: 'fixture', cwd: base, newChat: true })).status, 200);
    await idle(service.request);
  }
  const result = (await readFile(policies, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    result.map((item) => [item.approvalPolicy, item.approvalsReviewer, item.sandboxPolicy.type]),
    [
      ['on-request', 'auto_review', 'workspaceWrite'],
      ['on-request', 'user', 'workspaceWrite'],
      ['never', 'user', 'dangerFullAccess'],
    ],
  );
});
