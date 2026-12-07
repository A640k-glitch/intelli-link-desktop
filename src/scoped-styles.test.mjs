import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeSelector, shareIdStyles } from './scoped-styles.js';

const ids = new Set(['chat-form', 'chat-send']);

test('a rule for a shared id also matches copies that carry the id as data-ref, at the same specificity', () => {
  assert.equal(scopeSelector('#window #chat-form .compose-card', ids), '#window :is(#chat-form,[data-ref="chat-form"]) .compose-card');
  assert.equal(scopeSelector('#chat-send.danger, #chat-form:focus-within', ids),
    ':is(#chat-send,[data-ref="chat-send"]).danger, :is(#chat-form,[data-ref="chat-form"]):focus-within');
});

test('ids that are not shared, or only start the same, are left alone', () => {
  assert.equal(scopeSelector('#chat-form-slot, #chat-history', ids), '#chat-form-slot, #chat-history');
  assert.equal(scopeSelector('.compose-card', ids), '.compose-card');
});

test('rules that test the whole page with :has() keep matching the original only', () => {
  const selector = '#window:has(#chat-form:not([hidden])) > .app-body';
  assert.equal(scopeSelector(selector, ids), selector);
});

test('rules inside media queries are rewritten too, and only once', () => {
  const inner = { selectorText: '#chat-send' };
  const sheet = { cssRules: [{ selectorText: '#chat-form' }, { cssRules: [inner] }] };
  const doc = { styleSheets: [sheet] };
  shareIdStyles(doc, ids);
  shareIdStyles(doc, ids);
  assert.equal(sheet.cssRules[0].selectorText, ':is(#chat-form,[data-ref="chat-form"])');
  assert.equal(inner.selectorText, ':is(#chat-send,[data-ref="chat-send"])');
});

test('a style sheet that cannot be read is skipped', () => {
  const locked = { get cssRules() { throw Error('cross-origin'); } };
  assert.doesNotThrow(() => shareIdStyles({ styleSheets: [locked] }, ids));
});
