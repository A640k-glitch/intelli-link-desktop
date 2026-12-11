import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStateStore } from './state-store.mjs';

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
  function request(path, body, method = body ? 'POST' : 'GET') {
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
          method,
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

test('a chat started before a restart can be continued after it', { timeout: 150_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-chat-restart-'));
  await mkdir(join(base, '.codex'), { recursive: true });
  let current = null;
  t.after(async () => {
    await current?.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  current = startCompanion(base);
  const first = await current.request('/chat', { message: 'First message', cwd: base });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const threadId = (await current.request('/chat')).body.threadId;
  assert.ok(threadId, 'the first turn created a thread');
  await current.stop();

  current = startCompanion(base);
  const resumed = await current.request('/chat', { threadId, message: 'Second message' });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
});

test('a cold Codex chat reopens from its rollout and serves older pages', { timeout: 30_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-chat-index-'));
  let current;
  t.after(async () => {
    await current?.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const codexDir = join(base, '.codex');
  await mkdir(codexDir);
  const threadId = '11111111-1111-4111-8111-111111111111';
  const rollout = join(codexDir, 'rollout.jsonl');
  const messages = Array.from({ length: 340 }, (_, i) => ({ role: 'user', text: `Message ${i + 1}` }));
  await writeFile(
    rollout,
    messages
      .map(({ role, text }) =>
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'message', role, content: [{ type: 'input_text', text }] },
        }),
      )
      .join('\n'),
  );
  const index = new DatabaseSync(join(codexDir, 'state_5.sqlite'));
  index.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)');
  index.prepare('INSERT INTO threads VALUES (?, ?)').run(threadId, rollout);
  index.close();

  const store = openStateStore(join(codexDir, 'intelli-link', 'intelli-link.sqlite'));
  const id = store.save({ threadId, provider: 'codex', state: 'completed', messages });
  store.setSelectedChatId(id);
  assert.deepEqual(store.getChat(id).messages, []);
  store.close();

  current = startCompanion(base);
  const opened = await current.request('/chat/open', { threadId });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.messages.length, 160);
  assert.equal(opened.body.messages[0].text, 'Message 181');
  const previous = await current.request(`/chat?threadId=${threadId}&before=${opened.body.messageStart}`);
  assert.equal(previous.status, 200);
  assert.equal(previous.body.messages[0].text, 'Message 21');
  assert.equal(previous.body.messages.at(-1).text, 'Message 180');
});

test('the companion remembers a project and serves its Git changes and edits after restart', {
  timeout: 150_000,
}, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-workspace-ipc-'));
  const project = join(base, 'project');
  await mkdir(project);
  const git = (...args) => execFileSync('git', ['-C', project, ...args], { windowsHide: true, stdio: 'ignore' });
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await writeFile(join(project, 'fixture.txt'), 'before\n');
  git('add', '--', 'fixture.txt');
  git('commit', '-qm', 'initial');
  await writeFile(join(project, 'fixture.txt'), 'after\n');
  const query = new URLSearchParams({ cwd: project, path: 'fixture.txt' });
  let current = startCompanion(base);
  t.after(async () => {
    await current.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  assert.equal((await current.request(`/workspace/file?${query}`)).status, 403);
  assert.equal((await current.request('/folder/verify', { path: project })).status, 200);
  await current.stop();
  current = startCompanion(base);
  const list = await current.request(`/workspace/changes?${query}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(
    list.body.files.map((file) => file.path),
    ['fixture.txt'],
  );
  const opened = await current.request(`/workspace/file?${query}`);
  assert.equal(opened.body.content, 'after\n');
  const edited = await current.request(
    '/workspace/file',
    {
      cwd: project,
      path: 'fixture.txt',
      content: 'edited\n',
      revision: opened.body.revision,
    },
    'PUT',
  );
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal((await current.request(`/workspace/file?${query}`)).body.content, 'edited\n');
});

test('switching the Codex account mid-chat keeps the same thread', { timeout: 150_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-chat-switch-'));
  await mkdir(join(base, '.codex'), { recursive: true });
  const companionProcess = startCompanion(base);
  t.after(async () => {
    await companionProcess.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const first = await companionProcess.request('/chat', { message: 'First message', cwd: base });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const threadId = (await companionProcess.request('/chat')).body.threadId;
  for (let i = 0; i < 50 && (await companionProcess.request('/chat')).body.state === 'working'; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));

  const added = await companionProcess.request('/accounts/openai-key', { key: 'sk-test' + 'x'.repeat(30) });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const switched = await companionProcess.request('/accounts/activate', { id: added.body.id, threadId });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));

  const next = await companionProcess.request('/chat', { threadId, message: 'Second message' });
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal((await companionProcess.request('/chat')).body.threadId, threadId, 'no new session was started');
});

test('a chat another Codex app is still writing to continues here in a copy', { timeout: 150_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'il-chat-writer-'));
  await mkdir(join(base, '.codex'), { recursive: true });
  let current = null;
  t.after(async () => {
    await current?.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  current = startCompanion(base);
  const first = await current.request('/chat', { message: 'First message', cwd: base });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const threadId = (await current.request('/chat')).body.threadId;
  await current.stop();

  // Another process (Codex CLI, VS Code, the ChatGPT app) holds the thread.
  current = startCompanion(base, { MOCK_CODEX_WRITER_LOCK: '1' });
  const next = await current.request('/chat', { threadId, message: 'Second message' });
  assert.equal(next.status, 200, JSON.stringify(next.body));
  const chat = (await current.request('/chat')).body;
  assert.notEqual(chat.threadId, threadId, 'the message went to a copy, not the locked thread');
  assert.equal(chat.forkedFrom?.threadId, threadId);
  assert.match(chat.notice || '', /another Codex app/i);
});
