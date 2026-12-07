import test from 'node:test';
import assert from 'node:assert/strict';
import { scopeIds } from './scoped-markup.js';

test('ids in a copied fragment get a prefix and keep their name as data-ref', () => {
  assert.equal(
    scopeIds('<form id="chat-form"><textarea id="chat-input"></textarea></form>', 'pane1'),
    '<form id="pane1-chat-form" data-ref="chat-form"><textarea id="pane1-chat-input" data-ref="chat-input"></textarea></form>',
  );
});

test('references to ids inside the fragment follow them, so popovers and labels still work', () => {
  const html = '<button popovertarget="chat-plus-menu" aria-describedby="chat-model-name chat-model-hint"></button>'
    + '<label for="chat-reasoning"></label><div popover id="chat-plus-menu"></div><span id="chat-model-name"></span>'
    + '<p id="chat-model-hint"></p><input id="chat-reasoning">';
  const scoped = scopeIds(html, 'p');
  assert.match(scoped, /popovertarget="p-chat-plus-menu"/);
  assert.match(scoped, /aria-describedby="p-chat-model-name p-chat-model-hint"/);
  assert.match(scoped, /for="p-chat-reasoning"/);
});

test('references to ids outside the fragment, like shared icons, are left alone', () => {
  const html = '<button aria-controls="elsewhere"><svg><use href="#i-arrow-up" /></svg></button>';
  assert.equal(scopeIds(html, 'p'), html);
});
