import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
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

test('changes include recent commit file history and diff supports inspecting a commit file', async (t) => {
  const { root, git, read } = await fixture(t);
  initializeGit(git);
  await writeFile(join(root, 'alpha.txt'), 'one\ntwo\n');
  git('add', '.');
  git('commit', '-qm', 'Initial commit');
  const firstHash = git('rev-parse', 'HEAD');

  await writeFile(join(root, 'alpha.txt'), 'one\ntwo\nthree\n');
  await writeFile(join(root, 'beta.txt'), 'brand new\n');
  git('add', '.');
  git('commit', '-qm', 'Update alpha and add beta');
  const secondHash = git('rev-parse', 'HEAD');

  const clean = await read('changes');
  assert.equal(clean.status, 200);
  assert.deepEqual(clean.data.files, []);
  assert.equal(clean.data.commits.length, 2);
  assert.equal(clean.data.commits[0].hash, secondHash);
  assert.equal(clean.data.commits[0].shortHash, secondHash.slice(0, 7));
  assert.equal(clean.data.commits[0].subject, 'Update alpha and add beta');
  assert.equal(typeof clean.data.commits[0].committedAt, 'number');
  assert.deepEqual(
    clean.data.commits[0].files.map((f) => [f.path, f.status, f.added, f.removed]),
    [
      ['alpha.txt', 'modified', 1, 0],
      ['beta.txt', 'added', 1, 0],
    ],
  );
  assert.equal(clean.data.commits[1].hash, firstHash);
  assert.deepEqual(
    clean.data.commits[1].files.map((f) => [f.path, f.status, f.added, f.removed]),
    [['alpha.txt', 'added', 2, 0]],
  );

  const secondDiff = await read('diff', { path: 'alpha.txt', commit: secondHash });
  assert.equal(secondDiff.status, 200);
  assert.equal(secondDiff.data.originalText, 'one\ntwo\n');
  assert.equal(secondDiff.data.text, 'one\ntwo\nthree\n');
  assert.match(secondDiff.data.diff, /^\+three$/m);

  const rootDiff = await read('diff', { path: 'alpha.txt', commit: firstHash });
  assert.equal(rootDiff.status, 200);
  assert.equal(rootDiff.data.originalText, '');
  assert.equal(rootDiff.data.text, 'one\ntwo\n');
  assert.match(rootDiff.data.diff, /^\+one$/m);

  assert.equal((await read('diff', { path: 'alpha.txt', commit: 'not-a-sha' })).status, 400);
});

test('large untracked files keep their mtimeMs in changes', async (t) => {
  const { root, git, read } = await fixture(t);
  initializeGit(git);
  await writeFile(join(root, 'huge-untracked.txt'), Buffer.alloc(2 * 1024 * 1024 + 64, 'a'));
  const result = await read('changes');
  assert.equal(result.status, 200);
  const entry = result.data.files.find((file) => file.path === 'huge-untracked.txt');
  assert.ok(entry);
  assert.equal(entry.added, null);
  assert.equal(entry.removed, null);
  assert.equal(typeof entry.mtimeMs, 'number');
});

function buildMinimalZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, deflate = true } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const payload = deflate ? deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }
  const cdSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

test('preview parses valid docx documents into structured blocks and rejects fake docx files', async (t) => {
  const { root, read } = await fixture(t);
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Project Brief</w:t></w:r></w:p>
    <w:p><w:r><w:t>Plain and </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t> italic</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>Second item</w:t></w:r></w:p>
    <w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>Col A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Col B</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>1 &amp; 2</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Done</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
  </w:body>
</w:document>`;
  await writeFile(join(root, 'brief.docx'), buildMinimalZip([{ name: 'word/document.xml', data: documentXml }]));
  await writeFile(join(root, 'fake.docx'), 'not a zip file');

  const ok = await read('preview', { path: 'brief.docx' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.deepEqual(ok.data.blocks, [
    { type: 'heading', level: 1, runs: [{ text: 'Project Brief' }] },
    {
      type: 'paragraph',
      runs: [{ text: 'Plain and ' }, { text: 'bold', bold: true }, { text: ' italic', italic: true }],
    },
    { type: 'list', items: [[{ text: 'First item' }], [{ text: 'Second item' }]] },
    {
      type: 'table',
      rows: [
        [[{ text: 'Col A' }], [{ text: 'Col B' }]],
        [[{ text: '1 & 2' }], [{ text: 'Done' }]],
      ],
    },
  ]);

  const bad = await read('preview', { path: 'fake.docx' });
  assert.equal(bad.status, 415);
});

test('missing files and removed workspace folders return specific 404 errors instead of generic unavailable', async (t) => {
  const { root, git, read } = await fixture(t);
  initializeGit(git);
  await writeFile(join(root, 'empty-new.txt'), '');

  const missingFile = await read('file', { path: 'does-not-exist.md' });
  assert.equal(missingFile.status, 404);
  assert.equal(missingFile.data.code, 'file_not_found');
  assert.notEqual(missingFile.data.error, 'The requested workspace data is unavailable.');
  assert.match(missingFile.data.error, /not found/i);

  const missingPreview = await read('preview', { path: 'missing.png' });
  assert.equal(missingPreview.status, 404);
  assert.equal(missingPreview.data.code, 'file_not_found');

  const emptyDiff = await read('diff', { path: 'empty-new.txt' });
  assert.equal(emptyDiff.status, 200);
  assert.equal(emptyDiff.data.emptyNewFile, true);

  await rm(root, { recursive: true, force: true });
  const goneTree = await read('tree');
  assert.equal(goneTree.status, 404);
  assert.equal(goneTree.data.code, 'workspace_not_found');
  assert.match(goneTree.data.error, /no longer on disk/i);
});
