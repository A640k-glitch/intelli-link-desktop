import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { createCompanionHost } from './companion-host.mjs';

function makeFakeUtilityProcess(pid = 9001) {
  const proc = new EventEmitter();
  proc.pid = pid;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.messages = [];
  proc.killed = false;
  proc.postMessage = (msg) => {
    proc.messages.push(msg);
  };
  proc.kill = () => {
    proc.killed = true;
    proc.stdout.end();
    proc.stderr.end();
    proc.emit('exit', 0);
    return true;
  };
  return proc;
}

describe('createCompanionHost', () => {
  it('spawns companion via fork with exact env/cwd/args and routes companion_call NDJSON', async () => {
    const forked = [];
    const emitted = [];
    let proc = null;

    const host = createCompanionHost({
      companionDir: 'C:\\repo\\companion',
      companionScript: 'C:\\repo\\companion\\companion.mjs',
      workerScript: 'C:\\repo\\electron\\companion-worker.mjs',
      workspaceDir: 'C:\\repo',
      mattSkillsDir: 'C:\\repo\\.agents\\skills',
      nodePath: 'C:\\electron.exe',
      findCodex: async () => 'C:\\app\\runtime\\codex\\bin\\codex.exe',
      findClaude: async () => 'C:\\claude\\claude.exe',
      emit: (channel, payload) => emitted.push({ channel, payload }),
      baseEnv: {
        PATH: 'C:\\Windows',
        CODEX_WINDOWS_REGISTERED_CORE: 'stale',
        CODEX_APP_RUNTIME_CLI_PATH: 'stale',
        CODEX_APP_TOOLS_PIPE_PATH: 'stale',
      },
      fork: (modulePath, args, options) => {
        proc = makeFakeUtilityProcess(4321);
        forked.push({ modulePath, args, options, proc });
        return proc;
      },
      scriptExists: () => true,
      killTree: () => {},
    });

    const startRes = await host.start_companion();
    assert.equal(startRes.started, true);
    assert.equal(startRes.alreadyRunning, false);
    assert.equal(startRes.pid, 4321);
    assert.equal(startRes.folder, 'C:\\repo\\companion');
    assert.equal(startRes.node, 'C:\\electron.exe');
    assert.equal(startRes.message, 'Private companion started.');

    assert.equal(forked.length, 1);
    assert.equal(forked[0].modulePath, 'C:\\repo\\electron\\companion-worker.mjs');
    assert.deepEqual(forked[0].args, ['--ipc']);
    assert.equal(forked[0].options.cwd, 'C:\\repo\\companion');
    assert.deepEqual(forked[0].options.stdio, ['ignore', 'pipe', 'pipe']);
    assert.equal(forked[0].options.env.INTELLI_LINK_IPC, '1');
    assert.equal(forked[0].options.env.INTELLI_LINK_COMPANION_SCRIPT, 'C:\\repo\\companion\\companion.mjs');
    assert.equal(forked[0].options.env.INTELLI_LINK_WORKSPACE, 'C:\\repo');
    assert.equal(forked[0].options.env.INTELLI_LINK_MATT_SKILLS, 'C:\\repo\\.agents\\skills');
    assert.equal(forked[0].options.env.FACTORY_CODEX_PATH, 'C:\\app\\runtime\\codex\\bin\\codex.exe');
    assert.equal(forked[0].options.env.INTELLI_LINK_CLAUDE, 'C:\\claude\\claude.exe');
    // Desktop-host Codex vars removed for bundled standalone codex
    assert.equal(forked[0].options.env.CODEX_WINDOWS_REGISTERED_CORE, undefined);
    assert.equal(forked[0].options.env.CODEX_APP_RUNTIME_CLI_PATH, undefined);
    assert.equal(forked[0].options.env.CODEX_APP_TOOLS_PIPE_PATH, undefined);

    // Calling start_companion again reports alreadyRunning
    assert.deepEqual(await host.start_companion(), { started: false, alreadyRunning: true });

    // companion_call writes NDJSON request and resolves { status, body: JSON string }
    const callPromise = host.companion_call({ path: '/health', method: 'get', body: null });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(proc.messages.length, 1);
    assert.equal(proc.messages[0].type, 'stdin');
    const sentReq = JSON.parse(proc.messages[0].line);
    assert.equal(sentReq.type, 'req');
    assert.equal(sentReq.method, 'GET');
    assert.equal(sentReq.path, '/health');
    assert.equal(sentReq.body, null);

    proc.stdout.write(`${JSON.stringify({ type: 'res', id: sentReq.id, status: 200, body: { ok: true } })}\n`);
    const callRes = await callPromise;
    assert.deepEqual(callRes, { status: 200, body: '{"ok":true}' });

    // Forwards companion-event payloads from stdout
    proc.stdout.write(
      `${JSON.stringify({ type: 'event', event: 'run.updated', data: { ids: ['r1'] }, sequence: 7, emittedAt: '2026-01-01T00:00:00Z' })}\n`,
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(emitted.at(-1), {
      channel: 'companion-event',
      payload: {
        event: 'run.updated',
        data: { ids: ['r1'] },
        sequence: 7,
        emittedAt: '2026-01-01T00:00:00Z',
      },
    });

    // Captures stderr into log and lastError
    proc.stderr.write('Booting companion\n');
    proc.stderr.write('Something failed badly\n');
    await new Promise((resolve) => setImmediate(resolve));

    const status = await host.companion_status_command();
    assert.equal(status.running, true);
    assert.equal(status.pid, 4321);
    assert.equal(status.folder, 'C:\\repo\\companion');
    assert.equal(status.node, 'C:\\electron.exe');
    assert.equal(status.codex, 'C:\\app\\runtime\\codex\\bin\\codex.exe');
    assert.equal(status.claude, 'C:\\claude\\claude.exe');
    assert.equal(status.error, 'Something failed badly');
    assert.ok(status.log.includes('Booting companion'));
    assert.ok(typeof status.startedAt === 'string' && status.startedAt.length > 0);

    host.shutdown();
    assert.equal(proc.killed, true);
  });

  it('auto-starts companion on companion_call and restarts cleanly via restart_companion', async () => {
    let nextPid = 100;
    const procs = [];
    const emitted = [];

    const host = createCompanionHost({
      companionDir: 'C:\\repo\\companion',
      companionScript: 'C:\\repo\\companion\\companion.mjs',
      workerScript: 'C:\\repo\\electron\\companion-worker.mjs',
      nodePath: 'C:\\electron.exe',
      findCodex: async () => null,
      findClaude: async () => null,
      emit: (channel, payload) => emitted.push({ channel, payload }),
      restartDelayMs: 5,
      fork: () => {
        const proc = makeFakeUtilityProcess(++nextPid);
        procs.push(proc);
        return proc;
      },
      scriptExists: () => true,
      killTree: () => {},
    });

    const pendingCall = host.companion_call({ path: '/state' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(procs.length, 1);
    const req = JSON.parse(procs[0].messages[0].line);
    procs[0].stdout.write(`${JSON.stringify({ type: 'res', id: req.id, status: 200, body: { ready: true } })}\n`);
    assert.deepEqual(await pendingCall, { status: 200, body: '{"ready":true}' });

    const restarted = await host.restart_companion();
    assert.equal(restarted.started, true);
    assert.equal(restarted.pid, 102);
    assert.equal(procs[0].killed, true);
    assert.equal(procs.length, 2);

    // Unexpected crash rejects pending requests and emits status running: false once (no duplicate)
    const doomedCall = host.companion_call({ path: '/slow' });
    const doomedRejection = assert.rejects(() => doomedCall, /stopped unexpectedly|exited/i);
    await new Promise((resolve) => setImmediate(resolve));
    const offlineBefore = emitted.filter(
      (e) => e.channel === 'companion-event' && e.payload?.event === 'status' && e.payload?.data?.running === false,
    ).length;
    procs[1].stdout.end();
    await new Promise((resolve) => setTimeout(resolve, 10));
    procs[1].emit('exit', 1);
    await doomedRejection;
    await new Promise((resolve) => setImmediate(resolve));
    const offlineAfter = emitted.filter(
      (e) => e.channel === 'companion-event' && e.payload?.event === 'status' && e.payload?.data?.running === false,
    ).length;
    assert.equal(offlineAfter - offlineBefore, 1);
  });

  it('prevents concurrent companion_call from racing ahead during restart_companion cooldown', async () => {
    let nextPid = 500;
    const procs = [];

    const host = createCompanionHost({
      companionDir: 'C:\\repo\\companion',
      companionScript: 'C:\\repo\\companion\\companion.mjs',
      workerScript: 'C:\\repo\\electron\\companion-worker.mjs',
      nodePath: 'C:\\electron.exe',
      restartDelayMs: 40,
      fork: () => {
        const proc = makeFakeUtilityProcess(++nextPid);
        procs.push(proc);
        return proc;
      },
      scriptExists: () => true,
      killTree: () => {},
    });

    await host.start_companion();
    assert.equal(procs.length, 1);

    // Trigger restart_companion and immediately issue a concurrent companion_call
    // during the restartDelayMs cooldown window.
    const restartPromise = host.restart_companion();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const concurrentCall = host.companion_call({ path: '/health', method: 'GET' });

    const restartResult = await restartPromise;
    assert.equal(restartResult.started, true);
    assert.equal(restartResult.alreadyRunning, false);
    assert.equal(restartResult.pid, 502);
    assert.equal(restartResult.folder, 'C:\\repo\\companion');
    assert.equal(restartResult.node, 'C:\\electron.exe');
    assert.equal(restartResult.message, 'Private companion started.');
    // Only 2 total spawns (initial + restarted), never an extra mid-cooldown spawn.
    assert.equal(procs.length, 2);

    // Concurrent call is dispatched to the restarted process and resolves cleanly.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(procs[1].messages.length, 1);
    const req = JSON.parse(procs[1].messages[0].line);
    procs[1].stdout.write(`${JSON.stringify({ type: 'res', id: req.id, status: 200, body: { ok: true } })}\n`);
    assert.deepEqual(await concurrentCall, { status: 200, body: '{"ok":true}' });

    host.shutdown();
  });

  it('rejects start_companion if the child exits during spawn wait', async () => {
    const host = createCompanionHost({
      companionDir: 'C:\\repo\\companion',
      companionScript: 'C:\\repo\\companion\\companion.mjs',
      workerScript: 'C:\\repo\\electron\\companion-worker.mjs',
      nodePath: 'C:\\electron.exe',
      fork: () => {
        const proc = makeFakeUtilityProcess(undefined);
        proc.pid = undefined;
        setTimeout(() => {
          proc.stderr.write('Fatal startup error\n');
          proc.stdout.end();
          proc.emit('exit', 1);
        }, 5);
        return proc;
      },
      scriptExists: () => true,
      killTree: () => {},
    });

    await assert.rejects(() => host.start_companion(), /Fatal startup error|exited during startup/i);
    const status = await host.companion_status_command();
    assert.equal(status.running, false);
  });
});
