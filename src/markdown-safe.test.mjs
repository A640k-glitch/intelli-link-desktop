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
