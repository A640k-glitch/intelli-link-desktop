import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import test from 'node:test';
import {
  capabilitySlug,
  firstParagraph,
  frontmatter,
  inside,
  mcpServerFields,
  safeDir,
  scanPlugins,
  scanSkills,
  scanToolManifests,
  workspaceBases,
} from './skill-library.mjs';

async function withTempDir(run) {
  const dir = await mkdtemp(join(tmpdir(), 'skill-library-'));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('inside is true only for paths strictly below the parent', () => {
  const parent = resolve('library');
  assert.equal(inside(join(parent, 'a', 'b.md'), parent), true);
  assert.equal(inside(parent, parent), false);
  assert.equal(inside(join(parent, '..', 'other'), parent), false);
  assert.equal(inside(`${parent}-sibling`, parent), false);
});

test('capability slugs are lowercase, dashed, trimmed and capped at 48 characters', () => {
  assert.equal(capabilitySlug('  My Cool Tool! '), 'my-cool-tool');
  assert.equal(capabilitySlug('../../etc/passwd'), 'etc-passwd');
  assert.equal(capabilitySlug(''), '');
  assert.equal(capabilitySlug('a'.repeat(60)).length, 48);
});

test('frontmatter reads simple pairs, quoted values and folded blocks', () => {
  const meta = frontmatter('---\nname: demo\ndescription: "Say \\"hi\\""\nnotes: >\n  first\n  second\n---\nbody');
  assert.equal(meta.name, 'demo');
  assert.equal(meta.description, 'Say "hi"');
  assert.equal(meta.notes, 'first second');
  assert.deepEqual(frontmatter('no front matter'), {});
});

test('first paragraph skips front matter and headings and is capped at 240 characters', () => {
  assert.equal(firstParagraph('---\nname: x\n---\n# Title\n\nHello   there\nfriend.\n\nSecond'), 'Hello there friend.');
  assert.equal(firstParagraph('x'.repeat(500)).length, 240);
  assert.equal(firstParagraph(undefined), '');
});

test('safeDir is true for folders only', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'file.txt'), 'x');
    assert.equal(await safeDir(dir), true);
    assert.equal(await safeDir(join(dir, 'file.txt')), false);
    assert.equal(await safeDir(join(dir, 'missing')), false);
  });
});

test('skills are found by SKILL.md, hidden folders are skipped and model invocation can be disabled', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'alpha'));
    await writeFile(join(dir, 'alpha', 'SKILL.md'), '---\nname: Alpha\ndescription: Does alpha\n---\n# Alpha');
    await mkdir(join(dir, 'beta'));
    await writeFile(join(dir, 'beta', 'SKILL.md'), '---\ndisable-model-invocation: true\n---\nBeta text here.');
    await mkdir(join(dir, '.hidden'));
    await writeFile(join(dir, '.hidden', 'SKILL.md'), 'hidden');
    await mkdir(join(dir, 'empty'));
    const items = await scanSkills(dir, 'Test source');
    assert.deepEqual(items.map((item) => item.name).sort(), ['Alpha', 'beta']);
    const alpha = items.find((item) => item.name === 'Alpha');
    assert.equal(alpha.type, 'skill');
    assert.equal(alpha.description, 'Does alpha');
    assert.equal(alpha.source, 'Test source');
    assert.equal(alpha.modelInvocable, true);
    assert.equal(alpha.id, `skill:${resolve(join(dir, 'alpha', 'SKILL.md'))}`);
    const beta = items.find((item) => item.name === 'beta');
    assert.equal(beta.modelInvocable, false);
    assert.equal(beta.description, 'Beta text here.');
    assert.deepEqual(await scanSkills(join(dir, 'missing'), 'x'), []);
  });
});

test('plugins are read from their manifest and respect enabled:false', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'p1'));
    await writeFile(
      join(dir, 'p1', 'plugin.json'),
      JSON.stringify({ name: 'Plug', version: '2.0.0', description: 'A plugin' }),
    );
    await mkdir(join(dir, 'p2', '.codex-plugin'), { recursive: true });
    await writeFile(join(dir, 'p2', '.codex-plugin', 'plugin.json'), JSON.stringify({ enabled: false }));
    await mkdir(join(dir, 'p3'));
    const items = await scanPlugins(dir, 'Plugins');
    assert.equal(items.length, 2);
    const plug = items.find((item) => item.name === 'Plug');
    assert.equal(plug.version, '2.0.0');
    assert.equal(plug.active, true);
    assert.equal(plug.format, 'json');
    assert.equal(items.find((item) => item.name === 'p2').active, false);
  });
});

test('tool manifests accept json, markdown and yaml files only and ignore hidden files and folders', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'one.json'), JSON.stringify({ name: 'One', description: 'First', enabled: false }));
    await writeFile(join(dir, 'two.md'), '---\nname: Two\n---\nSecond tool');
    await writeFile(join(dir, 'three.yaml'), 'key: value');
    await writeFile(join(dir, 'skip.txt'), 'x');
    await writeFile(join(dir, '.hidden.json'), '{}');
    await mkdir(join(dir, 'folder'));
    const items = await scanToolManifests(dir, 'Tools');
    assert.deepEqual(items.map((item) => item.name).sort(), ['One', 'Two', 'three']);
    assert.equal(items.find((item) => item.name === 'One').active, false);
    assert.equal(items.find((item) => item.name === 'Two').format, 'md');
    assert.equal(items.find((item) => item.name === 'three').description, 'key: value');
  });
});

test('workspace bases walk up only as far as the enclosing git project', async () => {
  await withTempDir(async (dir) => {
    const project = join(dir, 'proj');
    const deep = join(project, 'src-tauri', 'nested');
    await mkdir(join(project, '.git'), { recursive: true });
    await mkdir(deep, { recursive: true });
    const bases = workspaceBases([deep]);
    assert.deepEqual(bases, [deep, join(project, 'src-tauri'), project]);
    assert.equal(bases.includes(dir), false, 'folders above the project must not be scanned for skills');
  });
});

test('without a git project only the start folder counts, and a start that is a project root does not walk up', async () => {
  await withTempDir(async (dir) => {
    const plain = join(dir, 'a', 'b');
    await mkdir(plain, { recursive: true });
    assert.deepEqual(workspaceBases([plain]), [plain]);
    const project = join(dir, 'p');
    await mkdir(join(project, '.git'), { recursive: true });
    assert.deepEqual(workspaceBases([project]), [project]);
  });
});

test('the git project must be within four levels, and relative or empty starts are ignored', async () => {
  await withTempDir(async (dir) => {
    const far = join(dir, 'far');
    const deep = join(far, 'a', 'b', 'c', 'd', 'e');
    await mkdir(join(far, '.git'), { recursive: true });
    await mkdir(deep, { recursive: true });
    assert.deepEqual(workspaceBases([deep, undefined, '', 'relative/path']), [deep]);
  });
});

test('a filesystem root is never a skill base, even as a start folder', () => {
  const root = parse(process.cwd()).root;
  assert.deepEqual(workspaceBases([root]), []);
});

test('companion.mjs finds workspace skill folders only through workspaceBases (guards against reverting S5)', async () => {
  const source = (await readFile(new URL('./companion.mjs', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const body = source.slice(source.indexOf('async function workspaceSkillRoots'));
  const fn = body.slice(0, body.indexOf('\n}\n'));
  assert.match(fn, /workspaceBases\(/);
  assert.doesNotMatch(fn, /dirname\(/, 'the walk up parent folders belongs in workspaceBases');
});

test('frontmatter stays fast on a long whitespace line with a lone carriage return (S6)', () => {
  const hostile = `---\ndescription:${' '.repeat(100_000)}a\rb\n---\nbody`;
  const started = performance.now();
  frontmatter(hostile);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 250, `took ${Math.round(elapsed)} ms; the key regex is backtracking again`);
});

test('frontmatter still keeps trailing text on ordinary lines and keys with empty values', () => {
  const meta = frontmatter('---\nname:   spaced out   \nempty:\ndescription: one: two\n---');
  assert.equal(meta.name, 'spaced out');
  assert.equal(meta.empty, '');
  assert.equal(meta.description, 'one: two');
});

test('mcpServerFields reads command, url and enabled from a server section', () => {
  assert.deepEqual(mcpServerFields('command = "npx"\nargs = []'), { command: 'npx', url: '', enabled: true });
  assert.deepEqual(mcpServerFields("  url = 'https://x.test/mcp'\n  enabled = false"), {
    command: '',
    url: 'https://x.test/mcp',
    enabled: false,
  });
  assert.equal(mcpServerFields('').enabled, true);
});

test('mcpServerFields stays fast on a config with a huge run of blank lines (S11)', () => {
  const hostile = `command = "a"${'\n'.repeat(60_000)}x`;
  const started = performance.now();
  mcpServerFields(hostile);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 250, `took ${Math.round(elapsed)} ms; the field regexes are backtracking again`);
});

test('a manifest with non-string fields is listed with safe text, not passed through', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'odd'));
    await writeFile(
      join(dir, 'odd', 'SKILL.json'),
      JSON.stringify({ name: { x: 1 }, description: ['a'], short_description: 7, 'disable-model-invocation': {} }),
    );
    const [item] = await scanSkills(dir, 'test');
    assert.equal(item.name, 'odd');
    assert.equal(typeof item.description, 'string');
    assert.equal(item.modelInvocable, true);
  });
});

test('a plugin manifest that is not an object is ignored, and wrong-typed fields fall back', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'arr'));
    await writeFile(join(dir, 'arr', 'plugin.json'), '[1,2,3]');
    await mkdir(join(dir, 'bad'));
    await writeFile(
      join(dir, 'bad', 'plugin.json'),
      JSON.stringify({ name: 5, version: {}, enabled: 'no', description: null }),
    );
    const items = await scanPlugins(dir, 'test');
    assert.deepEqual(items.map((item) => item.name).sort(), ['arr', 'bad']);
    const bad = items.find((item) => item.name === 'bad');
    assert.equal(bad.version, '');
    assert.equal(typeof bad.description, 'string');
  });
});

test('a tool manifest that is a bare string or number does not break the scan', async () => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'a.json'), '"just a string"');
    await writeFile(join(dir, 'b.json'), '42');
    const items = await scanToolManifests(dir, 'test');
    assert.deepEqual(items.map((item) => item.name).sort(), ['a', 'b']);
  });
});

test('a manifest over the size limit is listed but never read', async () => {
  await withTempDir(async (dir) => {
    await mkdir(join(dir, 'huge'));
    const body = JSON.stringify({ name: 'big-name', description: 'x'.repeat(300 * 1024) });
    await writeFile(join(dir, 'huge', 'SKILL.json'), body);
    await writeFile(join(dir, 'huge.json'), body);
    const [skill] = await scanSkills(dir, 'test');
    assert.equal(skill.name, 'huge');
    assert.equal(skill.description.length < 1000, true);
    const [tool] = await scanToolManifests(dir, 'test');
    assert.equal(tool.name, 'huge');
    assert.equal(tool.description.length < 1000, true);
  });
});

test('a manifest that is a link is not followed', async (t) => {
  await withTempDir(async (dir) => {
    await writeFile(join(dir, 'real.md'), 'secret text');
    await mkdir(join(dir, 'linked'));
    try {
      await symlink(join(dir, 'real.md'), join(dir, 'linked', 'SKILL.md'), 'file');
    } catch {
      t.skip('this account may not create file links');
      return;
    }
    const [item] = await scanSkills(dir, 'test');
    assert.equal(item.name, 'linked');
    assert.equal(item.description.includes('secret'), false);
  });
});
