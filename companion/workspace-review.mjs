import { execFile } from 'node:child_process';
import { access, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { workspaceBusy } from './workspace-targets.mjs';

const execFileAsync = promisify(execFile);
const gitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_TERMINAL_PROMPT: '0',
  GIT_MERGE_AUTOEDIT: 'no',
  GCM_INTERACTIVE: 'never',
};
const device = process.platform === 'win32' ? 'NUL' : '/dev/null';
const commitId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

class ReviewError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const conflict = (message, code) => new ReviewError(409, message, code);
const pathKey = (path) => (process.platform === 'win32' ? path.toLowerCase() : path);
const samePath = (left, right) => pathKey(left) === pathKey(right);

async function git(cwd, ...args) {
  const { stdout } = await execFileAsync(
    'git',
    [
      '--no-pager',
      '-c',
      `core.hooksPath=${device}`,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'commit.gpgSign=false',
      '-C',
      cwd,
      ...args,
    ],
    {
      env: gitEnvironment,
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    },
  );
  return stdout.trimEnd();
}

async function existingRealPath(path) {
  try {
    return await realpath(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw conflict('The project or run folder is no longer available.');
  }
}

async function openCheckout(path, label) {
  const cwd = await existingRealPath(path);
  const topLevel = await git(cwd, 'rev-parse', '--show-toplevel').catch(() => '');
  if (!topLevel || !samePath(cwd, await existingRealPath(topLevel))) {
    throw conflict(`The ${label} folder is no longer a Git checkout.`);
  }
  const common = await existingRealPath(await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  return { cwd, common };
}

function readRun(getRun, runId) {
  const run = getRun(runId);
  if (!run || run.id !== runId) throw new ReviewError(404, 'This run is unavailable.');
  if (run.branch !== `intelli-link/${runId}` || typeof run.cwd !== 'string' || !isAbsolute(run.cwd)) {
    throw conflict('This run has no separate worktree.');
  }
  if (workspaceBusy(run.state))
    throw conflict('This run is still working. Wait for it to finish or interrupt it first.');
  return run;
}

function projectPath(run) {
  if (typeof run.repoRoot === 'string' && isAbsolute(run.repoRoot)) return run.repoRoot;
  // Older runs from external providers stored only the generated sibling worktree path.
  const suffix = `-agent-${run.id.slice(0, 8)}`;
  const name = basename(run.cwd);
  if (!name.endsWith(suffix) || name.length <= suffix.length) {
    throw conflict('The original project for this run could not be verified.');
  }
  return join(dirname(run.cwd), name.slice(0, -suffix.length));
}

async function openRunCheckout(run, target) {
  const source = await openCheckout(run.cwd, 'run');
  const expected = join(dirname(target.cwd), `${basename(target.cwd)}-agent-${run.id.slice(0, 8)}`);
  if (!samePath(source.cwd, expected) || !samePath(source.common, target.common)) {
    throw conflict('The run folder is no longer the worktree registered for this project.');
  }
  if ((await headBranch(source.cwd)) !== `refs/heads/${run.branch}`) {
    throw conflict('The run folder has a different branch checked out.');
  }
  return source;
}

function headBranch(cwd) {
  return git(cwd, 'symbolic-ref', '-q', 'HEAD').catch((error) => {
    if (error.code !== 1) throw error;
    return '';
  });
}

async function containsCommit(cwd, ancestor, descendant) {
  try {
    await git(cwd, 'merge-base', '--is-ancestor', ancestor, descendant);
    return true;
  } catch (error) {
    if (error.code !== 1) throw error;
    return false;
  }
}

const operationMarkers = [
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_START',
  'rebase-apply',
  'rebase-merge',
  'sequencer',
];

async function requireNoGitOperation(cwd, label) {
  const gitDir = await git(cwd, 'rev-parse', '--absolute-git-dir');
  const present = await Promise.all(
    operationMarkers.map(async (entry) => {
      try {
        await access(join(gitDir, entry));
        return true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return false;
      }
    }),
  );
  if (present.some(Boolean)) throw conflict(`Finish the Git operation in the ${label} checkout first.`);
}

function changes(cwd) {
  return git(cwd, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none');
}

async function checkpointRun(cwd) {
  if (await git(cwd, 'ls-files', '--unmerged')) {
    throw conflict('Resolve the unmerged files in the run folder before creating a checkpoint.');
  }
  await git(cwd, 'add', '--all');
  try {
    await git(cwd, 'commit', '--quiet', '--no-gpg-sign', '-m', 'Checkpoint Intelli-Link run changes');
  } catch (error) {
    const detail = error.stderr?.trim() || error.stdout?.trim() || error.message;
    throw conflict(`Could not commit the run checkpoint. Check the run's staged changes and try again. ${detail}`);
  }
  if (await changes(cwd)) {
    throw conflict('The checkpoint was committed on the run branch. Resolve the remaining run changes before merging.');
  }
  return git(cwd, 'rev-parse', '--verify', 'HEAD');
}

async function mergeRun(run, target, source, includeUncommitted) {
  if (
    typeof run.baseBranch !== 'string' ||
    !run.baseBranch.startsWith('refs/heads/') ||
    !commitId.test(run.baseCommit)
  ) {
    throw conflict('The original branch and base commit for this run could not be verified.');
  }
  if ((await headBranch(target.cwd)) !== run.baseBranch) {
    throw conflict(`Check out ${run.baseBranch.slice('refs/heads/'.length)} in the original project before merging.`);
  }
  await Promise.all([requireNoGitOperation(target.cwd, 'project'), requireNoGitOperation(source.cwd, 'run')]);
  if (await changes(target.cwd)) throw conflict('Commit or stash the changes in the original project before merging.');
  const [initialSourceCommit, targetCommit] = await Promise.all([
    git(source.cwd, 'rev-parse', '--verify', 'HEAD'),
    git(target.cwd, 'rev-parse', '--verify', 'HEAD'),
  ]);
  let sourceCommit = initialSourceCommit;
  if (
    !commitId.test(sourceCommit) ||
    !commitId.test(targetCommit) ||
    !(await containsCommit(target.cwd, run.baseCommit, sourceCommit)) ||
    !(await containsCommit(target.cwd, run.baseCommit, targetCommit))
  ) {
    throw conflict('The run branch and project branch must both contain the recorded base commit.');
  }
  if (await changes(source.cwd)) {
    if (includeUncommitted !== true) {
      throw conflict(
        'The run has uncommitted changes. Confirm to commit them on the run branch before merging.',
        'run_changes',
      );
    }
    if ((await headBranch(source.cwd)) !== `refs/heads/${run.branch}`) {
      throw conflict('The run folder has a different branch checked out.');
    }
    sourceCommit = await checkpointRun(source.cwd);
  }
  const branch = run.baseBranch.slice('refs/heads/'.length);
  if (await containsCommit(target.cwd, sourceCommit, targetCommit)) {
    return { commit: targetCommit, branch, alreadyMerged: true };
  }
  const fastForward = await containsCommit(target.cwd, targetCommit, sourceCommit);
  if (!fastForward) {
    try {
      await git(target.cwd, 'merge-tree', '--write-tree', '--no-messages', targetCommit, sourceCommit);
    } catch (error) {
      if (error.code !== 1) throw error;
      throw conflict(
        'The run has merge conflicts with the project. Resolve them on the run branch, then retry.',
        'merge_conflict',
      );
    }
  }
  if (
    (await headBranch(target.cwd)) !== run.baseBranch ||
    (await git(target.cwd, 'rev-parse', '--verify', 'HEAD')) !== targetCommit ||
    (await changes(target.cwd))
  ) {
    throw conflict('The project checkout changed while preparing the merge. Review it and try again.');
  }
  await requireNoGitOperation(target.cwd, 'project');
  try {
    await git(
      target.cwd,
      'merge',
      fastForward ? '--ff-only' : '--ff',
      '--commit',
      '--no-edit',
      '--no-squash',
      '--no-autostash',
      '--no-overwrite-ignore',
      '--',
      sourceCommit,
    );
  } catch (error) {
    const pendingMerge = await git(target.cwd, 'rev-parse', '--verify', 'MERGE_HEAD').catch(() => '');
    if (
      pendingMerge === sourceCommit &&
      (await headBranch(target.cwd)) === run.baseBranch &&
      (await git(target.cwd, 'rev-parse', '--verify', 'HEAD')) === targetCommit
    ) {
      await git(target.cwd, 'merge', '--abort');
    }
    throw error;
  }
  return { commit: await git(target.cwd, 'rev-parse', '--verify', 'HEAD'), branch, alreadyMerged: false };
}

export function createWorkspaceReviewRoutes({
  getRun,
  removeRunWorktree,
  sendFeedback,
  withMutation = (_runId, action) => action(),
}) {
  const projectJobs = new Map();
  const runJobs = new Map();
  let admission = Promise.resolve();

  async function schedule(runId, reviewAction, operation) {
    runJobs.set(runId, (runJobs.get(runId) ?? 0) + 1);
    try {
      // Resolve project identities in request order, then let unrelated repositories run independently.
      const registered = admission.then(async () => {
        const run = readRun(getRun, runId);
        const target = await openCheckout(projectPath(run), 'project');
        const key = pathKey(target.common);
        const previous = projectJobs.get(key) || Promise.resolve();
        const result = previous.then(() => withMutation(runId, () => operation(target), reviewAction));
        const settled = result.then(
          () => {},
          () => {},
        );
        projectJobs.set(key, settled);
        void settled.then(() => {
          if (projectJobs.get(key) === settled) projectJobs.delete(key);
        });
        return { result };
      });
      admission = registered.then(
        () => {},
        () => {},
      );
      return await (await registered).result;
    } finally {
      const remaining = runJobs.get(runId) - 1;
      if (remaining) runJobs.set(runId, remaining);
      else runJobs.delete(runId);
    }
  }

  async function handle(method, pathname, _searchParams, bodyText) {
    if (method !== 'POST' || pathname !== '/workspace/review') return null;
    try {
      let input;
      try {
        input = typeof bodyText === 'string' ? JSON.parse(bodyText) : bodyText;
      } catch {
        throw new ReviewError(400, 'Enter a valid review request.');
      }
      const { action, runId } = input ?? {};
      if (typeof runId !== 'string' || !runId || !['merge', 'discard', 'feedback'].includes(action)) {
        throw new ReviewError(400, 'Choose a run and a review action.');
      }
      const message = typeof input.message === 'string' ? input.message.trim() : '';
      if (action === 'feedback' && (!message || message.length > 16000)) {
        throw new ReviewError(400, 'Enter a review note under 16,000 characters.');
      }
      const result = await schedule(runId, action, async (target) => {
        const run = readRun(getRun, runId);
        const currentTarget = await openCheckout(projectPath(run), 'project');
        if (!samePath(currentTarget.cwd, target.cwd) || !samePath(currentTarget.common, target.common)) {
          throw conflict('The run project changed while this review was queued.');
        }
        if (run.worktreeRemoved) {
          if (action === 'discard') return { removed: true, branch: run.branch };
          throw conflict('The run folder has already been removed.');
        }
        const source = await openRunCheckout(run, target);
        if (action === 'feedback') return await sendFeedback(run, message);
        if (action === 'discard') return await removeRunWorktree(run.id);
        return await mergeRun(run, target, source, input.includeUncommitted);
      });
      return { status: 200, data: { ...result, ok: true, action, runId } };
    } catch (error) {
      const detail = error.stderr?.trim() || error.message || 'The review could not be completed.';
      const code = typeof error.code === 'string' && error instanceof ReviewError ? error.code : undefined;
      return { status: error.status || 409, data: { error: detail.slice(0, 1500), ...(code && { code }) } };
    }
  }

  return { handle, isReviewing: (runId) => runJobs.has(runId) };
}
