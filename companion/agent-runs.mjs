import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { readableError } from './error-text.mjs';
import { runAdmission } from './run-admission.mjs';
import { interruptCodexTurn } from './turn-control.mjs';
import { worktreeBase } from './workspace-targets.mjs';

const git = promisify(execFile);
const runs = new Map();
const threads = new Map();
const runChangeListeners = new Set();
export function onRunChange(listener) {
  runChangeListeners.add(listener);
  return () => runChangeListeners.delete(listener);
}
function notifyRunChange(run) {
  for (const listener of runChangeListeners) listener({ id: run.id, threadId: run.threadId });
}
// Run folders still held by another process when their run was cleaned up;
// they are deleted on a later attempt.
const pendingFolders = new Set();
const outputLimit = 16384;
const active = (run) => ['starting', 'working'].includes(run.state);
export const FULL_ACCESS_UNCONFIRMED =
  'This run would have full computer access without the sandbox. Confirm full access for this run to continue.';
export function listRuns() {
  return [...runs.values()].reverse();
}

// Runs from an earlier companion are shown again. The Codex turn that was
// running died with that process, so an active run comes back interrupted.
export function restoreRuns(saved) {
  for (const entry of Array.isArray(saved) ? saved.slice().reverse() : []) {
    if (!entry?.id || runs.has(entry.id)) continue;
    const run = { messages: [], commands: [], ...entry };
    if (active(run)) {
      run.state = 'interrupted';
      run.error = run.error || 'The local service restarted while this run was working.';
    }
    runs.set(run.id, run);
    if (run.threadId) threads.set(run.threadId, run);
    if (run.worktreeRemoved && isRunFolder(run.cwd)) pendingFolders.add(run.cwd);
  }
}

function permissionSettings(mode = 'ask', unattendedPolicyVersion = null) {
  if (unattendedPolicyVersion) {
    if (unattendedPolicyVersion === 'codex-workspace-write-v1') {
      return {
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandbox: 'workspace-write',
        sandboxPolicy: { type: 'workspaceWrite', networkAccess: false },
      };
    }
    if (unattendedPolicyVersion !== 'codex-read-only-v1') throw Error('This unattended Codex policy is unavailable.');
    return {
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    };
  }
  if (mode === 'full')
    return {
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'danger-full-access',
      sandboxPolicy: { type: 'dangerFullAccess' },
    };
  return {
    approvalPolicy: 'on-request',
    approvalsReviewer: mode === 'auto' ? 'auto_review' : 'user',
    sandbox: 'workspace-write',
    sandboxPolicy: { type: 'workspaceWrite', networkAccess: false },
  };
}

export async function launchRun(input, rpc, instructions) {
  if (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 16000)
    throw Error('Enter a task under 16,000 characters.');
  if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) throw Error('Choose an absolute project folder.');
  if (
    input.unattendedPolicyVersion &&
    !['codex-read-only-v1', 'codex-workspace-write-v1'].includes(input.unattendedPolicyVersion)
  )
    throw Error('This unattended Codex policy is unavailable.');
  if (!input.unattendedPolicyVersion && input.permissionMode === 'full' && input.confirmedFullAccess !== true)
    throw Error(FULL_ACCESS_UNCONFIRMED);
  const group = runAdmission.reserve(1);
  const slot = group.take();
  let run = null;
  try {
    const cwd = await realpath(input.cwd);
    if (!(await stat(cwd)).isDirectory()) throw Error('Choose an existing project folder.');
    await access(cwd, constants.R_OK | constants.W_OK).catch(() => {
      throw Error('The selected project folder is not readable and writable. Choose another folder.');
    });
    if (runs.size >= 40) {
      const old = [...runs.values()].find((entry) => !active(entry));
      if (old) {
        runs.delete(old.id);
        threads.delete(old.threadId);
      }
    }
    const id = randomUUID();
    run = {
      id,
      title: input.task.trim(),
      cwd,
      provider: 'codex',
      branch: null,
      threadId: null,
      turnId: null,
      permissionMode: input.permissionMode || 'ask',
      policyVersion: input.unattendedPolicyVersion || null,
      effort: input.effort || null,
      origin: typeof input.origin === 'string' ? input.origin.slice(0, 120) : null,
      messages: [],
      state: 'starting',
      model: null,
      commands: [],
      answer: '',
      error: null,
      startedAt: new Date().toISOString(),
    };
    runs.set(id, run);
    notifyRunChange(run);
    if (input.worktree === true) {
      const options = { windowsHide: true, timeout: 60000 };
      const { stdout } = await git('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], options);
      const root = stdout.trim();
      const base = await worktreeBase(root);
      const branch = 'intelli-link/' + id;
      const target = join(dirname(root), basename(root) + '-agent-' + id.slice(0, 8));
      await git('git', ['-C', root, 'worktree', 'add', '-b', branch, target, base.baseCommit], options);
      run.cwd = target;
      run.branch = branch;
      run.repoRoot = root;
      Object.assign(run, base);
    }
    const unattendedPolicyVersion = input.unattendedPolicyVersion || null;
    const permissions = permissionSettings(run.permissionMode, unattendedPolicyVersion);
    const started = await rpc('thread/start', {
      cwd: run.cwd,
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      sandbox: permissions.sandbox,
      ...(unattendedPolicyVersion === 'codex-read-only-v1'
        ? {
            developerInstructions:
              'Scheduled read-only repository report. Do not write files, request additional permissions, use connectors, or attempt network access. Report when the requested work is blocked.',
          }
        : instructions.trim()
          ? { developerInstructions: instructions }
          : {}),
      ...(input.model ? { model: input.model } : {}),
    });
    run.messages.push({ role: 'user', text: run.title });
    run.threadId = started.thread.id;
    run.model = started.model;
    threads.set(run.threadId, run);
    slot.activate(id);
    const result = await rpc('turn/start', {
      threadId: run.threadId,
      input: [{ type: 'text', text: run.title, text_elements: [] }],
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      sandboxPolicy: permissions.sandboxPolicy,
      ...(input.effort ? { effort: input.effort } : {}),
    });
    run.turnId = result.turn.id;
    if (run.state === 'starting') run.state = 'working';
  } catch (error) {
    slot.release();
    if (run) {
      runAdmission.finish(run.id);
      run.error = error.message;
      run.state = 'failed';
    } else {
      slot.release();
      throw error;
    }
  } finally {
    group.release();
  }
  if (run) notifyRunChange(run);
  return run;
}

// Removes the run's separate folder but keeps its branch, so committed work
// can still be merged. Git refuses when the folder has uncommitted changes.
// Only folders this app made for runs ("<repo>-agent-<id>") are ever deleted.
const isRunFolder = (path) =>
  typeof path === 'string' && isAbsolute(path) && /-agent-[0-9a-f]{8}$/i.test(basename(path));
async function removeFolder(path) {
  if (!isRunFolder(path)) return true;
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 12, retryDelay: 500 });
    return true;
  } catch {
    return false;
  }
}
export async function removePendingFolders() {
  for (const path of [...pendingFolders]) if (await removeFolder(path)) pendingFolders.delete(path);
  return pendingFolders.size;
}

export async function removeRunWorktree(id) {
  return removeWorktreeForRun(runs.get(id));
}

// Releases the Codex thread a removed run held, so the Codex process can drop it. A run without a
// loaded thread (a provider run, or one already unloaded) needs nothing. Failures are ignored: the
// thread is forgotten locally either way, and the worktree removal must still go ahead.
export async function unloadCodexThread(run, rpc, loadedThreads) {
  if (!run?.threadId || !loadedThreads?.has(run.threadId)) return false;
  await rpc('thread/unsubscribe', { threadId: run.threadId }).catch(() => {});
  loadedThreads.delete(run.threadId);
  return true;
}

export async function removeWorktreeForRun(run) {
  if (!run?.branch) throw Error('This run has no separate branch folder.');
  if (active(run)) throw Error('This run is still working. Interrupt it before removing its folder.');
  if (run.worktreeRemoved) return { removed: true, branch: run.branch };
  // Windows cannot delete a folder a process is standing in, so run Git from
  // the main checkout.
  const options = { windowsHide: true, timeout: 60000, cwd: dirname(run.cwd) };
  try {
    let root = run.repoRoot;
    if (!root) {
      const { stdout } = await git(
        'git',
        ['-C', run.cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
        options,
      );
      root = dirname(stdout.trim());
    }
    // A process that just let go of the folder can hold it for a moment. Git
    // may already have removed the files and its record of the worktree when
    // only the empty folder is still held; the folder is then deleted here.
    for (let attempt = 1; ; attempt++) {
      try {
        await git('git', ['-C', root, 'worktree', 'remove', run.cwd], options);
        break;
      } catch (error) {
        const detail = String(error.stderr || error.message);
        if (attempt > 1 && /is not a working tree/i.test(detail)) break;
        if (attempt >= 5 || !/Permission denied|being used|busy|Directory not empty/i.test(detail)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
    }
    await git('git', ['-C', root, 'worktree', 'prune'], options).catch(() => null);
    if (!(await removeFolder(run.cwd))) pendingFolders.add(run.cwd);
  } catch (error) {
    const detail = String(error.stderr || error.message).trim();
    throw Error(
      /modified or untracked/i.test(detail)
        ? 'The run folder has uncommitted changes. Commit or discard them first; the branch is kept either way.'
        : `Could not remove the run folder: ${detail}`,
    );
  }
  run.worktreeRemoved = true;
  return { removed: true, branch: run.branch };
}

// Removes finished runs from the list.
export function clearFinishedRuns() {
  let removed = 0;
  for (const [id, run] of runs) {
    if (active(run)) continue;
    runs.delete(id);
    if (run.threadId) threads.delete(run.threadId);
    removed += 1;
  }
  return { removed };
}

export async function interruptRun(id, rpc) {
  const run = runs.get(id);
  if (!run || !active(run) || !run.turnId) throw Error('No active turn to interrupt.');
  await interruptCodexTurn(run, rpc, () => runs.get(id) === run);
  return { ok: true };
}

export async function sendRunReview(id, message, rpc, ensureLoaded) {
  const run = runs.get(id);
  if (!run?.threadId || active(run)) throw Error('Wait for the run to finish before sending feedback.');
  const messages = run.messages;
  const previousState = run.state;
  const previousAnswer = run.answer;
  const previousTurn = run.turnId;
  const slot = runAdmission.reserve(1).take();
  let submitted = false;
  try {
    slot.activate(id);
    run.state = 'starting';
    run.turnId = null;
    run.answer = '';
    notifyRunChange(run);
    await ensureLoaded(run.threadId);
    const permissions = permissionSettings(run.permissionMode, run.policyVersion);
    const result = await rpc('turn/start', {
      threadId: run.threadId,
      input: [{ type: 'text', text: message, text_elements: [] }],
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      sandboxPolicy: permissions.sandboxPolicy,
      ...(run.effort ? { effort: run.effort } : {}),
    });
    submitted = true;
    run.lastActivityAt = new Date().toISOString();
    if (run.state === 'starting') run.state = 'working';
    run.turnId = result.turn?.id || run.turnId;
    messages.push({ role: 'user', text: message });
    return { turnId: run.turnId };
  } finally {
    if (!submitted) {
      run.state = previousState;
      run.answer = previousAnswer;
      run.turnId = previousTurn;
      runAdmission.finish(id);
      slot.release();
    }
    notifyRunChange(run);
  }
}

export function onRunEvent(method, params) {
  const run = threads.get(params.threadId);
  if (!run) return;
  const item = params.item;
  if ((method === 'item/started' || method === 'item/completed') && item?.type === 'commandExecution') {
    let command = run.commands.find((entry) => entry.id === item.id);
    if (!command) {
      command = { id: item.id, output: '' };
      run.commands.push(command);
      if (run.commands.length > 24) run.commands.shift();
    }
    Object.assign(command, {
      command: item.command,
      cwd: item.cwd,
      process: item.processId,
      status: item.status,
      exitCode: item.exitCode,
    });
    if (item.aggregatedOutput) command.output = item.aggregatedOutput.slice(-outputLimit);
  }
  if (method === 'item/commandExecution/outputDelta') {
    const command = run.commands.find((entry) => entry.id === params.itemId);
    if (command) command.output = (command.output + params.delta).slice(-outputLimit);
  }
  if (method === 'item/agentMessage/delta') run.answer = (run.answer + params.delta).slice(-outputLimit);
  if (method === 'item/completed' && item?.type === 'agentMessage' && item.text)
    run.answer = item.text.slice(-outputLimit);
  if (method === 'turn/started') {
    run.turnId = params.turn.id;
    run.state = 'working';
    run.lastActivityAt = new Date().toISOString();
  }
  if (method === 'thread/tokenUsage/updated') run.usage = params.tokenUsage;
  if (method === 'turn/completed') {
    if (run.answer) run.messages.push({ role: 'assistant', text: run.answer });
    run.state = params.turn.status;
    run.completedAt = run.state === 'completed' ? new Date().toISOString() : null;
    run.lastActivityAt = new Date().toISOString();
    run.error = params.turn.error?.message ? readableError(params.turn.error.message) : null;
    runAdmission.finish(run.id);
  }
  notifyRunChange(run);
}

export function disconnectRuns(message) {
  for (const run of runs.values())
    if (active(run)) {
      run.state = 'disconnected';
      run.error = message;
      runAdmission.finish(run.id);
    }
}
