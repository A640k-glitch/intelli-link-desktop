import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
// 2 MiB: enough for the app's own largest source file (app.js, ~560 KB).
const maxFileBytes = 2 * 1024 * 1024;
const maxPreviewBytes = 8 * 1024 * 1024;
const maxGitBytes = 2 * 1024 * 1024;
const maxUntrackedBytes = 8 * 1024 * 1024;
const maxPathspecLength = 20_000;
const maxEntries = 2000;
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const emptyTrees = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
};
const statuses = { A: 'added', C: 'copied', D: 'deleted', M: 'modified', R: 'renamed', T: 'modified', U: 'unmerged' };

function routeError(status, message, code) {
  return Object.assign(new Error(message), { status, code });
}

function relativeParts(path, allowRoot = false) {
  if (path === '' && allowRoot) return [];
  if (typeof path !== 'string' || path.length > 4096 || isAbsolute(path)) {
    throw routeError(400, 'Choose a path inside the workspace.');
  }
  const parts = path.split('/');
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        /^\.git(?:[ .]*|~[0-9]+)$/i.test(part) ||
        /[\\:]/.test(part) ||
        [...part].some((character) => character.charCodeAt(0) < 32) ||
        (process.platform === 'win32' &&
          (/[ .]$/.test(part) ||
            /[<>"|?*]/.test(part) ||
            /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))),
    )
  ) {
    throw routeError(400, 'Choose a path inside the workspace.');
  }
  return parts;
}

function pathKey(path) {
  const normalized = normalize(path).replace(/[\\/]$/, '') || normalize(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

async function safePath(root, parts, { allowMissing = false, directory = false } = {}) {
  let path = root;
  let info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || pathKey(await realpath(path)) !== pathKey(path)) {
    throw routeError(403, 'The workspace folder has changed.');
  }
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const last = index === parts.length - 1;
    try {
      info = await lstat(path);
    } catch (error) {
      if (allowMissing && error.code === 'ENOENT') return { path: join(root, ...parts), info: null };
      throw error;
    }
    if (info.isSymbolicLink() || pathKey(await realpath(path)) !== pathKey(path)) {
      throw routeError(403, 'Linked paths are unavailable in the workspace.');
    }
    if (!last || directory) {
      if (!info.isDirectory()) {
        if (allowMissing) return { path: join(root, ...parts), info: null };
        throw routeError(404, 'Workspace folder not found.');
      }
    } else if (!info.isFile() || info.nlink !== 1) {
      if (info.isDirectory() && allowMissing) return { path, info: null };
      throw routeError(403, 'Only regular workspace files can be opened.');
    }
  }
  return { path, info };
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

function textResult(buffer) {
  if (buffer.length > maxFileBytes) return { state: 'too-large' };
  if (buffer.includes(0)) return { state: 'binary' };
  try {
    return { state: 'text', text: decode.decode(buffer) };
  } catch {
    return { state: 'binary' };
  }
}

async function readWorkspaceBytes(root, parts, { allowMissing = false, maxBytes = maxFileBytes } = {}) {
  const { path, info } = await safePath(root, parts, { allowMissing });
  if (!info) return { buffer: Buffer.alloc(0) };
  if (info.size > maxBytes) return { tooLarge: true };
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    const checked = await safePath(root, parts);
    if (!sameFile(opened, info) || !sameFile(opened, checked.info) || opened.nlink !== 1) {
      throw routeError(409, 'The file changed while it was being opened.');
    }
    const buffer = Buffer.alloc(opened.size + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!chunk.bytesRead) break;
      bytesRead += chunk.bytesRead;
    }
    if (bytesRead !== opened.size || !sameFile(opened, await handle.stat())) {
      throw routeError(409, 'The file changed while it was being read.');
    }
    return { buffer: buffer.subarray(0, bytesRead), info };
  } finally {
    await handle.close();
  }
}

async function readWorkspaceFile(root, parts, allowMissing = false) {
  const { buffer, info, tooLarge } = await readWorkspaceBytes(root, parts, { allowMissing });
  return tooLarge ? { state: 'too-large' } : { ...textResult(buffer), info };
}

function matchesBytes(buffer, value, offset = 0) {
  return buffer.subarray(offset, offset + value.length).equals(value);
}

function matchesAscii(buffer, marker, offset = 0) {
  return matchesBytes(buffer, Buffer.from(marker, 'ascii'), offset);
}

function isAvif(buffer) {
  if (buffer.length < 16 || !matchesAscii(buffer, 'ftyp', 4)) return false;
  const end = buffer.readUInt32BE();
  if (end < 16 || end > buffer.length || end % 4) return false;
  const avif = Buffer.from('avif').readUInt32BE();
  const avis = Buffer.from('avis').readUInt32BE();
  const mainBrand = buffer.readUInt32BE(8);
  if (mainBrand === avif || mainBrand === avis) return true;
  for (let offset = 16; offset < end; offset += 4) {
    const brand = buffer.readUInt32BE(offset);
    if (brand === avif || brand === avis) return true;
  }
  return false;
}

function isSvg(buffer) {
  let source;
  try {
    source = decode.decode(buffer);
  } catch {
    return false;
  }
  if (source.includes('\0') || /<!DOCTYPE/i.test(source)) return false;
  // Render this content only as an image. Exclude DTDs and match the first element, not a nested SVG.
  let prolog = source.slice(0, 64 * 1024).trimStart();
  if (/^<\?xml\s/.test(prolog)) {
    const end = prolog.indexOf('?>');
    if (end < 0) return false;
    prolog = prolog.slice(end + 2).trimStart();
  }
  while (prolog.startsWith('<!--')) {
    const end = prolog.indexOf('-->');
    if (end < 0) return false;
    prolog = prolog.slice(end + 3).trimStart();
  }
  return /^<svg(?:\s|\/?>)/.test(prolog);
}

const jpeg = { mime: 'image/jpeg', matches: (buffer) => matchesBytes(buffer, Buffer.from([0xff, 0xd8, 0xff])) };
const previewFormats = new Map([
  [
    '.png',
    {
      mime: 'image/png',
      matches: (buffer) =>
        matchesBytes(buffer, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && matchesAscii(buffer, 'IHDR', 12),
    },
  ],
  ['.jpg', jpeg],
  ['.jpeg', jpeg],
  [
    '.gif',
    { mime: 'image/gif', matches: (buffer) => matchesAscii(buffer, 'GIF87a') || matchesAscii(buffer, 'GIF89a') },
  ],
  [
    '.webp',
    {
      mime: 'image/webp',
      matches: (buffer) =>
        matchesAscii(buffer, 'RIFF') &&
        matchesAscii(buffer, 'WEBP', 8) &&
        ['VP8 ', 'VP8L', 'VP8X'].some((marker) => matchesAscii(buffer, marker, 12)),
    },
  ],
  ['.bmp', { mime: 'image/bmp', matches: (buffer) => buffer.length >= 26 && matchesAscii(buffer, 'BM') }],
  ['.svg', { mime: 'image/svg+xml', matches: isSvg }],
  ['.avif', { mime: 'image/avif', matches: isAvif }],
  [
    '.ico',
    {
      mime: 'image/x-icon',
      matches: (buffer) =>
        buffer.length >= 22 && matchesBytes(buffer, Buffer.from([0, 0, 1, 0])) && buffer.readUInt16LE(4) > 0,
    },
  ],
  [
    '.pdf',
    {
      mime: 'application/pdf',
      matches: (buffer) => /^%PDF-[12]\.\d(?:\r|\n)/.test(buffer.subarray(0, 12).toString('latin1')),
    },
  ],
]);

function previewRevision(info) {
  return `${info.mtimeMs}:${info.size}`;
}

async function filePreview(root, path, parts, meta = false) {
  const format = previewFormats.get(extname(path).toLowerCase());
  if (!format) throw routeError(415, 'This file type cannot be previewed in the workspace.', 'unsupported_preview');
  if (meta) {
    const { info } = await safePath(root, parts);
    return { path, mime: format.mime, revision: previewRevision(info) };
  }
  const { buffer, tooLarge, info } = await readWorkspaceBytes(root, parts, { maxBytes: maxPreviewBytes });
  if (tooLarge) throw routeError(413, 'This file is too large to preview. The limit is 8 MiB.', 'preview_too_large');
  if (!format.matches(buffer)) {
    throw routeError(415, 'The file contents do not match the preview format.', 'unverified_preview');
  }
  return {
    path,
    mime: format.mime,
    data: buffer.toString('base64'),
    revision: previewRevision(info),
  };
}

function gitCommand(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const config = ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false'];
  return async (args, { codes = [], maxBuffer = maxGitBytes } = {}) => {
    try {
      const { stdout } = await exec('git', [...config, '--literal-pathspecs', ...args], {
        cwd: root,
        encoding: 'buffer',
        env: {
          ...env,
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
        },
        maxBuffer,
        timeout: 5000,
        windowsHide: true,
      });
      return stdout;
    } catch (error) {
      if (codes.includes(error.code)) return error.stdout;
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        throw routeError(413, 'Git output exceeds the workspace limit.');
      }
      throw routeError(422, 'Git could not read this workspace.');
    }
  };
}

// Prefix and filter configuration change rarely, and every Git process on
// Windows costs more than reading a small file: share them across requests to
// the same repository for a short while. The base commit is always read again.
const contextCache = new Map();
const contextMaxAge = 30_000;

async function gitContext(target) {
  await safePath(target.root, [], { directory: true });
  const git = gitCommand(target.root);
  const key = pathKey(target.root);
  let cached = contextCache.get(key);
  if (!cached || Date.now() - cached.at > contextMaxAge) {
    const [gitPrefix, filterNames] = await Promise.all([
      git(['rev-parse', '--show-prefix'], { codes: [128] }),
      git(['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process|required)$'], {
        codes: [1],
      }),
    ]);
    if (!gitPrefix.length) throw routeError(422, 'Choose a folder inside a Git worktree to review changes.', 'not_git');
    const filters = new Set(
      filterNames
        .toString('utf8')
        .split('\0')
        .filter(Boolean)
        .map((name) => name.slice(0, name.lastIndexOf('.'))),
    );
    if (filters.size > 50) throw routeError(422, 'Too many Git filters are configured for this workspace.');
    cached = {
      at: Date.now(),
      prefix: gitPrefix.toString('utf8').replace(/\r?\n$/, ''),
      filterOptions: [...filters].flatMap((name) => [
        '-c',
        `${name}.clean=`,
        '-c',
        `${name}.process=`,
        '-c',
        `${name}.required=false`,
      ]),
    };
    contextCache.set(key, cached);
    if (contextCache.size > 20) contextCache.delete(contextCache.keys().next().value);
  }
  const { prefix, filterOptions } = cached;
  const base = (
    await git(['rev-parse', '--verify', '--end-of-options', `${target.baseRef || 'HEAD'}^{commit}`], {
      codes: target.baseRef ? [] : [128],
    })
  )
    .toString('utf8')
    .trim();
  let emptyBase = base;
  if (!emptyBase) {
    const objectFormat = (await git(['rev-parse', '--show-object-format'])).toString('utf8').trim();
    emptyBase = emptyTrees[objectFormat];
  }
  return {
    git: (args, options) => git([...filterOptions, ...args], options),
    prefix,
    base: emptyBase,
  };
}

const diffFlags = ['--relative', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--find-renames=50%'];

function numstat(buffer) {
  const stats = new Map();
  const fields = buffer.toString('utf8').split('\0');
  for (let index = 0; index < fields.length - 1; index++) {
    const entry = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[index]);
    if (!entry) continue;
    const [, added, removed, path] = entry;
    // With -z Git puts renamed paths in their own fields, old first.
    if (!path) index += 2;
    const target = path || fields[index];
    stats.set(
      target,
      added === '-'
        ? { added: null, removed: null, binary: true }
        : {
            added: Number(added),
            removed: Number(removed),
          },
    );
  }
  return stats;
}

function nameStatus(buffer) {
  const fields = buffer.toString('utf8').split('\0');
  const files = new Map();
  for (let index = 0; index < fields.length - 1; ) {
    const code = fields[index++][0];
    const name = fields[index++];
    const paired = code === 'R' || code === 'C';
    const path = paired ? fields[index++] : name;
    if (!files.has(path) || code === 'U') {
      files.set(path, { path, status: statuses[code] || 'modified', ...(paired ? { oldPath: name } : {}) });
    }
  }
  return files;
}

function statusRows(buffer, prefix) {
  const fields = buffer.toString('utf8').split('\0');
  const files = new Map();
  for (let index = 0; index < fields.length - 1; index++) {
    const entry = fields[index];
    const kind = entry[0];
    if (kind === '?') {
      const fullPath = entry.slice(2);
      if (fullPath.startsWith(prefix)) {
        const path = fullPath.slice(prefix.length);
        files.set(path, { path, status: 'untracked' });
      }
      continue;
    }
    const pathMatch = /^(?:1 (?:[^ ]+ ){7}|u (?:[^ ]+ ){9})([\s\S]+)$/.exec(entry);
    const fullPath = pathMatch?.[1];
    if (fullPath?.startsWith(prefix)) {
      const path = fullPath.slice(prefix.length);
      const code = entry[2] === '.' ? entry[3] : entry[2];
      files.set(path, { path, status: kind === 'u' ? 'unmerged' : statuses[code] || 'modified' });
    }
  }
  return files;
}

function usablePath(path) {
  try {
    relativeParts(path);
    return true;
  } catch {
    return false;
  }
}

// A changed path is listed without resolving its parents again: the folder
// itself was verified, and the final entry is rejected when it is a link or a
// hard link, which are the shapes the editor refuses to open. Deleted paths
// have no entry and stay listed.
async function listedPath(root, path) {
  try {
    const info = await lstat(join(root, ...path.split('/')));
    if (info.isSymbolicLink() || (info.isFile() && info.nlink !== 1)) return { ok: false };
    return { ok: true, info };
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, info: null };
    throw error;
  }
}

async function candidateChanges(target, context) {
  const { git, prefix, base } = context;
  const [names, status] = await Promise.all([
    git(['diff', ...diffFlags, '--name-status', '-z', base, '--', '.']),
    git([
      'status',
      '--porcelain=v2',
      '-z',
      '--untracked-files=all',
      '--ignore-submodules=all',
      '--no-renames',
      '--',
      '.',
    ]),
  ]);
  const rows = statusRows(status, prefix);
  const files = nameStatus(names);
  const candidates = new Map([...files, ...rows]);
  if (candidates.size > maxEntries) throw routeError(413, 'Too many files changed in this workspace.');
  const safe = new Map();
  for (const [path] of candidates) {
    if (!usablePath(path)) continue;
    const checked = await listedPath(target.root, path);
    if (checked.ok) safe.set(path, checked.info);
  }
  const trackedPaths = [...safe.keys()].filter((path) => files.has(path) || rows.get(path)?.status !== 'untracked');
  if (trackedPaths.reduce((length, path) => length + path.length + 3, 0) > maxPathspecLength) {
    throw routeError(413, 'The changed workspace paths exceed the Git argument limit.');
  }
  return { files, rows, trackedPaths, safe };
}

async function changes(target, context) {
  const { git, base } = context;
  const { files: trackedFiles, rows, trackedPaths, safe } = await candidateChanges(target, context);
  const stat = trackedPaths.length
    ? await git(['diff', ...diffFlags, '--numstat', '-z', base, '--', ...trackedPaths])
    : Buffer.alloc(0);
  const files = new Map([...trackedFiles].filter(([path]) => safe.has(path)));
  const counts = numstat(stat);
  const netPaths = new Set(files.keys());
  const renamedSources = new Set([...files.values()].map((file) => file.oldPath).filter(Boolean));
  for (const [path, file] of rows) {
    if (safe.has(path) && !renamedSources.has(path) && (!files.has(path) || file.status === 'unmerged')) {
      files.set(path, file);
    }
  }
  const listed = [...files.values()].filter(
    ({ path, oldPath }) => usablePath(path) && (!oldPath || usablePath(oldPath)),
  );
  const stagedPaths = listed
    .filter(({ path, status }) => !netPaths.has(path) && status !== 'untracked')
    .map(({ path }) => path);
  const staged = stagedPaths.length
    ? numstat(await git(['diff', ...diffFlags, '--cached', '--numstat', '-z', base, '--', ...stagedPaths]))
    : new Map();
  const result = [];
  let untrackedBytes = 0;
  for (const file of listed) {
    let stats = counts.get(file.path) || staged.get(file.path);
    if (file.status === 'untracked') {
      const length = safe.get(file.path)?.size ?? 0;
      if (length > maxFileBytes || untrackedBytes + length > maxUntrackedBytes) {
        result.push({ ...file, added: null, removed: null });
        continue;
      }
      untrackedBytes += length;
      const current = await readWorkspaceFile(target.root, relativeParts(file.path)).catch((error) => {
        if (error.code === 'ENOENT' || error.status === 403 || error.status === 409) return null;
        throw error;
      });
      if (!current) continue;
      if (current.state === 'text') {
        const lines = current.text.split('\n').length - Number(!current.text || current.text.endsWith('\n'));
        stats = { added: lines, removed: 0 };
      } else {
        stats = { added: null, removed: null, ...(current.state === 'binary' ? { binary: true } : {}) };
      }
    }
    result.push({
      ...file,
      ...(stats || { added: 0, removed: 0 }),
      // The newest edit leads the list; deleted files have no entry and sort last.
      mtimeMs: safe.get(file.path)?.mtimeMs ?? null,
    });
  }
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

async function objectText(git, object) {
  const size = (await git(['cat-file', '-s', object], { codes: [128] })).toString('utf8').trim();
  if (!size) return { state: 'text', text: '' };
  if (Number(size) > maxFileBytes) return { state: 'too-large' };
  return textResult(await git(['cat-file', 'blob', object], { maxBuffer: maxFileBytes + 1 }));
}

async function fileDiff(target, path, parts) {
  const current = await readWorkspaceFile(target.root, parts, true);
  const context = await gitContext(target);
  const { git, prefix, base } = context;
  const { rows, files } = await candidateChanges(target, context);
  const file = files.get(path);
  const oldPath = file?.oldPath || path;
  relativeParts(oldPath);
  const original = await objectText(git, `${base}:${prefix}${oldPath}`);
  if ([current.state, original.state].includes('too-large')) return { path, diff: '', state: 'too-large' };
  if ([current.state, original.state].includes('binary')) return { path, diff: '', state: 'binary' };
  const paths = oldPath === path ? [path] : [oldPath, path];
  const diffArgs = ['diff', ...diffFlags, '--no-color', '--no-indent-heuristic'];
  let patch = await git([...diffArgs, base, '--', ...paths]);
  let updated = current;
  if (!patch.length && rows.get(path)?.status && rows.get(path).status !== 'untracked') {
    patch = await git([...diffArgs, '--cached', base, '--', ...paths]);
    if (patch.length) updated = await objectText(git, `:${prefix}${path}`);
  }
  if (!patch.length && current.info) {
    const tracked = await git(['ls-files', '-z', '--', path]);
    if (!tracked.length) {
      patch = await git(
        ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', '/dev/null', path],
        {
          codes: [1],
        },
      );
    }
  }
  const diff = patch.toString('utf8');
  if (updated.state === 'too-large') return { path, diff: '', state: 'too-large' };
  if (updated.state === 'binary' || /^Binary files .* differ$/m.test(diff)) return { path, diff: '', state: 'binary' };
  return { path, diff, text: updated.text, originalText: original.text, state: 'text' };
}

async function fileTree(root, path, parts) {
  const folder = await safePath(root, parts, { directory: true });
  const entries = [];
  let scanned = 0;
  for await (const entry of await opendir(folder.path)) {
    if (++scanned > maxEntries) break;
    if ((!entry.isDirectory() && !entry.isFile()) || !usablePath(entry.name)) continue;
    if (entry.isFile()) {
      // The folder itself was verified; only the final entry needs a check,
      // and a hard link or link is not a file the editor can open.
      const info = await lstat(join(folder.path, entry.name)).catch((error) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!info || info.isSymbolicLink() || info.nlink !== 1) continue;
    }
    entries.push({
      name: entry.name,
      path: [...parts, entry.name].join('/'),
      type: entry.isDirectory() ? 'directory' : 'file',
    });
  }
  entries.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  return { path, entries, ...(scanned > maxEntries ? { truncated: true } : {}) };
}

function revision(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

async function editorFile(root, path, parts) {
  const file = await readWorkspaceFile(root, parts);
  if (file.state === 'too-large') throw routeError(413, 'This file is too large to edit.', 'file_too_large');
  if (file.state === 'binary') throw routeError(415, 'Only UTF-8 text files can be edited.', 'binary_file');
  return { path, content: file.text, revision: revision(file.text), info: file.info };
}

function checkWritable(target) {
  if (!target.writable) throw routeError(409, 'This workspace cannot be edited while it is in use.', 'workspace_busy');
}

function staleFile() {
  return routeError(409, 'This file has changed on disk. Reload it before saving.', 'stale_file');
}

async function checkedEditorFile(resolveTarget, selector, root, input, parts) {
  const target = await resolveTarget(selector);
  checkWritable(target);
  if (pathKey(target.root) !== pathKey(root)) {
    throw routeError(409, 'The workspace folder changed. Reopen the file before saving.');
  }
  const file = await editorFile(target.root, input.path, parts);
  if (file.revision !== input.revision) throw staleFile();
  return file;
}

export function createWorkspaceFileRoutes({ resolveTarget, withWrite = async (_selector, action) => action() }) {
  const pending = new Map();

  async function saveFile(input, selector, target, parts) {
    checkWritable(target);
    if (
      typeof input.revision !== 'string' ||
      !/^[0-9a-f]{64}$/.test(input.revision) ||
      typeof input.content !== 'string'
    ) {
      throw routeError(400, 'Save requires text and a file revision.');
    }
    if (Buffer.byteLength(input.content, 'utf8') > maxFileBytes)
      throw routeError(413, 'This file is too large to edit.');
    const bytes = Buffer.from(input.content, 'utf8');
    if (bytes.includes(0) || decode.decode(bytes) !== input.content) {
      throw routeError(415, 'Only UTF-8 text files can be edited.');
    }
    const destination = join(target.root, ...parts);
    const key = pathKey(destination);
    const previous = pending.get(key);
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    pending.set(key, current);
    try {
      await previous;
      await withWrite(selector, async () => {
        const file = await checkedEditorFile(resolveTarget, selector, target.root, input, parts);
        const temporaryName = `.intelli-link-save-${randomUUID()}.tmp`;
        const temporaryPath = join(dirname(destination), temporaryName);
        const temporaryParts = [...parts.slice(0, -1), temporaryName];
        let created = false;
        try {
          const handle = await open(temporaryPath, 'wx', file.info.mode & 0o777);
          created = true;
          let temporaryInfo;
          try {
            await handle.writeFile(bytes);
            await handle.chmod(file.info.mode & 0o777);
            await handle.sync();
            temporaryInfo = await handle.stat();
          } finally {
            await handle.close();
          }
          const checked = await checkedEditorFile(resolveTarget, selector, target.root, input, parts);
          if (!sameFile(file.info, checked.info)) throw staleFile();
          const temporary = await safePath(target.root, temporaryParts);
          if (!sameFile(temporaryInfo, temporary.info)) {
            throw routeError(409, 'The temporary file changed during save. Try saving again.');
          }
          await rename(temporaryPath, destination);
          created = false;
        } finally {
          if (created) {
            await safePath(target.root, temporaryParts)
              .then((file) => unlink(file.path))
              .catch(() => {});
          }
        }
      });
      return { path: input.path, content: input.content, revision: revision(input.content), writable: true };
    } finally {
      release();
      if (pending.get(key) === current) pending.delete(key);
    }
  }

  async function handle(method, pathname, searchParams, bodyText) {
    const route = pathname.replace(/^\/workspace\//, '');
    const reading = method === 'GET' && ['changes', 'diff', 'tree', 'file', 'preview'].includes(route);
    const saving = method === 'PUT' && route === 'file';
    if (!pathname.startsWith('/workspace/') || (!reading && !saving)) return null;
    try {
      let input;
      if (saving) {
        try {
          input = JSON.parse(bodyText);
        } catch {
          throw routeError(400, 'Save requires a JSON request.');
        }
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          throw routeError(400, 'Save requires a JSON request.');
        }
      } else {
        input = Object.fromEntries(searchParams);
      }
      const selector = { cwd: input.cwd || null, runId: input.runId || null };
      const path = input.path ?? (route === 'tree' ? '' : null);
      const parts = route === 'changes' ? [] : relativeParts(path, route === 'tree');
      const target = await resolveTarget(selector);
      let data;
      if (saving) data = await saveFile(input, selector, target, parts);
      else if (route === 'changes') data = { files: await changes(target, await gitContext(target)) };
      else if (route === 'diff') data = await fileDiff(target, path, parts);
      else if (route === 'tree') data = await fileTree(target.root, path, parts);
      else if (route === 'preview') data = await filePreview(target.root, path, parts, input.meta === '1');
      else {
        const file = await editorFile(target.root, path, parts);
        data = { path, content: file.content, revision: file.revision, writable: Boolean(target.writable) };
      }
      return { status: 200, data };
    } catch (error) {
      const status = error.status ?? (error.code === 'ENOENT' ? 404 : 500);
      const message = error.status ? error.message : 'The requested workspace data is unavailable.';
      return { status, data: { error: message, ...(error.status && error.code ? { code: error.code } : {}) } };
    }
  }
  return { handle };
}
