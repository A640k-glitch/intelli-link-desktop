import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import test from 'node:test';
import {
  capabilitySlug,
  firstParagraph,
  frontmatter,
  inside,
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

test('workspace bases walk up a few levels but never include a filesystem root', () => {
  const root = parse(process.cwd()).root;
  const project = join(root, 'Users', 'someone', 'Downloads', 'repo');
  const bases = workspaceBases([project, undefined, '', 'relative/path']);
  assert.ok(bases.includes(project));
  assert.ok(bases.includes(join(root, 'Users', 'someone', 'Downloads')));
  assert.ok(bases.includes(join(root, 'Users', 'someone')));
  assert.ok(bases.includes(join(root, 'Users')));
  assert.equal(bases.includes(root), false, 'a drive root must not be scanned for skills');
  assert.equal(bases.length, 4);
});

test('a start folder that is itself a filesystem root is ignored, and walking is limited to four levels', () => {
  const root = parse(process.cwd()).root;
  assert.deepEqual(workspaceBases([root]), []);
  const deep = join(root, 'a', 'b', 'c', 'd', 'e', 'f', 'g');
  const bases = workspaceBases([deep]);
  assert.equal(bases.length, 5);
  assert.equal(bases.includes(join(root, 'a', 'b', 'c')), true);
  assert.equal(bases.includes(join(root, 'a', 'b')), false);
});
