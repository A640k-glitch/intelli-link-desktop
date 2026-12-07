import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { launchRun, onRunEvent, removeRunWorktree } from './agent-runs.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { windowsHide: true, encoding: 'utf8' });

test('a finished run can remove its worktree and keeps its branch', async () => {
  const base = await mkdtemp(join(tmpdir(), 'il-worktree-'));
  const repo = join(base, 'repo');
  try {
    execFileSync('git', ['init', '-q', repo], { windowsHide: true });
    await writeFile(join(repo, 'README.md'), '# fixture\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init');
    const rpc = async method => method === 'thread/start' ? { thread: { id: 'wt-thread' }, model: 'm' } : { turn: { id: 'wt-turn' } };
    const run = await launchRun({ task: 'Edit nothing.', cwd: repo, worktree: true }, rpc, '');
    assert.ok(existsSync(run.cwd), 'the worktree exists while the run is open');
    await assert.rejects(removeRunWorktree(run.id), /still working/);

    onRunEvent('turn/completed', { threadId: 'wt-thread', turn: { status: 'completed' } });
    const result = await removeRunWorktree(run.id);
    assert.equal(result.removed, true);
    assert.ok(!existsSync(run.cwd), 'the worktree folder is gone');
    assert.match(git(repo, 'branch', '--list', run.branch), new RegExp(run.branch.replace('/', '\\/')));
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('a worktree whose empty folder is briefly held by another process is still removed', async () => {
  const base = await mkdtemp(join(tmpdir(), 'il-worktree-held-'));
  const repo = join(base, 'repo');
  try {
    execFileSync('git', ['init', '-q', repo], { windowsHide: true });
    await writeFile(join(repo, 'README.md'), '# fixture\n');
    git(repo, 'add', '.');
    git(repo, '-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'init');
    const rpc = async method => method === 'thread/start' ? { thread: { id: 'held-thread' }, model: 'm' } : { turn: { id: 'held-turn' } };
    const run = await launchRun({ task: 'Edit nothing.', cwd: repo, worktree: true }, rpc, '');
    onRunEvent('turn/completed', { threadId: 'held-thread', turn: { status: 'completed' } });
    // Like a Codex process whose working directory is the run folder.
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { cwd: run.cwd, stdio: 'ignore' });
    await new Promise(resolve => setTimeout(resolve, 300));
    const result = await removeRunWorktree(run.id);
    assert.equal(result.removed, true);
    await new Promise(resolve => holder.exitCode !== null ? resolve() : holder.on('exit', resolve));
    assert.ok(!existsSync(run.cwd), 'the folder is gone once the holder lets go');
    assert.doesNotMatch(git(repo, 'worktree', 'list'), /agent-/);
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
