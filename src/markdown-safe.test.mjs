import assert from 'node:assert/strict';
import test from 'node:test';
import { RUN_ANSWER_SANITIZE } from './markdown-safe.js';

test('run answers allow reading markup only, never forms, styles or media', () => {
  const tags = RUN_ANSWER_SANITIZE.ALLOWED_TAGS;
  for (const tag of ['p', 'a', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'table', 'blockquote', 'h1', 'hr']) {
    assert.ok(tags.includes(tag), `${tag} should be allowed`);
  }
  for (const tag of [
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'style',
    'img',
    'iframe',
    'script',
    'svg',
    'link',
  ]) {
    assert.equal(tags.includes(tag), false, `${tag} must not be allowed`);
  }
});

test('run answers keep only href, title and start attributes', () => {
  assert.deepEqual([...RUN_ANSWER_SANITIZE.ALLOWED_ATTR].sort(), ['href', 'start', 'title']);
});

test('agent-runs.js renders answers through the strict options (guards against reverting S1)', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('./agent-runs.js', import.meta.url), 'utf8');
  const calls = source.match(/DOMPurify\.sanitize\([^\n]*\)/g) ?? [];
  assert.ok(calls.length > 0, 'expected a DOMPurify.sanitize call');
  for (const call of calls) assert.match(call, /RUN_ANSWER_SANITIZE\)$/, `unsanitized call: ${call}`);
});
