import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';

import { createWorkspaceReviewRoutes } from './workspace-review.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8' }).trim();

async function createProject(t, callbacks = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'workspace-review-'));
  t.after(() => rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const root = join(parent, 'project');
  await mkdir(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Integration Test');
  git(root, 'config', 'user.email', 'review@example.test');
  git(root, 'config', 'core.autocrlf', 'false');
  await writeFile(join(root, 'README.md'), 'Initial content\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'Initial commit');

  const runs = new Map();
  const routes = createWorkspaceReviewRoutes({ getRun: (id) => runs.get(id), ...callbacks });
  function createRun() {
    const id = randomUUID();
    const branch = `intelli-link/${id}`;
    const cwd = join(dirname(root), `${basename(root)}-agent-${id.slice(0, 8)}`);
    const baseBranch = git(root, 'symbolic-ref', 'HEAD');
    const baseCommit = git(root, 'rev-parse', 'HEAD');
    git(root, 'worktree', 'add', '-qb', branch, cwd, baseCommit);
    const run = { id, branch, cwd, repoRoot: root, state: 'completed', baseBranch, baseCommit };
    runs.set(id, run);
    return run;
  }

  function review(run, action, fields = {}) {
    return routes.handle(
      'POST',
      '/workspace/review',
      new URLSearchParams(),
      JSON.stringify({
        runId: run.id,
        action,
        ...fields,
      }),
    );
  }

  return { root, routes, createRun, review };
}

async function commitFile(cwd, file, text) {
  await writeFile(join(cwd, file), text);
  git(cwd, 'add', '--', file);
  git(cwd, 'commit', '-qm', `Edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
}

test('a finished run merges into its recorded target and can be retried safely', async (t) => {
  const { root, createRun, review } = await createProject(t);
  const run = createRun();
  const commit = await commitFile(run.cwd, 'result.txt', 'Agent result\n');

  const result = await review(run, 'merge', { cwd: root, branch: 'ignored-request-value' });

  assert.deepEqual(result, {
    status: 200,
    data: { ok: true, action: 'merge', runId: run.id, commit, branch: 'main', alreadyMerged: false },
  });
  assert.equal(git(root, 'rev-parse', 'HEAD'), commit);
  assert.equal(git(root, 'show', 'HEAD:result.txt'), 'Agent result');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal((await review(run, 'merge')).data.alreadyMerged, true);
});

test('parallel merges enter the project in request order and a conflict leaves it clean', async (t) => {
  const { root, createRun, review } = await createProject(t);
  const first = createRun();
  const conflict = createRun();
  const last = createRun();
  const firstCommit = await commitFile(first.cwd, 'README.md', 'First edit\n');
  await writeFile(join(conflict.cwd, 'README.md'), 'Conflicting edit\n');
  const lastCommit = await commitFile(last.cwd, 'last.txt', 'Last edit\n');

  const results = await Promise.all([
    review(first, 'merge'),
    review(conflict, 'merge', { includeUncommitted: true }),
    review(last, 'merge'),
  ]);

  assert.deepEqual(
    results.map((result) => result.status),
    [200, 409, 200],
  );
  assert.equal(results[0].data.commit, firstCommit);
  assert.equal(results[1].data.code, 'merge_conflict');
  assert.match(results[1].data.error, /conflict/i);
  assert.equal(git(root, 'rev-parse', 'HEAD^1'), firstCommit);
  assert.equal(git(root, 'rev-parse', 'HEAD^2'), lastCommit);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(git(root, 'show', 'HEAD:README.md'), 'First edit');
  assert.equal(git(conflict.cwd, 'show', 'HEAD:README.md'), 'Conflicting edit');
  assert.equal(git(conflict.cwd, 'status', '--porcelain'), '');
});

test('merging saved run changes requires confirmation and checkpoints the run branch', async (t) => {
  const { root, createRun, review } = await createProject(t);
  const run = createRun();
  await writeFile(join(run.cwd, 'staged.txt'), 'Staged file\n');
  git(run.cwd, 'add', 'staged.txt');
  await writeFile(join(run.cwd, 'README.md'), 'Unstaged edit\n');
  await writeFile(join(run.cwd, 'untracked.txt'), 'Untracked file\n');

  const unconfirmed = await review(run, 'merge');

  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.data.code, 'run_changes');
  assert.equal(git(root, 'rev-parse', 'HEAD'), run.baseCommit);
  assert.equal(git(run.cwd, 'rev-parse', 'HEAD'), run.baseCommit);

  const confirmed = await review(run, 'merge', { includeUncommitted: true });

  assert.equal(confirmed.status, 200, JSON.stringify(confirmed));
  assert.equal(git(run.cwd, 'rev-parse', 'HEAD'), confirmed.data.commit);
  assert.equal(git(run.cwd, 'status', '--porcelain'), '');
  assert.equal(git(root, 'show', 'HEAD:README.md'), 'Unstaged edit');
  assert.equal(git(root, 'show', 'HEAD:staged.txt'), 'Staged file');
  assert.equal(git(root, 'show', 'HEAD:untracked.txt'), 'Untracked file');
});

test('feedback and discard use the registered run and share the file mutation guard', async (t) => {
  const events = [];
  let insideMutation = false;
  const { routes, createRun, review } = await createProject(t, {
    withMutation: async (id, action) => {
      assert.equal(insideMutation, false);
      assert.equal(routes.isReviewing(id), true);
      insideMutation = true;
      try {
        return await action();
      } finally {
        insideMutation = false;
      }
    },
    sendFeedback: async (selected, text) => {
      assert.equal(insideMutation, true);
      events.push(['feedback', selected.id, text]);
      return { turnId: 'next-turn' };
    },
    removeRunWorktree: async (id) => {
      assert.equal(insideMutation, true);
      events.push(['discard', id]);
      run.worktreeRemoved = true;
      return { removed: true, branch: run.branch };
    },
  });
  const run = createRun();
  delete run.repoRoot; // Earlier external-provider runs only saved the generated worktree path.
  run.state = 'working';
  assert.equal((await review(run, 'discard')).status, 409);
  run.state = 'completed';
  assert.equal((await review(run, 'feedback', { message: '   ' })).status, 400);
  assert.equal((await review(run, 'feedback', { message: '  Please add tests.  ' })).data.turnId, 'next-turn');
  assert.equal((await review(run, 'discard')).data.removed, true);
  assert.equal((await review(run, 'discard')).data.removed, true);
  assert.deepEqual(events, [
    ['feedback', run.id, 'Please add tests.'],
    ['discard', run.id],
  ]);
  assert.equal(routes.isReviewing(run.id), false);
});

test('the original target and an unchanged run checkout are required for integration', async (t) => {
  const { root, createRun, review } = await createProject(t);
  const run = createRun();
  const commit = await commitFile(run.cwd, 'result.txt', 'Agent result\n');
  git(root, 'switch', '-qc', 'other');

  assert.match((await review(run, 'merge')).data.error, /Check out main/);
  git(root, 'switch', '-q', 'main');
  await writeFile(join(root, 'local.txt'), 'Project owner file\n');
  assert.match((await review(run, 'merge')).data.error, /Commit or stash/);
  await rm(join(root, 'local.txt'));

  git(run.cwd, 'switch', '-q', '--detach');
  assert.match((await review(run, 'merge')).data.error, /different branch/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), run.baseCommit);
  assert.equal(git(run.cwd, 'rev-parse', 'HEAD'), commit);
});
