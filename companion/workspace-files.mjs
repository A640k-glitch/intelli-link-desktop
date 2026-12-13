import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';

const exec = promisify(execFile);
// 2 MiB: enough for the app's own largest source file (app.js, ~560 KB).
const maxFileBytes = 2 * 1024 * 1024;
const maxPreviewBytes = 8 * 1024 * 1024;
const maxGitBytes = 2 * 1024 * 1024;
const maxUntrackedBytes = 8 * 1024 * 1024;
const maxPathspecLength = 20_000;
const maxEntries = 2000;
const maxRecentCommits = 12;
const maxCommitFiles = 80;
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
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw routeError(404, 'This workspace folder is no longer on disk.', 'workspace_not_found');
    }
    if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EBUSY') {
      throw routeError(403, 'Permission denied reading this workspace folder.', 'access_denied');
    }
    throw error;
  }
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
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        const isDir = !last || directory;
        throw routeError(
          404,
          isDir ? 'Workspace folder not found.' : 'File not found in this workspace.',
          isDir ? 'folder_not_found' : 'file_not_found',
        );
      }
      if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EBUSY') {
        throw routeError(403, 'Permission denied or file is locked by another process.', 'access_denied');
      }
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
  [
    '.docx',
    {
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      matches: (buffer) => buffer.length >= 30 && matchesBytes(buffer, Buffer.from([0x50, 0x4b, 0x03, 0x04])),
      parse: parseDocxPreview,
    },
  ],
]);

const maxDocxXmlBytes = 4 * 1024 * 1024;

function extractZipEntry(buffer, targetName, maxBytes = maxDocxXmlBytes) {
  const minEocd = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocd; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return null;
  const cdCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > buffer.length) return null;

  let cursor = cdOffset;
  for (let i = 0; i < cdCount && cursor + 46 <= cdOffset + cdSize; i += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) return null;
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;
    if (name !== targetName) continue;
    if (uncompressedSize > maxBytes || localOffset + 30 > buffer.length) return null;
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) return null;
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) return null;
    const slice = buffer.subarray(dataStart, dataEnd);
    try {
      if (method === 0) return slice.length <= maxBytes ? slice.toString('utf8') : null;
      if (method === 8) return inflateRawSync(slice, { maxOutputLength: maxBytes }).toString('utf8');
    } catch {
      return null;
    }
    return null;
  }
  return null;
}

function decodeXmlEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower.startsWith('#x')) return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
    if (lower.startsWith('#')) return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
    return match;
  });
}

function parseDocxRuns(paragraphXml) {
  const runs = [];
  const runRegex = /<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g;
  for (const match of paragraphXml.matchAll(runRegex)) {
    const inner = match[1];
    const rPr = inner.match(/<w:rPr(?:\s[^>]*)?>([\s\S]*?)<\/w:rPr>/)?.[1] || '';
    const bold = /<w:b(?:\s+w:val="(?:1|true|on)")?\s*\/>/i.test(rPr);
    const italic = /<w:i(?:\s+w:val="(?:1|true|on)")?\s*\/>/i.test(rPr);
    const underline = /<w:u(?:\s+[^>]*?)\/>/i.test(rPr) && !/<w:u\s+[^>]*w:val="none"/i.test(rPr);
    const strike = /<w:strike(?:\s+w:val="(?:1|true|on)")?\s*\/>/i.test(rPr);
    let text = '';
    for (const token of inner.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br(?:\s[^>]*)?\/>/g)) {
      if (token[0].startsWith('<w:tab')) text += '\t';
      else if (token[0].startsWith('<w:br')) text += '\n';
      else text += decodeXmlEntities(token[1]);
    }
    if (!text) continue;
    const run = { text };
    if (bold) run.bold = true;
    if (italic) run.italic = true;
    if (underline) run.underline = true;
    if (strike) run.strike = true;
    runs.push(run);
  }
  return runs;
}

function headingLevelForStyle(styleVal) {
  if (!styleVal) return 0;
  const heading = /^Heading([1-6])$/i.exec(styleVal);
  if (heading) return Number(heading[1]);
  if (/^Title$/i.test(styleVal)) return 1;
  if (/^Subtitle$/i.test(styleVal)) return 2;
  return 0;
}

function parseDocxPreview(buffer) {
  const xml = extractZipEntry(buffer, 'word/document.xml');
  if (!xml) return null;
  const body = xml.match(/<w:body(?:\s[^>]*)?>([\s\S]*?)<\/w:body>/)?.[1];
  if (body == null) return null;

  const blocks = [];
  let activeList = null;
  const flushList = () => {
    if (activeList) {
      blocks.push(activeList);
      activeList = null;
    }
  };

  // Walk top-level <w:p> and <w:tbl> elements inside <w:body>.
  const topRegex = /<w:tbl(?:\s[^>]*)?>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g;
  for (const match of body.matchAll(topRegex)) {
    const chunk = match[0];
    if (chunk.startsWith('<w:tbl')) {
      flushList();
      const rows = [];
      for (const rowMatch of chunk.matchAll(/<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [];
        for (const cellMatch of rowMatch[1].matchAll(/<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g)) {
          const cellRuns = [];
          const paragraphs = [...cellMatch[1].matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)];
          paragraphs.forEach((pMatch, idx) => {
            const pRuns = parseDocxRuns(pMatch[1]);
            if (idx > 0 && cellRuns.length && pRuns.length) cellRuns.push({ text: '\n' });
            cellRuns.push(...pRuns);
          });
          cells.push(cellRuns);
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) blocks.push({ type: 'table', rows });
      continue;
    }

    const pPr = chunk.match(/<w:pPr(?:\s[^>]*)?>([\s\S]*?)<\/w:pPr>/)?.[1] || '';
    const runs = parseDocxRuns(chunk);
    if (!runs.length) {
      flushList();
      continue;
    }
    const styleVal = pPr.match(/<w:pStyle\s+[^>]*w:val="([^"]+)"/i)?.[1] || '';
    const level = headingLevelForStyle(styleVal);
    if (level > 0) {
      flushList();
      blocks.push({ type: 'heading', level, runs });
    } else if (/<w:numPr[\s>]/.test(pPr)) {
      if (!activeList) activeList = { type: 'list', items: [] };
      activeList.items.push(runs);
    } else {
      flushList();
      blocks.push({ type: 'paragraph', runs });
    }
  }
  flushList();
  return { blocks };
}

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
  if (format.parse) {
    const parsed = format.parse(buffer);
    if (!parsed) throw routeError(415, 'The file contents do not match the preview format.', 'unverified_preview');
    return {
      path,
      mime: format.mime,
      ...parsed,
      revision: previewRevision(info),
    };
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
// Commit history for a given (root, prefix, head) is immutable; caching it
// avoids spawning two `git log` processes on every live workspace poll.
const commitHistoryCache = new Map();
const commitHistoryCacheLimit = 20;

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
  let emptyTree = '';
  if (!emptyBase) {
    const objectFormat = (await git(['rev-parse', '--show-object-format'])).toString('utf8').trim();
    emptyTree = emptyTrees[objectFormat];
    emptyBase = emptyTree;
  }
  return {
    git: (args, options) => git([...filterOptions, ...args], options),
    prefix,
    base: emptyBase,
    hasHead: Boolean(base),
    emptyTree,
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

const untrackedStatsCache = new Map();
const untrackedStatsCacheLimit = 400;

async function mapConcurrent(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const count = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}

async function candidateChanges(target, context, { includeLstat = true, includeNumstat = false } = {}) {
  const { git, prefix, base } = context;
  const statusArgs = [
    'status',
    '--porcelain=v2',
    '-z',
    '--untracked-files=all',
    '--ignore-submodules=all',
    '--no-renames',
    '--',
    '.',
  ];
  let names;
  let status;
  let statBuf = Buffer.alloc(0);
  if (!target.baseRef) {
    // Comparing against HEAD: an empty `git status` guarantees no working-tree
    // or staged changes, so we can skip `git diff` completely.
    status = await git(statusArgs);
    if (status.length) {
      [names, statBuf] = includeNumstat
        ? await Promise.all([
            git(['diff', ...diffFlags, '--name-status', '-z', base, '--', '.']),
            git(['diff', ...diffFlags, '--numstat', '-z', base, '--', '.']),
          ])
        : [await git(['diff', ...diffFlags, '--name-status', '-z', base, '--', '.']), Buffer.alloc(0)];
    } else {
      names = Buffer.alloc(0);
    }
  } else {
    [names, status, statBuf] = includeNumstat
      ? await Promise.all([
          git(['diff', ...diffFlags, '--name-status', '-z', base, '--', '.']),
          git(statusArgs),
          git(['diff', ...diffFlags, '--numstat', '-z', base, '--', '.']),
        ])
      : [
          ...(await Promise.all([
            git(['diff', ...diffFlags, '--name-status', '-z', base, '--', '.']),
            git(statusArgs),
          ])),
          Buffer.alloc(0),
        ];
  }
  const rows = statusRows(status, prefix);
  const files = nameStatus(names);
  if (!includeLstat) return { files, rows, trackedPaths: [], safe: new Map(), statBuf };
  const candidates = new Map([...files, ...rows]);
  if (candidates.size > maxEntries) throw routeError(413, 'Too many files changed in this workspace.');
  const usable = [...candidates.keys()].filter((path) => usablePath(path));
  const checkedList = await mapConcurrent(usable, 32, async (path) => [path, await listedPath(target.root, path)]);
  const safe = new Map();
  for (const [path, checked] of checkedList) {
    if (checked.ok) safe.set(path, checked.info);
  }
  const trackedPaths = [...safe.keys()].filter((path) => files.has(path) || rows.get(path)?.status !== 'untracked');
  if (trackedPaths.reduce((length, path) => length + path.length + 3, 0) > maxPathspecLength) {
    throw routeError(413, 'The changed workspace paths exceed the Git argument limit.');
  }
  return { files, rows, trackedPaths, safe, statBuf };
}

async function changes(target, context) {
  const { git, base } = context;
  const {
    files: trackedFiles,
    rows,
    safe,
    statBuf,
  } = await candidateChanges(target, context, {
    includeLstat: true,
    includeNumstat: true,
  });
  const files = new Map([...trackedFiles].filter(([path]) => safe.has(path)));
  const counts = numstat(statBuf);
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

  let untrackedBytes = 0;
  const untrackedBudgeted = new Map();
  for (const file of listed) {
    if (file.status !== 'untracked') continue;
    const info = safe.get(file.path);
    const length = info?.size ?? 0;
    if (length > maxFileBytes || untrackedBytes + length > maxUntrackedBytes) {
      untrackedBudgeted.set(file.path, { overBudget: true, info });
    } else {
      untrackedBytes += length;
      untrackedBudgeted.set(file.path, { overBudget: false, info });
    }
  }

  const untrackedToRead = [...untrackedBudgeted.entries()].filter(([, meta]) => !meta.overBudget);
  const untrackedStats = new Map();
  await mapConcurrent(untrackedToRead, 16, async ([filePath, meta]) => {
    const cacheKey = `${pathKey(target.root)}\0${filePath}`;
    const cached = untrackedStatsCache.get(cacheKey);
    if (cached && meta.info && sameFile(cached.info, meta.info)) {
      untrackedStats.set(filePath, cached.stats);
      return;
    }
    const current = await readWorkspaceFile(target.root, relativeParts(filePath)).catch((error) => {
      if (error.code === 'ENOENT' || error.status === 403 || error.status === 409) return null;
      throw error;
    });
    if (!current) {
      untrackedStats.set(filePath, null);
      return;
    }
    const stats =
      current.state === 'text'
        ? { added: current.text.split('\n').length - Number(!current.text || current.text.endsWith('\n')), removed: 0 }
        : { added: null, removed: null, ...(current.state === 'binary' ? { binary: true } : {}) };
    if (current.info) {
      untrackedStatsCache.set(cacheKey, { info: current.info, stats });
      if (untrackedStatsCache.size > untrackedStatsCacheLimit) {
        untrackedStatsCache.delete(untrackedStatsCache.keys().next().value);
      }
    }
    untrackedStats.set(filePath, stats);
  });

  const result = [];
  for (const file of listed) {
    let stats = counts.get(file.path) || staged.get(file.path);
    if (file.status === 'untracked') {
      const meta = untrackedBudgeted.get(file.path);
      if (meta?.overBudget) {
        result.push({ ...file, added: null, removed: null, mtimeMs: meta.info?.mtimeMs ?? null });
        continue;
      }
      const computed = untrackedStats.get(file.path);
      if (computed === null) continue;
      stats = computed;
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

function parseCommitRecords(buffer) {
  const chunks = buffer.toString('utf8').split('\x1e');
  const records = [];
  for (const chunk of chunks) {
    if (!chunk) continue;
    const parts = chunk.split('\x1f');
    if (parts.length < 2) continue;
    const hash = parts[0].replace(/^[\r\n\0]+/, '');
    if (!/^[0-9a-f]{40,64}$/i.test(hash)) continue;
    records.push({ hash, parts: parts.slice(1) });
  }
  return records;
}

async function recentCommits(target, context) {
  if (!context.hasHead) return [];
  const { git, prefix, base } = context;
  const head = target.baseRef
    ? (await git(['rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'], { codes: [128] }))
        .toString('utf8')
        .trim()
    : base;
  if (!head) return [];
  const cacheKey = `${pathKey(target.root)}\0${prefix}\0${head}`;
  const cached = commitHistoryCache.get(cacheKey);
  if (cached) return cached;
  const logFlags = [
    'log',
    '-n',
    String(maxRecentCommits),
    '--first-parent',
    '-m',
    '--relative',
    '--find-renames=50%',
    '--ignore-submodules=all',
    '-z',
  ];
  const [namesBuf, statsBuf] = await Promise.all([
    git([...logFlags, '--format=%x1e%H%x1f%ct%x1f%s%x1f', '--name-status', '--', '.'], { codes: [128] }),
    git([...logFlags, '--format=%x1e%H%x1f', '--numstat', '--', '.'], { codes: [128] }),
  ]);
  const statByCommit = new Map();
  for (const { hash, parts } of parseCommitRecords(statsBuf)) {
    const body = parts.join('\x1f').replace(/^[\r\n\0]+/, '');
    statByCommit.set(hash, numstat(Buffer.from(body, 'utf8')));
  }
  const commits = [];
  for (const { hash, parts } of parseCommitRecords(namesBuf)) {
    const [timestamp = '0', subject = '', ...rest] = parts;
    const body = rest.join('\x1f').replace(/^[\r\n\0]+/, '');
    const parsed = nameStatus(Buffer.from(body, 'utf8'));
    const counts = statByCommit.get(hash) || new Map();
    const allFiles = [];
    for (const file of parsed.values()) {
      if (!usablePath(file.path) || (file.oldPath && !usablePath(file.oldPath))) continue;
      const stats = counts.get(file.path) || { added: 0, removed: 0 };
      allFiles.push({ ...file, ...stats });
    }
    if (!allFiles.length) continue;
    allFiles.sort((a, b) => a.path.localeCompare(b.path));
    commits.push({
      hash,
      shortHash: hash.slice(0, 7),
      subject: subject.trim() || '(no commit message)',
      committedAt: Number(timestamp) * 1000 || 0,
      files: allFiles.slice(0, maxCommitFiles),
      totalFiles: allFiles.length,
    });
  }
  commitHistoryCache.set(cacheKey, commits);
  if (commitHistoryCache.size > commitHistoryCacheLimit) {
    commitHistoryCache.delete(commitHistoryCache.keys().next().value);
  }
  return commits;
}

async function emptyTreeFor(context) {
  if (context.emptyTree) return context.emptyTree;
  const objectFormat = (await context.git(['rev-parse', '--show-object-format'])).toString('utf8').trim();
  return emptyTrees[objectFormat];
}

async function commitDiff(target, path, commitInput) {
  if (typeof commitInput !== 'string' || !/^[0-9a-f]{40,64}$/i.test(commitInput)) {
    throw routeError(400, 'Choose a valid commit hash.');
  }
  const context = await gitContext(target);
  const { git, prefix } = context;
  const commit = (await git(['rev-parse', '--verify', '--end-of-options', `${commitInput}^{commit}`]))
    .toString('utf8')
    .trim();
  const parentRaw = (await git(['rev-parse', '--verify', '--end-of-options', `${commit}^1^{commit}`], { codes: [128] }))
    .toString('utf8')
    .trim();
  const parent = parentRaw || (await emptyTreeFor(context));
  const names = await git(['diff', ...diffFlags, '--name-status', '-z', parent, commit, '--', '.']);
  const file = nameStatus(names).get(path);
  const oldPath = file?.oldPath || path;
  relativeParts(oldPath);
  const [original, updated] = await Promise.all([
    objectText(git, `${parent}:${prefix}${oldPath}`),
    objectText(git, `${commit}:${prefix}${path}`),
  ]);
  if ([updated.state, original.state].includes('too-large')) return { path, commit, diff: '', state: 'too-large' };
  if ([updated.state, original.state].includes('binary')) return { path, commit, diff: '', state: 'binary' };
  const paths = oldPath === path ? [path] : [oldPath, path];
  const diffArgs = ['diff', ...diffFlags, '--no-color', '--no-indent-heuristic'];
  const patch = await git([...diffArgs, parent, commit, '--', ...paths]);
  const diff = patch.toString('utf8');
  if (/^Binary files .* differ$/m.test(diff)) return { path, commit, diff: '', state: 'binary' };
  return { path, commit, diff, text: updated.text, originalText: original.text, state: 'text' };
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
  const { rows, files } = await candidateChanges(target, context, { includeLstat: false });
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
  let emptyNewFile = false;
  if (!patch.length && current.info) {
    const tracked = await git(['ls-files', '-z', '--', path]);
    if (!tracked.length) {
      patch = await git(
        ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', '/dev/null', path],
        {
          codes: [1],
        },
      );
      if (current.info.size === 0 && !/^@@/m.test(patch.toString('utf8'))) emptyNewFile = true;
    }
  }
  const diff = patch.toString('utf8');
  if (updated.state === 'too-large') return { path, diff: '', state: 'too-large' };
  if (updated.state === 'binary' || /^Binary files .* differ$/m.test(diff)) return { path, diff: '', state: 'binary' };
  return {
    path,
    diff,
    text: updated.text,
    originalText: original.text,
    state: 'text',
    ...(emptyNewFile ? { emptyNewFile: true } : {}),
  };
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
        if (error.code === 'ENOENT' || error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'EBUSY') {
          return null;
        }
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
  const pendingChanges = new Map();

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
      else if (route === 'changes') {
        const changesKey = `${pathKey(target.root)}\0${target.baseRef || ''}\0${input.summary === '1' ? '1' : '0'}`;
        let inflight = pendingChanges.get(changesKey);
        if (!inflight) {
          inflight = (async () => {
            const context = await gitContext(target);
            const [files, commits] = await Promise.all([
              changes(target, context),
              input.summary === '1' ? [] : recentCommits(target, context),
            ]);
            return { files, commits };
          })().finally(() => {
            if (pendingChanges.get(changesKey) === inflight) pendingChanges.delete(changesKey);
          });
          pendingChanges.set(changesKey, inflight);
        }
        data = await inflight;
      } else if (route === 'diff') {
        data = input.commit ? await commitDiff(target, path, input.commit) : await fileDiff(target, path, parts);
      } else if (route === 'tree') data = await fileTree(target.root, path, parts);
      else if (route === 'preview') data = await filePreview(target.root, path, parts, input.meta === '1');
      else {
        const file = await editorFile(target.root, path, parts);
        data = { path, content: file.content, revision: file.revision, writable: Boolean(target.writable) };
      }
      return { status: 200, data };
    } catch (error) {
      if (error.status) {
        return { status: error.status, data: { error: error.message, ...(error.code ? { code: error.code } : {}) } };
      }
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        return { status: 404, data: { error: 'File or folder not found in this workspace.', code: 'not_found' } };
      }
      if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EBUSY') {
        return {
          status: 403,
          data: { error: 'Permission denied or file is locked by another process.', code: 'access_denied' },
        };
      }
      return { status: 500, data: { error: 'The requested workspace data is unavailable.' } };
    }
  }
  return { handle };
}
