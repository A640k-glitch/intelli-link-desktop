import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { openStateStore } from './state-store.mjs';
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

  const { reviewId } = (await review(run, 'prepare')).data;
  const result = await review(run, 'merge', { reviewId, cwd: root, branch: 'ignored-request-value' });

  assert.deepEqual(result, {
    status: 200,
    data: { ok: true, action: 'merge', runId: run.id, commit, branch: 'main', alreadyMerged: false },
  });
  assert.equal(git(root, 'rev-parse', 'HEAD'), commit);
  assert.equal(git(root, 'show', 'HEAD:result.txt'), 'Agent result');
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal((await review(run, 'merge', { reviewId })).data.alreadyMerged, true);
});

test('parallel approvals go stale in request order and a reviewed conflict leaves both checkouts intact', async (t) => {
  const { root, createRun, review } = await createProject(t);
  const first = createRun();
  const conflict = createRun();
  const last = createRun();
  const firstCommit = await commitFile(first.cwd, 'README.md', 'First edit\n');
  await writeFile(join(conflict.cwd, 'README.md'), 'Conflicting edit\n');
  const lastCommit = await commitFile(last.cwd, 'last.txt', 'Last edit\n');

  const runs = [first, conflict, last];
  const previews = await Promise.all(runs.map((run) => review(run, 'prepare')));
  const results = await Promise.all(
    runs.map((run, i) => review(run, 'merge', { reviewId: previews[i].data.reviewId })),
  );

  assert.deepEqual(
    results.map((result) => result.status),
    [200, 409, 409],
  );
  assert.equal(results[0].data.commit, firstCommit);
  assert.equal(results[1].data.code, 'stale_review');
  assert.deepEqual(results[2].data.changedPaths, ['README.md']);
  const retry = await review(conflict, 'merge', { reviewId: (await review(conflict, 'prepare')).data.reviewId });
  assert.equal(retry.data.code, 'merge_conflict');
  assert.match(retry.data.error, /conflict/i);
  assert.equal((await review(last, 'merge', { reviewId: (await review(last, 'prepare')).data.reviewId })).status, 200);
  assert.equal(git(root, 'rev-parse', 'HEAD^1'), firstCommit);
  assert.equal(git(root, 'rev-parse', 'HEAD^2'), lastCommit);
  assert.equal(git(root, 'status', '--porcelain'), '');
  assert.equal(git(root, 'show', 'HEAD:README.md'), 'First edit');
  assert.equal(git(conflict.cwd, 'show', 'HEAD:README.md'), 'Initial content');
  assert.equal(git(conflict.cwd, 'status', '--porcelain'), 'M README.md');
});

test('approval covers every saved path, rejects later additions and leaves the run index intact', async (t) => {
  const { root, createRun, review } = await createProject(t);
  const run = createRun();
  await writeFile(join(run.cwd, 'staged.txt'), 'Staged file\n');
  git(run.cwd, 'add', 'staged.txt');
  await writeFile(join(run.cwd, 'README.md'), 'Unstaged edit\n');
  await writeFile(join(run.cwd, 'untracked.txt'), 'Untracked file\n');

  const index = git(run.cwd, 'ls-files', '--stage');
  const preview = await review(run, 'prepare');
  assert.equal(preview.status, 200, JSON.stringify(preview));
  assert.deepEqual(preview.data.files, ['README.md', 'staged.txt', 'untracked.txt']);
  const unconfirmed = await review(run, 'merge', { includeUncommitted: true });

  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.data.code, 'review_required');
  assert.equal(git(root, 'rev-parse', 'HEAD'), run.baseCommit);
  assert.equal(git(run.cwd, 'rev-parse', 'HEAD'), run.baseCommit);

  await writeFile(join(run.cwd, 'later.txt'), 'Unapproved\n');
  const stale = await review(run, 'merge', { reviewId: preview.data.reviewId });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'stale_review');
  assert.deepEqual(stale.data.changedPaths, ['later.txt']);
  assert.equal(git(root, 'rev-parse', 'HEAD'), run.baseCommit);
  assert.equal(git(run.cwd, 'ls-files', '--stage'), index);
  const { reviewId } = (await review(run, 'prepare')).data;
  const confirmed = await review(run, 'merge', { reviewId });

  assert.equal(confirmed.status, 200, JSON.stringify(confirmed));
  assert.equal(git(run.cwd, 'rev-parse', 'HEAD'), run.baseCommit);
  assert.equal(git(run.cwd, 'ls-files', '--stage'), index);
  assert.equal(git(root, 'show', 'HEAD:later.txt'), 'Unapproved');
  assert.equal((await review(run, 'merge', { reviewId })).data.alreadyMerged, true);
  assert.equal(git(root, 'show', 'HEAD:README.md'), 'Unstaged edit');
  assert.equal(git(root, 'show', 'HEAD:staged.txt'), 'Staged file');
  assert.equal(git(root, 'show', 'HEAD:untracked.txt'), 'Untracked file');
});

test('same-size edits, index-only edits, renames, removals and branch moves all invalidate approval', async (t) => {
  const { root, createRun, review } = await createProject(t);
  const run = createRun();
  const file = join(run.cwd, 'example.txt');
  await writeFile(file, 'aaa');
  const { reviewId } = (await review(run, 'prepare')).data;
  async function stale(paths) {
    const result = await review(run, 'merge', { reviewId });
    assert.equal(result.data.code, 'stale_review', JSON.stringify(result));
    assert.deepEqual(result.data.changedPaths.sort(), paths);
    assert.equal(git(root, 'rev-parse', 'HEAD'), run.baseCommit);
  }
  await writeFile(file, 'bbb');
  await stale(['example.txt']);
  git(run.cwd, 'add', 'example.txt');
  await writeFile(file, 'aaa');
  await stale(['example.txt']);
  git(run.cwd, 'restore', '--staged', 'example.txt');
  await rm(file);
  await stale(['example.txt']);
  git(run.cwd, 'mv', 'README.md', 'new name.md');
  await stale(['README.md', 'example.txt', 'new name.md']);
  git(run.cwd, 'switch', '-qc', 'different');
  await stale([]);
});

test('checks and evidence survive restart, go stale on edits and show the exact revision diff', async (t) => {
  let store;
  t.after(() => store?.close());
  const { root, createRun, review } = await createProject(t, { store: () => store });
  const path = join(dirname(root), 'history.sqlite');
  store = openStateStore(path);
  const run = createRun();
  const file = join(run.cwd, 'README.md');
  await writeFile(file, 'Revision one\n');
  const first = (await review(run, 'prepare')).data;
  const result = await review(run, 'verify', { reviewId: first.reviewId });
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.equal(result.data.check.passed, true);
  for (const kind of ['screenshot', 'ci']) {
    const item = await review(run, 'evidence', { reviewId: first.reviewId, kind, url: 'https://example.org/result' });
    assert.equal(item.status, 200);
  }
  store.close();
  store = openStateStore(path);
  await writeFile(file, 'Revision two  \n');
  assert.equal((await review(run, 'verify', { reviewId: first.reviewId })).data.code, 'stale_review');
  const next = (await review(run, 'prepare')).data;
  assert.equal(next.history.length, 3);
  assert.ok(next.history.every((item) => item.reviewId === first.reviewId));
  const compared = await review(run, 'compare', { reviewId: next.reviewId, previousReviewId: first.reviewId });
  assert.match(compared.data.diff, /-Revision one\n\+Revision two/);
  const failed = await review(run, 'verify', { reviewId: next.reviewId });
  assert.equal(failed.data.check.passed, false);
  assert.match(failed.data.check.detail, /README.md/);
});

test('two file comments form one revision-specific turn, and recovery refuses uncommitted or ignored work', async (t) => {
  const turns = [];
  let discarded = false;
  const { createRun, review } = await createProject(t, {
    sendFeedback: async (_, text) => {
      turns.push(text);
      return { turnId: 'turn' };
    },
    removeRunWorktree: () => {
      discarded = true;
    },
  });
  const run = createRun();
  await writeFile(join(run.cwd, 'README.md'), 'changed\n');
  await writeFile(join(run.cwd, 'more.txt'), 'One\nTwo\n');
  const { reviewId, recovery } = (await review(run, 'prepare')).data;
  assert.equal(recovery.canRemove, false);
  const comments = [
    { path: 'README.md', line: 1, text: 'Fix this' },
    { path: 'more.txt', line: 2, text: 'Check spelling' },
  ];
  const sent = await review(run, 'feedback', { reviewId, comments });
  assert.equal(sent.status, 200, JSON.stringify(sent));
  assert.match(turns[0], /README.md:1.*Fix this/);
  assert.match(turns[0], /more.txt:2.*Check spelling/);
  assert.ok(turns[0].includes(reviewId));
  assert.equal((await review(run, 'discard', { reviewId })).status, 409);
  await writeFile(join(run.cwd, '.gitignore'), 'personal.txt\n');
  git(run.cwd, 'add', '-A');
  git(run.cwd, 'commit', '-qm', 'Save changes');
  assert.equal((await review(run, 'feedback', { reviewId, comments })).data.code, 'stale_review');
  assert.equal(turns.length, 1);
  const clean = (await review(run, 'prepare')).data;
  assert.equal(clean.recovery.canRemove, true);
  await writeFile(join(run.cwd, 'personal.txt'), 'Local only');
  assert.equal((await review(run, 'discard', { reviewId: clean.reviewId })).status, 409);
  assert.equal(discarded, false);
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
  const { reviewId } = (await review(run, 'prepare')).data;
  assert.equal((await review(run, 'discard', { reviewId })).data.removed, true);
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
  const { reviewId } = (await review(run, 'prepare')).data;
  git(root, 'switch', '-qc', 'other');

  assert.match((await review(run, 'merge', { reviewId })).data.error, /Check out main/);
  git(root, 'switch', '-q', 'main');
  await writeFile(join(root, 'local.txt'), 'Project owner file\n');
  assert.match((await review(run, 'merge', { reviewId })).data.error, /Commit or stash/);
  await rm(join(root, 'local.txt'));

  git(run.cwd, 'switch', '-q', '--detach');
  assert.match((await review(run, 'merge', { reviewId })).data.error, /different branch/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), run.baseCommit);
  assert.equal(git(run.cwd, 'rev-parse', 'HEAD'), commit);
});
