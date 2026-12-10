import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isLibrarySecret } from './path-guard.mjs';

async function layout(run) {
  const base = await mkdtemp(join(tmpdir(), 'path-guard-'));
  try {
    const library = join(base, 'library');
    const tools = join(library, 'tools');
    await mkdir(tools, { recursive: true });
    await mkdir(join(library, 'secrets'));
    await writeFile(join(library, 'secrets', 'key'), 'k');
    await writeFile(join(tools, 'a.json'), '{}');
    await run({ base, library, tools });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test('files in the library are secret, except the tools folder', async () => {
  await layout(async ({ library, tools }) => {
    assert.equal(await isLibrarySecret(await realpath(join(library, 'secrets', 'key')), library, tools), true);
    assert.equal(await isLibrarySecret(await realpath(join(tools, 'a.json')), library, tools), false);
  });
});

test('files outside the library are not secret', async () => {
  await layout(async ({ base, library, tools }) => {
    await writeFile(join(base, 'other.txt'), 'x');
    assert.equal(await isLibrarySecret(await realpath(join(base, 'other.txt')), library, tools), false);
  });
});

test('a library reached through a junction is still protected', async () => {
  await layout(async ({ base, library, tools }) => {
    const alias = join(base, 'alias');
    await symlink(library, alias, 'junction');
    // The configured folder is the alias; the file's real path is under the real folder.
    assert.equal(
      await isLibrarySecret(await realpath(join(library, 'secrets', 'key')), alias, join(alias, 'tools')),
      true,
    );
    assert.equal(await isLibrarySecret(await realpath(join(tools, 'a.json')), alias, join(alias, 'tools')), false);
  });
});
