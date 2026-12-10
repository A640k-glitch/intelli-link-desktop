import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { readableError } from './error-text.mjs';
import { runAdmission } from './run-admission.mjs';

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

function permissionSettings(mode = 'ask', role = null, unattendedPolicyVersion = null) {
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
  if (role === 'Reviewer')
    return {
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    };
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

function teamInput(text) {
  const inputs = [{ type: 'text', text, text_elements: [] }];
  for (const line of text.split('\n')) {
    if (!line.startsWith('Attached file: ')) continue;
    try {
      const path = JSON.parse(line.slice(15));
      if (typeof path === 'string' && isAbsolute(path) && /\.(png|jpe?g|webp)$/i.test(path))
        inputs.push({ type: 'localImage', path });
    } catch {}
  }
  return inputs;
}
export async function launchRun(input, rpc, instructions, role = null, reservationGroup = null) {
  if (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 16000)
    throw Error('Enter a task under 16,000 characters.');
  if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) throw Error('Choose an absolute project folder.');
  if (
    input.unattendedPolicyVersion &&
    !['codex-read-only-v1', 'codex-workspace-write-v1'].includes(input.unattendedPolicyVersion)
  )
    throw Error('This unattended Codex policy is unavailable.');
  if (!input.unattendedPolicyVersion && !role && input.permissionMode === 'full' && input.confirmedFullAccess !== true)
    throw Error(FULL_ACCESS_UNCONFIRMED);
  const ownsGroup = !reservationGroup;
  const group = reservationGroup || runAdmission.reserve(1);
  const slot = group.take();
  let run = null;
  try {
    const cwd = await realpath(input.cwd);
    if (!(await stat(cwd)).isDirectory()) throw Error('Choose an existing project folder.');
    await access(cwd, constants.R_OK | constants.W_OK).catch(() => {
      throw Error('The selected project folder is not readable and writable. Choose another folder.');
    });
    if (runs.size >= 40) {
      const old = [...runs.values()].find((entry) => !active(entry) && !entry.role);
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
      role,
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
      const branch = 'intelli-link/' + id;
      const target = join(dirname(root), basename(root) + '-agent-' + id.slice(0, 8));
      await git('git', ['-C', root, 'worktree', 'add', '-b', branch, target, 'HEAD'], options);
      run.cwd = target;
      run.branch = branch;
      run.repoRoot = root;
    }
    const unattendedPolicyVersion = input.unattendedPolicyVersion || null;
    const permissions = permissionSettings(run.permissionMode, role, unattendedPolicyVersion);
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
      input: role ? teamInput(run.title) : [{ type: 'text', text: run.title, text_elements: [] }],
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
    if (ownsGroup) group.release();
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
  const run = runs.get(id);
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

// Removes finished runs from the list; team members stay with their team.
export function clearFinishedRuns() {
  let removed = 0;
  for (const [id, run] of runs) {
    if (active(run) || run.role) continue;
    runs.delete(id);
    if (run.threadId) threads.delete(run.threadId);
    removed += 1;
  }
  return { removed };
}

export async function interruptRun(id, rpc) {
  const run = runs.get(id);
  if (!run || !active(run) || !run.turnId) throw Error('No active turn to interrupt.');
  await rpc('turn/interrupt', { threadId: run.threadId, turnId: run.turnId });
  return { ok: true };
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
  }
  if (method === 'thread/tokenUsage/updated') run.usage = params.tokenUsage;
  if (method === 'turn/completed') {
    if (run.answer) run.messages.push({ role: 'assistant', text: run.answer });
    run.state = params.turn.status;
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

const teams = new Map();

export function teamSnapshot(id) {
  const team = teams.get(id);
  if (!team) throw Error('Team session is unavailable.');
  return {
    id,
    goal: team.goal,
    members: team.members.map(({ name, run }) => ({
      name,
      id: run.id,
      state: run.state,
      answer: run.answer,
      error: run.error,
      messages: run.messages,
      usage: run.usage,
      branch: run.branch,
    })),
  };
}

export async function startTeam(input, rpc, instructions) {
  const names = input.workers;
  if (
    !Array.isArray(names) ||
    names.length < 1 ||
    names.length > 4 ||
    names.some((name) => typeof name !== 'string' || !name.trim() || name.length > 100) ||
    typeof input.goal !== 'string' ||
    !input.goal.trim() ||
    input.goal.length > 4000
  )
    throw Error('Enter a goal and one to four worker assignments.');
  if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) throw Error('Choose an absolute project folder.');
  let cwd;
  try {
    cwd = await realpath(input.cwd);
    if (!(await stat(cwd)).isDirectory()) throw Error('Not a directory.');
  } catch {
    throw Error('Choose an existing project folder before starting a team.');
  }
  try {
    const { stdout } = await git('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], {
      windowsHide: true,
      timeout: 5000,
    });
    if (!stdout.trim()) throw Error('Git root was not returned.');
  } catch {
    throw Error(
      'This folder is not inside a Git repository. Agent team workers need Git worktrees; choose a Git project folder.',
    );
  }
  const reservations = runAdmission.reserve(names.length + 1);
  const team = { id: randomUUID(), goal: input.goal, members: [], reviewPending: true, starting: true };
  teams.set(team.id, team);
  const led = (role, task, worktree) =>
    launchRun({ task, cwd, model: input.model, worktree }, rpc, instructions, role, reservations);
  try {
    const reviewer = await led(
      'Reviewer',
      'Review this shared goal: ' + input.goal + '. Prepare review criteria. Worker reports will follow.',
      false,
    );
    team.members.push({ name: 'Reviewer', run: reviewer });
    if (!reviewer.error) {
      for (const name of names) {
        const run = await led('Worker', 'Shared goal: ' + input.goal + '\nYour assignment: ' + name, true);
        team.members.push({ name, run });
      }
    }
  } finally {
    team.starting = false;
    reservations.release();
  }
  return teamSnapshot(team.id);
}

// `attachments` is opt-in: only text the user typed may name local images to upload. Reviewer turns carry
// worker answers, which a prompt-injected worker controls, so they stay text-only.
export async function continueRun(run, text, rpc, { attachments = false } = {}) {
  if (!run.threadId || active(run)) throw Error('Wait for this agent to finish its turn.');
  const reservation = runAdmission.reserve(1).take();
  run.state = 'starting';
  run.answer = '';
  run.error = null;
  run.messages.push({ role: 'user', text });
  try {
    reservation.activate(run.id);
    const permissions = permissionSettings(run.permissionMode, run.role);
    const result = await rpc('turn/start', {
      threadId: run.threadId,
      input: attachments ? teamInput(text) : [{ type: 'text', text, text_elements: [] }],
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      sandboxPolicy: permissions.sandboxPolicy,
    });
    run.turnId = result.turn.id;
    if (run.state === 'starting') run.state = 'working';
  } catch (error) {
    runAdmission.finish(run.id);
    reservation.release();
    run.state = 'failed';
    run.error = error.message;
    throw error;
  }
}

export async function teamMessage({ id, member, text }, rpc) {
  const team = teams.get(id);
  const entry = team?.members.find((item) => item.run.id === member);
  if (!entry || typeof text !== 'string' || !text.trim() || text.length > 16000)
    throw Error('Choose an agent and enter a message.');
  if (entry.run.role === 'Worker') team.reviewPending = true;
  await continueRun(entry.run, text, rpc, { attachments: true });
  return teamSnapshot(id);
}

export function reviewTeams(rpc) {
  for (const team of teams.values()) {
    if (
      team.starting ||
      !team.reviewPending ||
      team.members.length < 2 ||
      team.members.some((item) => active(item.run))
    )
      continue;
    team.reviewPending = false;
    const [reviewer, ...workers] = team.members;
    const reports = workers.map(({ name, run }) =>
      [name, run.cwd, run.branch, run.state, run.error || run.answer].filter(Boolean).join('\n'),
    );
    continueRun(
      reviewer.run,
      'Review the worker results against the shared goal. Inspect their branches or diffs as needed. Report findings and any unfinished work.\n' +
        reports.join('\n\n'),
      rpc,
    ).catch((error) => {
      reviewer.run.error = error.message;
    });
  }
}
export function listTeams() {
  return [...teams.values()].map(({ id, goal }) => ({ id, goal }));
}
