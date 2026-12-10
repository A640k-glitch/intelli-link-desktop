import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

const companion = join(import.meta.dirname, 'companion.mjs');
const mockCodex = join(import.meta.dirname, '..', 'tools', 'mock-codex.cmd');

test('a new OpenCode chat creates its session in the selected folder', { timeout: 60_000 }, async t => {
  const base = await mkdtemp(join(tmpdir(), 'il-opencode-new-'));
  const project = join(base, 'project');
  await mkdir(project, { recursive: true });
  await mkdir(join(base, '.codex'), { recursive: true });

  const created = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/session') {
        created.push(JSON.parse(body));
        res.end(JSON.stringify({ data: { id: 'oc-session-1' } }));
        return;
      }
      res.end(JSON.stringify({ data: [] }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const stateDir = join(base, '.local', 'state', 'opencode');
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, 'service.json'), JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, password: 'test' }));

  const child = spawn(process.execPath, [companion, '--ipc'], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...process.env, HOME: base, USERPROFILE: base, CODEX_HOME: join(base, '.codex'), FACTORY_CODEX_PATH: mockCodex,
      CLAUDE_CONFIG_DIR: join(base, '.claude'), INTELLI_LINK_DISABLE_OPENCODE: '1' },
  });
  t.after(async () => {
    if (child.exitCode === null) { const done = once(child, 'exit'); child.stdin.end(); setTimeout(() => child.kill(), 5000).unref(); await done; }
    server.close();
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const lines = createInterface({ input: child.stdout });
  let seq = 0;
  const request = (path, body) => new Promise((done, fail) => {
    const id = ++seq;
    const timer = setTimeout(() => fail(Error('Timed out: ' + path)), 30000);
    lines.on('line', function onLine(line) {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.type !== 'res' || msg.id !== id) return;
      clearTimeout(timer); lines.off('line', onLine);
      done({ status: msg.status, body: typeof msg.body === 'string' ? JSON.parse(msg.body) : msg.body });
    });
    child.stdin.write(JSON.stringify({ type: 'req', id, path, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : null }) + '\n');
  });

  const sent = await request('/chat', { newChat: true, cwd: project, model: 'opencode/test-model', message: 'Hello' });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(resolve(sent.body.cwd || ''), resolve(project), 'the new chat reports the selected folder');
  for (let i = 0; i < 50 && !created.length; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(created.length, 1, 'OpenCode was asked to create a session');
  assert.equal(resolve(created[0].location?.directory || ''), resolve(project));
});
