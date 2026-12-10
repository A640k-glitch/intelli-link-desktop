import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { unsafeExtraRoot } from './root-guard.mjs';

const home = join('C:\\', 'Users', 'me');
const codex = join(home, '.codex');
const library = join(codex, 'intelli-link');
const where = { home, codexHome: codex, libraryDir: library, toolsDir: join(library, 'tools') };

test('a drive root, the home folder and its parents are refused', () => {
  for (const path of ['C:\\', join('C:\\', 'Users'), home]) assert.notEqual(unsafeExtraRoot(path, where), '', path);
});

test('the Codex home and anything that contains it is refused', () => {
  assert.notEqual(unsafeExtraRoot(codex, where), '');
});

test('the private library folder is refused, but its tools folder and other folders are fine', () => {
  assert.notEqual(unsafeExtraRoot(library, where), '');
  assert.notEqual(unsafeExtraRoot(join(library, 'secrets'), where), '');
  assert.equal(unsafeExtraRoot(where.toolsDir, where), '');
  assert.equal(unsafeExtraRoot(join(home, 'projects', 'skills'), where), '');
  assert.equal(unsafeExtraRoot(join(codex, 'skills'), where), '');
});
