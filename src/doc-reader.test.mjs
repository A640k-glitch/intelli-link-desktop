import assert from 'node:assert/strict';
import test from 'node:test';
import { isReadableDocPath, uniqueCandidateCwds } from './doc-reader.js';

test('isReadableDocPath recognizes supported document and image extensions with optional line refs', () => {
  assert.equal(isReadableDocPath('README.md'), true);
  assert.equal(isReadableDocPath('docs/notes.txt:12-20'), true);
  assert.equal(isReadableDocPath('brief.docx'), true);
  assert.equal(isReadableDocPath('diagram.png#L4'), true);
  assert.equal(isReadableDocPath('src/app.js'), false);
  assert.equal(isReadableDocPath('Makefile'), false);
});

test('uniqueCandidateCwds preserves priority order and deduplicates case/slash variants', () => {
  const result = uniqueCandidateCwds('C:\\Work\\ProjA\\', [
    'c:/work/proja',
    'C:\\Work\\ProjB',
    '',
    'C:\\Work\\ProjB\\',
    null,
    'D:\\Other',
  ]);
  assert.deepEqual(result, ['C:\\Work\\ProjA\\', 'C:\\Work\\ProjB', 'D:\\Other']);
});
