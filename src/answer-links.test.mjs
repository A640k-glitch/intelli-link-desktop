import assert from 'node:assert/strict';
import test from 'node:test';
import { isInPageLink } from './answer-links.js';

test('relative, hash and query-only links would navigate the app window', () => {
  for (const href of ['#section', '/docs/readme', './x.md', '../x', 'page.html', '?q=1', '//evil.example/x']) {
    assert.equal(isInPageLink(href), true, href);
  }
});

test('absolute web, mail and other scheme links are left to their own handlers', () => {
  for (const href of [
    'https://example.com',
    'http://example.com/a',
    'mailto:a@b.co',
    'file:///C:/x',
    'javascript:alert(1)',
  ]) {
    assert.equal(isInPageLink(href), false, href);
  }
});

test('empty or missing hrefs are not in-page links', () => {
  assert.equal(isInPageLink(''), false);
  assert.equal(isInPageLink(null), false);
  assert.equal(isInPageLink(undefined), false);
});
