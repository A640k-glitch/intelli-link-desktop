import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, copyFile, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { workspaceBusy } from './workspace-targets.mjs';

const execFileAsync = promisify(execFile);
const gitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_TERMINAL_PROMPT: '0',
  GIT_MERGE_AUTOEDIT: 'no',
  GIT_OPTIONAL_LOCKS: '0',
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

function git(cwd, ...args) {
  return runGit(cwd, gitEnvironment, args);
}

async function runGit(cwd, env, args) {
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
      env,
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
    throw conflict('The run folder has a different branch checked out.', 'stale_review');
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

// Build from the staged tree, then reread every file using an index with no
// cached timestamps. Never stage or commit against the user's own index.
async function savedTrees(cwd) {
  const temp = await mkdtemp(join(tmpdir(), 'intelli-link-review-'));
  try {
    const stagedIndex = join(temp, 'staged');
    await copyFile(await git(cwd, 'rev-parse', '--path-format=absolute', '--git-path', 'index'), stagedIndex);
    const staged = await runGit(cwd, { ...gitEnvironment, GIT_INDEX_FILE: stagedIndex }, ['write-tree']);
    const env = { ...gitEnvironment, GIT_INDEX_FILE: join(temp, 'saved') };
    await runGit(cwd, env, ['read-tree', staged]);
    await runGit(cwd, env, ['add', '--all', '--', '.']);
    const tree = await runGit(cwd, env, ['write-tree']);
    return { staged, tree };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function changedPaths(cwd, before, after) {
  if (before === after) return [];
  const paths = await git(cwd, 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', before, after, '--');
  return paths.split('\0').filter(Boolean);
}

async function snapshot(run, target, source) {
  if (
    typeof run.baseBranch !== 'string' ||
    !run.baseBranch.startsWith('refs/heads/') ||
    !commitId.test(run.baseCommit)
  ) {
    throw conflict('The original branch and base commit for this run could not be verified.');
  }
  if ((await headBranch(target.cwd)) !== run.baseBranch) {
    throw conflict(
      `Check out ${run.baseBranch.slice('refs/heads/'.length)} in the original project before merging.`,
      'stale_review',
    );
  }
  await Promise.all([requireNoGitOperation(target.cwd, 'project'), requireNoGitOperation(source.cwd, 'run')]);
  const [sourceHead, targetCommit, { staged, tree }] = await Promise.all([
    git(source.cwd, 'rev-parse', '--verify', 'HEAD'),
    git(target.cwd, 'rev-parse', '--verify', 'HEAD'),
    savedTrees(source.cwd),
  ]);
  if (
    !commitId.test(sourceHead) ||
    !commitId.test(targetCommit) ||
    !(await containsCommit(target.cwd, run.baseCommit, sourceHead)) ||
    !(await containsCommit(target.cwd, run.baseCommit, targetCommit))
  ) {
    throw conflict('The run branch and project branch must both contain the recorded base commit.', 'stale_review');
  }
  const identity = {
    runId: run.id,
    source: source.cwd,
    project: target.cwd,
    branch: run.branch,
    targetBranch: run.baseBranch,
    base: run.baseCommit,
    sourceHead,
    targetCommit,
    staged,
    tree,
  };
  const reviewId = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  const files = await changedPaths(source.cwd, run.baseCommit, tree);
  return { ...identity, reviewId, files };
}

async function requireRevision(cwd, approved, current) {
  if (!approved) throw conflict('Review the saved changes before continuing.', 'review_required');
  if (approved.reviewId === current.reviewId) return;
  const paths = await Promise.all(
    ['tree', 'staged', 'sourceHead', 'targetCommit'].map((key) => changedPaths(cwd, approved[key], current[key])),
  );
  throw Object.assign(conflict('The revision changed. Review the updated diff before continuing.', 'stale_review'), {
    changedPaths: [...new Set(paths.flat())],
  });
}

async function mergeRun(run, target, source, approved) {
  const { sourceHead, targetCommit, tree } = approved;
  if (await changes(target.cwd)) throw conflict('Commit or stash the changes in the original project before merging.');
  const sourceCommit =
    (await git(source.cwd, 'rev-parse', `${sourceHead}^{tree}`)) === tree
      ? sourceHead
      : await git(source.cwd, 'commit-tree', tree, '-p', sourceHead, '-m', 'Checkpoint Intelli-Link run changes');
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
  await requireRevision(source.cwd, approved, await snapshot(run, target, await openRunCheckout(run, target)));
  if (await changes(target.cwd))
    throw conflict('The project checkout changed while preparing the merge. Review it and try again.', 'stale_review');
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

async function checkRevision(current) {
  try {
    await git(current.source, 'diff', '--no-ext-diff', '--no-textconv', '--check', current.base, current.tree, '--');
    return { passed: true, detail: 'No whitespace errors or new conflict markers.' };
  } catch (error) {
    if (error.code !== 2) throw error;
    return { passed: false, detail: error.stdout.trim().slice(0, 2000) };
  }
}

async function recoveryPreview(current) {
  const status = await git(
    current.source,
    'status',
    '--porcelain=v1',
    '-z',
    '--ignored=matching',
    '--untracked-files=normal',
    '--ignore-submodules=none',
  );
  const cleanTree = await git(current.source, 'rev-parse', `${current.sourceHead}^{tree}`);
  const canRemove = !status && cleanTree === current.tree && cleanTree === current.staged;
  return {
    canRemove,
    detail: canRemove
      ? `Removing ${current.source} keeps branch ${current.branch} at ${current.sourceHead}. Restore it with Git worktree add.`
      : 'Commit or move local files, including ignored files, before removing this worktree.',
  };
}

function reviewFeedback(current, message, items = []) {
  if (!Array.isArray(items) || items.length > 100) throw new ReviewError(400, 'Send at most 100 comments together.');
  const comments = items.map((item) => {
    const { path, line, text } = item || {};
    if (
      !current.files.includes(path) ||
      !Number.isSafeInteger(line) ||
      line < 1 ||
      typeof text !== 'string' ||
      !text.trim()
    ) {
      throw new ReviewError(400, 'Choose a changed file and line and enter a comment.');
    }
    return { id: randomUUID(), path, line, text: text.trim() };
  });
  const content = [
    message,
    comments.length && `Review comments on revision ${current.reviewId}`,
    ...comments.map((item) => `${item.path}:${item.line} — ${item.text}`),
  ]
    .filter(Boolean)
    .join('\n');
  if (!content || content.length > 16000) throw new ReviewError(400, 'Send a review under 16,000 characters.');
  return { content, comments };
}

function evidence(input) {
  const { kind, url } = input;
  if (['screenshot', 'ci'].includes(kind) && typeof url === 'string' && url.length <= 2048 && URL.canParse(url)) {
    const link = new URL(url);
    if (link.protocol === 'https:' && !link.username && !link.password) return { kind, url: link.href };
  }
  throw new ReviewError(400, 'Enter an HTTPS link for a screenshot or CI result.');
}

export function createWorkspaceReviewRoutes({
  store = () => null,
  getRun,
  removeRunWorktree,
  sendFeedback,
  withMutation = (_runId, action) => action(),
}) {
  const projectJobs = new Map();
  const runJobs = new Map();
  const approvals = new Map();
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
      if (
        typeof runId !== 'string' ||
        !runId ||
        !['prepare', 'compare', 'verify', 'evidence', 'resolve', 'merge', 'discard', 'feedback'].includes(action)
      ) {
        throw new ReviewError(400, 'Choose a run and a review action.');
      }
      const message = typeof input.message === 'string' ? input.message.trim() : '';
      if (action === 'feedback' && ((!message && !input.comments?.length) || message.length > 16000)) {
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
        if (action === 'feedback' && !input.reviewId && !input.comments) return await sendFeedback(run, message);
        const current = await snapshot(run, target, source);
        const history = store()?.reviewHistory(run.id) || [];
        function record(detail) {
          const entry = { action, reviewId: current.reviewId, tree: current.tree, at: Date.now(), ...detail };
          return store()?.recordReview(run.id, entry) || [entry];
        }
        function completed(result, detail) {
          try {
            const entries = record(detail);
            return store() ? { ...result, history: entries } : result;
          } catch {
            // A completed mutation must not be retried because logging failed.
            return { ...result, historyUnavailable: true };
          }
        }
        if (action === 'prepare') {
          approvals.set(current.reviewId, current);
          if (approvals.size > 128) approvals.delete(approvals.keys().next().value);
          return { ...current, history, recovery: await recoveryPreview(current) };
        }
        const approved = approvals.get(input.reviewId);
        if (
          action === 'merge' &&
          approved?.runId === run.id &&
          approved.merged &&
          approved.merged.commit === current.targetCommit
        ) {
          return { ...approved.merged, alreadyMerged: true };
        }
        await requireRevision(source.cwd, approved?.runId === run.id ? approved : null, current);
        if (action === 'discard') {
          const recovery = await recoveryPreview(current);
          if (!recovery.canRemove) throw conflict(recovery.detail, 'local_files');
          return completed(await removeRunWorktree(run.id), { branch: current.branch });
        }
        if (action === 'feedback') {
          const { content, comments } = reviewFeedback(current, message, input.comments);
          return completed(await sendFeedback(run, content), { comments, message });
        }
        if (action === 'resolve') {
          const found = history.some((entry) => entry.comments?.some((comment) => comment.id === input.commentId));
          if (!found) throw new ReviewError(400, 'Choose a review comment.');
          return { history: record({ commentId: input.commentId }) };
        }
        if (action === 'compare') {
          const previous = history.find((entry) => entry.reviewId === input.previousReviewId);
          const from = input.previousReviewId ? previous?.tree : current.base;
          if (!commitId.test(from)) throw conflict('That earlier revision is no longer available.');
          const diff = await git(source.cwd, 'diff', '--no-ext-diff', '--no-textconv', from, current.tree, '--');
          return { diff };
        }
        if (action === 'verify') {
          const check = await checkRevision(current);
          return { check, history: record({ check }) };
        }
        if (action === 'evidence') return { history: record(evidence(input)) };
        const result = await mergeRun(run, target, source, approved);
        approved.merged = result;
        return completed(result, { commit: result.commit });
      });
      return { status: 200, data: { ...result, ok: true, action, runId } };
    } catch (error) {
      const detail = error.stderr?.trim() || error.message || 'The review could not be completed.';
      const code = typeof error.code === 'string' && error instanceof ReviewError ? error.code : undefined;
      return {
        status: error.status || 409,
        data: {
          error: detail.slice(0, 1500),
          ...(code && { code }),
          ...(code === 'stale_review' && { changedPaths: error.changedPaths || [] }),
        },
      };
    }
  }

  return { handle, isReviewing: (runId) => runJobs.has(runId) };
}
