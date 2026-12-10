import assert from 'node:assert/strict';
import test from 'node:test';
import { isInPageLink } from './answer-links.js';

test('relative, hash, query-only and other-scheme links would navigate the app window', () => {
  const hrefs = ['#section', '/docs/readme', './x.md', '../x', 'page.html', '?q=1', '//evil.example/x'];
  hrefs.push('tel:123', 'ftp://h/f', 'file:///C:/x', 'javascript:alert(1)', 'sms:1');
  for (const href of hrefs) assert.equal(isInPageLink(href), true, href);
});

test('web and mail links are left to their own handlers', () => {
  for (const href of ['https://example.com', 'http://example.com/a', 'mailto:a@b.co', 'HTTPS://EXAMPLE.COM']) {
    assert.equal(isInPageLink(href), false, href);
  }
});

test('empty or missing hrefs are not in-page links', () => {
  assert.equal(isInPageLink(''), false);
  assert.equal(isInPageLink(null), false);
  assert.equal(isInPageLink(undefined), false);
});
