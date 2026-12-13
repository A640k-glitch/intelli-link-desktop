import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import readline from 'node:readline';

const MAX_LOG_LINES = 120;
const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;
const DEFAULT_RESTART_DELAY_MS = 300;
const COMPANION_EVENT = 'companion-event';

function isBundledCodexPath(codexPath) {
  const normalized = String(codexPath ?? '')
    .replace(/\\/g, '/')
    .toLowerCase();
  return normalized.endsWith('runtime/codex/bin/codex.exe');
}

function defaultKillTree(pid) {
  if (!pid || process.platform !== 'win32') return;
  try {
    spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
  } catch {
    // Best-effort process-tree cleanup on Windows.
  }
}

export function createCompanionHost({
  companionDir,
  companionScript = join(companionDir, 'companion.mjs'),
  workerScript,
  workspaceDir = null,
  mattSkillsDir = null,
  nodePath = process.execPath,
  findCodex = async () => null,
  findClaude = async () => null,
  emit = () => {},
  fork,
  baseEnv = process.env,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  restartDelayMs = DEFAULT_RESTART_DELAY_MS,
  scriptExists = existsSync,
  killTree = defaultKillTree,
}) {
  let child = null;
  let pid = null;
  let startedAt = null;
  let lastError = null;
  let activeNodePath = null;
  let nextId = 1;
  let startingPromise = null;
  let restartingPromise = null;
  const log = [];
  const pending = new Map();

  function isRunning() {
    return child !== null;
  }

  function note(line) {
    const text = String(line ?? '');
    if (!text.trim()) return;
    if (log.length >= MAX_LOG_LINES) {
      log.shift();
    }
    log.push(text);
  }

  function setError(value) {
    lastError = value ?? null;
  }

  function clearPending(message) {
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
      pending.delete(id);
    }
  }

  function shutdown() {
    const active = child;
    const activePid = pid;
    child = null;
    pid = null;
    if (active) {
      try {
        active.postMessage({ type: 'shutdown' });
      } catch {}
      try {
        killTree(activePid);
      } catch {}
      try {
        active.kill();
      } catch {}
    }
    clearPending('Companion stopped');
  }

  async function spawnCompanion() {
    if (isRunning()) {
      return { started: false, alreadyRunning: true };
    }
    if (startingPromise) {
      return startingPromise;
    }

    startingPromise = (async () => {
      shutdown();

      if (!scriptExists(companionScript)) {
        throw new Error('The private companion runtime is missing. Reinstall Intelli-Link.');
      }

      const [codex, claude] = await Promise.all([
        Promise.resolve(findCodex()).catch(() => null),
        Promise.resolve(findClaude()).catch(() => null),
      ]);

      const env = {
        ...baseEnv,
        INTELLI_LINK_IPC: '1',
        INTELLI_LINK_COMPANION_SCRIPT: companionScript,
      };
      if (workspaceDir) {
        env.INTELLI_LINK_WORKSPACE = workspaceDir;
      }
      if (mattSkillsDir) {
        env.INTELLI_LINK_MATT_SKILLS = mattSkillsDir;
      }
      if (codex) {
        if (isBundledCodexPath(codex)) {
          delete env.CODEX_WINDOWS_REGISTERED_CORE;
          delete env.CODEX_APP_RUNTIME_CLI_PATH;
          delete env.CODEX_APP_TOOLS_PIPE_PATH;
        }
        env.FACTORY_CODEX_PATH = codex;
      }
      if (claude) {
        env.INTELLI_LINK_CLAUDE = claude;
      }

      let proc;
      try {
        proc = fork(workerScript, ['--ipc'], {
          cwd: companionDir,
          stdio: ['ignore', 'pipe', 'pipe'],
          env,
          serviceName: 'Intelli-Link Companion',
        });
      } catch (error) {
        throw new Error(`Could not start the private companion: ${error?.message || String(error)}`);
      }

      if (!proc.stdout || !proc.stderr) {
        try {
          proc.kill();
        } catch {}
        throw new Error('Companion stdio streams were unavailable');
      }

      child = proc;
      pid = typeof proc.pid === 'number' ? proc.pid : null;
      activeNodePath = nodePath;
      startedAt = String(Math.floor(Date.now() / 1000));
      lastError = null;

      proc.on('spawn', () => {
        if (child === proc && typeof proc.pid === 'number') {
          pid = proc.pid;
        }
      });

      let offlineEmitted = false;
      function emitOfflineOnce() {
        if (offlineEmitted) return;
        offlineEmitted = true;
        emit(COMPANION_EVENT, {
          event: 'status',
          data: { running: false },
        });
      }

      const stdoutReader = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
      stdoutReader.on('line', (line) => {
        if (!line.trim()) return;
        let value;
        try {
          value = JSON.parse(line);
        } catch {
          note(`[stdout] ${line}`);
          return;
        }
        if (value?.type === 'res') {
          const id = value.id;
          const status = Number.isFinite(Number(value.status)) ? Number(value.status) : 502;
          const body = value.body !== undefined ? value.body : null;
          if (id !== null && id !== undefined && pending.has(id)) {
            const entry = pending.get(id);
            pending.delete(id);
            clearTimeout(entry.timer);
            entry.resolve({
              status,
              body: JSON.stringify(body),
            });
          }
        } else if (value?.type === 'event') {
          emit(COMPANION_EVENT, {
            event: value.event ?? null,
            data: value.data ?? null,
            sequence: value.sequence ?? null,
            emittedAt: value.emittedAt ?? null,
          });
        }
      });

      stdoutReader.on('close', () => {
        if (child !== proc) return;
        note('Companion output closed');
        clearPending('The companion stopped unexpectedly. It will restart automatically.');
        emitOfflineOnce();
      });

      const stderrReader = readline.createInterface({ input: proc.stderr, crlfDelay: Infinity });
      stderrReader.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        note(trimmed);
        if (trimmed.includes('error') || trimmed.includes('failed') || trimmed.includes('Error')) {
          setError(trimmed.slice(0, 600));
        }
      });

      proc.on('exit', (code) => {
        if (child !== proc) return;
        child = null;
        pid = null;
        note(`Companion exited (${code ?? 'unknown'})`);
        clearPending('The companion exited. Restarting…');
        emitOfflineOnce();
      });

      if (pid === null) {
        await new Promise((resolve) => {
          const done = () => {
            clearTimeout(timer);
            proc.off('spawn', done);
            proc.off('exit', done);
            resolve();
          };
          const timer = setTimeout(done, 1500);
          timer.unref?.();
          proc.once('spawn', done);
          proc.once('exit', done);
        });
        if (child === proc && typeof proc.pid === 'number') {
          pid = proc.pid;
        }
      }

      if (child !== proc) {
        throw new Error(lastError || 'Could not start the private companion: process exited during startup.');
      }

      note(`Started companion (pid ${pid ?? 'unknown'}) with ${nodePath}`);

      return {
        started: true,
        alreadyRunning: false,
        pid,
        folder: companionDir,
        node: nodePath,
        message: 'Private companion started.',
      };
    })().finally(() => {
      startingPromise = null;
    });

    return startingPromise;
  }

  async function companion_call({ path, method, body = null } = {}) {
    if (restartingPromise) {
      await restartingPromise;
    }
    if (!isRunning()) {
      await spawnCompanion();
    }
    const active = child;
    if (!active) {
      throw new Error('The private companion is not running.');
    }

    const id = nextId++;
    const normalizedMethod = String(method || 'GET').toUpperCase();
    const requestLine = `${JSON.stringify({
      type: 'req',
      id,
      method: normalizedMethod,
      path: String(path ?? '/'),
      body: body ?? null,
    })}\n`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('The private companion did not answer in time.'));
      }, requestTimeoutMs);
      timer.unref?.();

      pending.set(id, { resolve, reject, timer });

      try {
        active.postMessage({ type: 'stdin', line: requestLine });
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error(`Could not reach the private companion: ${error?.message || String(error)}`));
      }
    });
  }

  async function companion_status_command() {
    const [codex, claude] = await Promise.all([
      Promise.resolve(findCodex()).catch(() => null),
      Promise.resolve(findClaude()).catch(() => null),
    ]);
    return {
      running: isRunning(),
      pid: pid ?? null,
      node: activeNodePath ?? null,
      folder: companionDir,
      error: lastError ?? null,
      log: [...log],
      codex: codex ?? null,
      claude: claude ?? null,
      startedAt: startedAt ?? null,
    };
  }

  async function start_companion() {
    if (restartingPromise) {
      await restartingPromise;
    }
    return spawnCompanion();
  }

  async function restart_companion() {
    if (restartingPromise) {
      return restartingPromise;
    }
    restartingPromise = (async () => {
      shutdown();
      await new Promise((resolve) => setTimeout(resolve, restartDelayMs));
      return spawnCompanion();
    })().finally(() => {
      restartingPromise = null;
    });
    return restartingPromise;
  }

  return {
    companion_call,
    companion_status_command,
    start_companion,
    restart_companion,
    shutdown,
    note,
    setError,
    getFolder: () => companionDir,
  };
}
