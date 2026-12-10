// Path containment, safe directory checks and skill, plugin and tool manifest scanning.
// Moved out of companion.mjs; only whitespace formatting differs.

import { existsSync } from 'node:fs';
import { lstat, open, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';

function inside(child, parent) {
  const rel = relative(resolve(parent), resolve(child));
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

// Folders whose `.agents/skills`-style subfolders count as workspace skills: each start folder, plus its
// parents up to the enclosing git project (the desktop process can start inside src-tauri). The walk stops at
// the project root and never goes above it, and never includes a filesystem root: on Windows any local
// account can create folders under `C:\` (and everything below them inherits that), so a planted
// `.agents\skills` in a shared parent would be trusted by the agent (same pattern as Git CVE-2022-24765).
const isFilesystemRoot = (path) => dirname(path) === path;
const isGitProject = (dir) => existsSync(join(dir, '.git'));

function workspaceBases(starts, levels = 4, hasGit = isGitProject) {
  const bases = new Set();
  for (const start of starts) {
    if (!start || !isAbsolute(start)) continue;
    const first = resolve(start);
    if (isFilesystemRoot(first)) continue;
    bases.add(first);
    if (hasGit(first)) continue;
    const parents = [];
    let dir = first;
    for (let depth = 0; depth < levels; depth++) {
      dir = dirname(dir);
      if (isFilesystemRoot(dir)) break;
      parents.push(dir);
      if (hasGit(dir)) {
        for (const parent of parents) bases.add(parent);
        break;
      }
    }
  }
  return [...bases];
}

function capabilitySlug(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

async function safeDir(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

function frontmatter(text) {
  const result = {};
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return result;
  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    // No trailing `$`: `.` already stops at a line end, and with `$` a lone CR made the engine retry every split of
    // `\s*` against `(.*)` (quadratic on long whitespace runs).
    const pair = /^([A-Za-z0-9_-]+):\s*(.*)/.exec(line);
    if (!pair) continue;
    if (/^[>|][+-]?$/.test(pair[2].trim())) {
      const block = [];
      while (index + 1 < lines.length && /^(\s+|$)/.test(lines[index + 1])) {
        block.push(lines[++index].trim());
      }
      result[pair[1]] = block.filter(Boolean).join(' ');
      continue;
    }
    result[pair[1]] = pair[2]
      .replace(/^["']|["']$/g, '')
      .replace(/\\(["'])/g, '$1')
      .trim();
  }
  return result;
}

function firstParagraph(text) {
  const clean = String(text || '')
    .replace(/^---[\s\S]*?---/, '')
    .replace(/^#.*$/gm, '')
    .trim();
  const first = clean.split(/\r?\n\r?\n/).find(Boolean) || '';
  return first.replace(/\s+/g, ' ').slice(0, 240);
}

const MAX_MANIFEST_BYTES = 256 * 1024;

// Manifests are untrusted files: read one only when it is small, and keep from its JSON only the plain values the
// list shows (strings, and a boolean for "enabled"). Anything else falls back to the folder or file name.
async function readManifest(file) {
  let handle;
  try {
    // A manifest that is itself a link could point at any file; it is not followed.
    if ((await lstat(file)).isSymbolicLink()) return '';
    handle = await open(file, 'r');
    // Read from the open file and never more than one byte past the limit, so a file that grows after the size
    // check is still cut short.
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, MAX_MANIFEST_BYTES) + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return bytesRead > MAX_MANIFEST_BYTES ? '' : buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close();
  }
}

const asText = (value) => (typeof value === 'string' ? value : '');

function plainManifest(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return {
    name: asText(parsed.name),
    displayName: asText(parsed.displayName),
    description: asText(parsed.description),
    short_description: asText(parsed.short_description),
    summary: asText(parsed.summary),
    version: asText(parsed.version),
    'disable-model-invocation':
      asText(parsed['disable-model-invocation']) || (parsed['disable-model-invocation'] === true ? 'true' : ''),
    ...(typeof parsed.enabled === 'boolean' ? { enabled: parsed.enabled } : {}),
  };
}

function parseManifest(text) {
  try {
    return plainManifest(JSON.parse(text));
  } catch {
    return {};
  }
}

async function scanSkills(root, sourceLabel) {
  const items = [];
  if (!(await safeDir(root))) return items;
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return items;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = join(root, entry.name);
    const candidates = ['SKILL.md', 'SKILL.json', 'skill.md'];
    let file = null;
    for (const name of candidates) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) {
        file = candidate;
        break;
      }
    }
    if (!file) continue;
    const text = await readManifest(file);
    let meta = frontmatter(text);
    if (file.endsWith('.json')) meta = { ...meta, ...parseManifest(text) };
    let updatedAt = null;
    try {
      updatedAt = (await stat(file)).mtime.toISOString();
    } catch {}
    items.push({
      id: `skill:${resolve(file)}`,
      name: meta.name || entry.name,
      type: 'skill',
      description: meta.description || meta.short_description || firstParagraph(text) || 'Installed Codex skill.',
      source: sourceLabel,
      path: file,
      folder: dir,
      editable: true,
      format: file.endsWith('.json') ? 'json' : 'markdown',
      scope: 'user',
      active: true,
      // Skills that opt out of model invocation stay available in the picker,
      // but the app never offers them automatically.
      modelInvocable: String(meta['disable-model-invocation'] || '').toLowerCase() !== 'true',
      updatedAt,
    });
  }
  return items;
}

async function findManifest(dir) {
  const candidates = ['plugin.json', 'codex-plugin.json', join('.codex-plugin', 'plugin.json'), 'manifest.json'];
  for (const name of candidates) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function scanPlugins(root, sourceLabel) {
  const items = [];
  if (!(await safeDir(root))) return items;
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return items;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = join(root, entry.name);
    const manifest = await findManifest(dir);
    if (!manifest) continue;
    const meta = parseManifest(await readManifest(manifest));
    let updatedAt = null;
    try {
      updatedAt = (await stat(manifest)).mtime.toISOString();
    } catch {}
    items.push({
      id: `plugin:${resolve(manifest)}`,
      name: meta.name || meta.displayName || entry.name,
      type: 'plugin',
      description: meta.description || meta.summary || 'Installed Codex plugin.',
      source: sourceLabel,
      path: manifest,
      folder: dir,
      editable: true,
      format: extname(manifest).toLowerCase() === '.json' ? 'json' : 'text',
      version: meta.version || '',
      active: meta.enabled !== false,
      updatedAt,
    });
  }
  return items;
}

async function scanToolManifests(root, sourceLabel) {
  const items = [];
  if (!(await safeDir(root))) return items;
  let entries = [];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return items;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isFile()) continue;
    const file = join(root, entry.name);
    const format = extname(entry.name).toLowerCase();
    if (!['.json', '.md', '.toml', '.yaml', '.yml'].includes(format)) continue;
    const text = await readManifest(file);
    const meta = format === '.json' ? parseManifest(text) : frontmatter(text);
    let updatedAt = null;
    try {
      updatedAt = (await stat(file)).mtime.toISOString();
    } catch {}
    items.push({
      id: `tool:${resolve(file)}`,
      name: meta.name || basename(entry.name, format),
      type: 'tool',
      description: meta.description || firstParagraph(text) || 'Local tool definition.',
      source: sourceLabel,
      path: file,
      folder: root,
      editable: true,
      format: format === '.json' ? 'json' : format.replace('.', '') || 'text',
      active: meta.enabled !== false,
      updatedAt,
    });
  }
  return items;
}

export {
  capabilitySlug,
  firstParagraph,
  frontmatter,
  inside,
  safeDir,
  scanPlugins,
  scanSkills,
  scanToolManifests,
  workspaceBases,
};

// The fields the capability list shows for one `[mcp_servers.*]` section of config.toml. Spaces and tabs only
// before each key: `\s` also matches newlines, which made a long run of blank lines quadratic.
export function mcpServerFields(body) {
  return {
    command: /^[ \t]*command[ \t]*=[ \t]*["'](.+?)["']/m.exec(body)?.[1] || '',
    url: /^[ \t]*url[ \t]*=[ \t]*["'](.+?)["']/m.exec(body)?.[1] || '',
    enabled: !/^[ \t]*enabled[ \t]*=[ \t]*false/m.test(body),
  };
}
