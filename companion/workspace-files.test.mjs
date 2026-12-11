import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkspaceFileRoutes } from './workspace-files.mjs';

async function fixture(t, options = {}) {
  // The real resolver hands over canonical paths. CI temp folders can be 8.3 short names (RUNNER~1).
  const root = await realpath(await mkdtemp(join(tmpdir(), 'intelli-workspace-files-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  function git(...args) {
    return execFileSync('git', ['-C', root, '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8' }).trim();
  }
  const routes = createWorkspaceFileRoutes({
    resolveTarget: async ({ cwd, runId }) => {
      assert.equal(cwd, root);
      return {
        root: options.path ? join(root, options.path) : root,
        writable: options.writable?.() ?? true,
        baseRef: runId === 'agent' ? base : undefined,
      };
    },
    withWrite: options.withWrite,
  });
  let base;
  return {
    root,
    git,
    setBase: () => (base = git('rev-parse', 'HEAD')),
    read: (route, params) => routes.handle('GET', `/workspace/${route}`, new URLSearchParams({ cwd: root, ...params })),
    save: (params) =>
      routes.handle('PUT', '/workspace/file', new URLSearchParams(), JSON.stringify({ cwd: root, ...params })),
  };
}

function initializeGit(git) {
  git('init', '-q');
  git('config', 'user.name', 'Workspace test');
  git('config', 'user.email', 'workspace@example.test');
}

test('run changes include committed edits, staged and unstaged edits, and new files', async (t) => {
  const { root, git, setBase, read } = await fixture(t);
  initializeGit(git);
  await writeFile(join(root, 'read me.txt'), 'base\n');
  await writeFile(join(root, 'working.txt'), 'before\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  setBase();
  await writeFile(join(root, 'read me.txt'), 'base\ncommitted\n');
  git('add', 'read me.txt');
  git('commit', '-qm', 'agent edit');
  await writeFile(join(root, 'working.txt'), 'staged\n');
  git('add', 'working.txt');
  await writeFile(join(root, 'working.txt'), 'staged\nunstaged\n');
  await writeFile(join(root, 'new.txt'), 'new\n');

  const changes = await read('changes', { runId: 'agent' });
  assert.equal(changes.status, 200);
  assert.deepEqual(
    changes.data.files.map(({ path, status, added, removed }) => [path, status, added, removed]),
    [
      ['new.txt', 'untracked', 1, 0],
      ['read me.txt', 'modified', 1, 0],
      ['working.txt', 'modified', 2, 1],
    ],
  );
  const diff = await read('diff', { path: 'read me.txt', runId: 'agent' });
  assert.equal(diff.status, 200);
  assert.match(diff.data.diff, /^\+committed$/m);
  assert.equal(diff.data.text, 'base\ncommitted\n');
  assert.equal(diff.data.originalText, 'base\n');
});

test('diffs stay in the selected folder and support renamed, untracked, binary and large files', async (t) => {
  const { root, git, read } = await fixture(t, { path: 'selected' });
  initializeGit(git);
  const folder = join(root, 'selected');
  await mkdir(folder);
  await writeFile(join(root, 'sibling.txt'), 'outside change scope\n');
  await writeFile(join(folder, 'old.txt'), 'lines\nfor\nrename\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  await rename(join(folder, 'old.txt'), join(folder, 'renamed.txt'));
  await writeFile(join(root, 'sibling.txt'), 'modified\n');
  await writeFile(join(folder, 'large.txt'), Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
  await writeFile(join(folder, 'binary.txt'), Buffer.from([97, 0, 98]));
  await writeFile(join(folder, 'literal[1].txt'), 'new line\n');
  git('add', 'selected/old.txt', 'selected/renamed.txt');
  const listed = await read('changes');
  assert.equal(listed.status, 200);
  assert.deepEqual(
    listed.data.files.map(({ path, status, oldPath }) => [path, status, oldPath]),
    [
      ['binary.txt', 'untracked', undefined],
      ['large.txt', 'untracked', undefined],
      ['literal[1].txt', 'untracked', undefined],
      ['renamed.txt', 'renamed', 'old.txt'],
    ],
  );
  const renamed = await read('diff', { path: 'renamed.txt' });
  assert.match(renamed.data.diff, /^rename from old\.txt$/m);
  assert.equal(renamed.data.originalText, 'lines\nfor\nrename\n');
  assert.match((await read('diff', { path: 'literal[1].txt' })).data.diff, /^\+new line$/m);
  assert.equal((await read('diff', { path: 'binary.txt' })).data.state, 'binary');
  assert.equal((await read('diff', { path: 'large.txt' })).data.state, 'too-large');
  assert.equal((await read('file', { path: 'binary.txt' })).status, 415);
  assert.equal((await read('file', { path: 'large.txt' })).status, 413);
});

test('the editor checks path boundaries and edit access before replacing a file', async (t) => {
  let writable = true;
  const { root, read, save } = await fixture(t, {
    writable: () => writable,
    withWrite: async (_selector, action) => {
      writable = false;
      await action();
    },
  });
  const outside = await mkdtemp(join(tmpdir(), 'intelli-workspace-neighbor-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'notes.txt'), 'adjacent workspace\n');
  await writeFile(join(root, 'notes.txt'), 'selected workspace\n');
  await symlink(outside, join(root, 'linked'), 'junction');
  await link(join(outside, 'notes.txt'), join(root, 'hardlinked.txt'));
  assert.equal((await read('changes')).status, 422);
  assert.equal((await read('file', { path: '../notes.txt' })).status, 400);
  assert.equal((await read('file', { path: 'linked/notes.txt' })).status, 403);
  assert.equal((await read('file', { path: 'hardlinked.txt' })).status, 403);
  const first = await read('file', { path: 'notes.txt' });
  const busy = await save({ path: 'notes.txt', content: 'changed', revision: first.data.revision });
  assert.equal(busy.status, 409);
  assert.equal(busy.data.code, 'workspace_busy');
  assert.deepEqual((await read('file', { path: 'notes.txt' })).data, { ...first.data, writable: false });
  assert.deepEqual(
    (await read('tree')).data.entries.map(({ name }) => name),
    ['notes.txt'],
  );
});

test('a file can be edited and a stale editor revision cannot overwrite it', async (t) => {
  const { root, read, save } = await fixture(t, {
    withWrite: async (_selector, action) => {
      assert.deepEqual(await readdir(root), ['read me.txt']);
      return action();
    },
  });
  await writeFile(join(root, 'read me.txt'), '\uFEFFbase\r\n');
  const tree = await read('tree');
  assert.deepEqual(tree, {
    status: 200,
    data: { path: '', entries: [{ name: 'read me.txt', path: 'read me.txt', type: 'file' }] },
  });
  const first = await read('file', { path: 'read me.txt' });
  assert.equal(first.data.content, '\uFEFFbase\r\n');
  const saved = await save({ path: 'read me.txt', content: 'edited\r\n', revision: first.data.revision });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.content, 'edited\r\n');
  const stale = await save({ path: 'read me.txt', content: 'stale', revision: first.data.revision });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'stale_file');
  assert.deepEqual((await read('file', { path: 'read me.txt' })).data, saved.data);
});

test('review handles a fresh repository, a deleted directory and staged edits undone in the working copy', async (t) => {
  const { root, git, read } = await fixture(t);
  initializeGit(git);
  await mkdir(join(root, 'old'));
  await writeFile(join(root, 'old', 'file.txt'), 'delete me\n');
  await writeFile(join(root, 'keep.txt'), 'base\n');
  git('add', '.');
  const initial = await read('changes');
  assert.equal(initial.status, 200);
  assert.deepEqual(
    initial.data.files.map(({ path, status }) => [path, status]),
    [
      ['keep.txt', 'added'],
      ['old/file.txt', 'added'],
    ],
  );

  git('commit', '-qm', 'base');
  await rm(join(root, 'old'), { recursive: true });
  await writeFile(join(root, 'keep.txt'), 'staged edit\n');
  git('add', 'keep.txt');
  await writeFile(join(root, 'keep.txt'), 'base\n');
  const listed = await read('changes');
  assert.deepEqual(
    listed.data.files.map(({ path, status, added, removed }) => [path, status, added, removed]),
    [
      ['keep.txt', 'modified', 1, 1],
      ['old/file.txt', 'deleted', 0, 1],
    ],
  );
  assert.match((await read('diff', { path: 'keep.txt' })).data.diff, /^\+staged edit$/m);
  const deleted = await read('diff', { path: 'old/file.txt' });
  assert.equal(deleted.status, 200);
  assert.match(deleted.data.diff, /^-delete me$/m);
  assert.equal(deleted.data.text, '');
});

test('the preview route serves bounded bytes for supported image and PDF formats', async (t) => {
  const { root, read } = await fixture(t);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRlcAAAAASUVORK5CYII=';
  await writeFile(join(root, 'pixel.PNG'), Buffer.from(png, 'base64'));
  await writeFile(join(root, 'drawing.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>');
  await writeFile(join(root, 'wrong.svg'), '<html><svg></svg></html>');
  await writeFile(join(root, 'doctype.svg'), '<!DOCTYPE svg><svg></svg>');
  await writeFile(join(root, 'report.pdf'), '%PDF-1.7\n');
  await writeFile(join(root, 'broken.png'), 'plain text');
  await writeFile(join(root, 'oversize.png'), Buffer.alloc(8 * 1024 * 1024 + 1));
  await writeFile(join(root, 'notes.txt'), 'ordinary text');

  const pixel = await read('preview', { path: 'pixel.PNG' });
  assert.equal(pixel.status, 200);
  assert.deepEqual(
    { path: pixel.data.path, mime: pixel.data.mime, data: pixel.data.data },
    { path: 'pixel.PNG', mime: 'image/png', data: png },
  );
  assert.match(pixel.data.revision, /^\d+(?:\.\d+)?:\d+$/);
  const pixelMeta = await read('preview', { path: 'pixel.PNG', meta: '1' });
  assert.deepEqual(pixelMeta.data, { path: 'pixel.PNG', mime: 'image/png', revision: pixel.data.revision });
  assert.equal((await read('preview', { path: 'drawing.svg' })).data.mime, 'image/svg+xml');
  assert.equal((await read('preview', { path: 'wrong.svg' })).status, 415);
  assert.equal((await read('preview', { path: 'doctype.svg' })).status, 415);
  assert.equal((await read('preview', { path: 'report.pdf' })).data.mime, 'application/pdf');
  assert.equal((await read('preview', { path: 'broken.png' })).status, 415);
  assert.equal((await read('preview', { path: 'notes.txt' })).status, 415);
  assert.equal((await read('preview', { path: 'oversize.png' })).status, 413);
  assert.equal((await read('preview', { path: '../pixel.PNG' })).status, 400);

  await link(join(root, 'pixel.PNG'), join(root, 'copy.png'));
  assert.equal((await read('preview', { path: 'copy.png' })).status, 403);
});

test('the preview route recognizes the other supported image headers', async (t) => {
  const { root, read } = await fixture(t);
  const fixtures = [
    ['image.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
    ['image.gif', Buffer.from('GIF89a'), 'image/gif'],
    ['image.webp', Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8X'), 'image/webp'],
    ['image.bmp', Buffer.concat([Buffer.from('BM'), Buffer.alloc(24)]), 'image/bmp'],
    ['image.avif', Buffer.from('\u0000\u0000\u0000\u0014ftypmif1\u0000\u0000\u0000\u0000avif'), 'image/avif'],
    ['image.ico', Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0]), Buffer.alloc(16)]), 'image/x-icon'],
  ];
  for (const [path, bytes, mime] of fixtures) {
    await writeFile(join(root, path), bytes);
    const preview = await read('preview', { path });
    assert.equal(preview.status, 200, path);
    assert.equal(preview.data.mime, mime, path);
    assert.deepEqual(Buffer.from(preview.data.data, 'base64'), bytes, path);
  }
});
