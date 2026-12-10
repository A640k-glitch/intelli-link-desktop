import assert from 'node:assert/strict';
import test from 'node:test';
import { methodChoices } from './opencode-connect.js';

test('a provider offers a key choice and one choice per sign-in method', () => {
  const choices = methodChoices({
    methods: [
      { type: 'key' },
      { type: 'oauth', id: 'chatgpt-browser', label: 'Sign in with ChatGPT' },
      { type: 'oauth', id: 'device' },
    ],
  });
  assert.deepEqual(choices, [
    { value: 'key', label: 'API key' },
    { value: 'oauth:chatgpt-browser', label: 'Sign in with ChatGPT' },
    { value: 'oauth:device', label: 'Sign in' },
  ]);
});

test('no provider gives no choices', () => {
  assert.deepEqual(methodChoices(undefined), []);
});
