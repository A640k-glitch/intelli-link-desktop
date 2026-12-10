// Starts the real companion over its stdin/stdout channel with a throwaway home folder, for route-level tests.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const companionPath = join(import.meta.dirname, 'companion.mjs');
const mockCodex = join(import.meta.dirname, '..', 'tools', 'mock-codex.cmd');

export async function startTestCompanion(t, extraEnv = {}) {
  const base = await mkdtemp(join(tmpdir(), 'il-route-'));
  await mkdir(join(base, '.codex'), { recursive: true });
  const child = spawn(process.execPath, [companionPath, '--ipc'], {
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
  const request = (path, body, method = body ? 'POST' : 'GET') =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        lines.off('line', onLine);
        reject(Error(`Timed out: ${path}`));
      }, 45000);
      function onLine(line) {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }
        if (message.type !== 'res' || message.id !== id) return;
        clearTimeout(timer);
        lines.off('line', onLine);
        resolve({
          status: message.status,
          body: typeof message.body === 'string' ? JSON.parse(message.body) : message.body,
        });
      }
      lines.on('line', onLine);
      child.stdin.write(
        `${JSON.stringify({ type: 'req', id, path, method, body: body ? JSON.stringify(body) : null })}\n`,
      );
    });
  t.after(async () => {
    if (child.exitCode === null) {
      const done = once(child, 'exit');
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 5000);
      await done;
      clearTimeout(timer);
    }
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  return { request, base };
}
