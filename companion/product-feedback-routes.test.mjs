import assert from 'node:assert/strict';
import test from 'node:test';
import { createProductFeedbackRoutes } from './product-feedback-routes.mjs';

function setup(over = {}) {
  const sent = [];
  const deps = {
    parseBody: (text) => JSON.parse(text || '{}'),
    productFeedbackForm: () => 'https://form.example/submit',
    attachmentError: async () => null,
    sendProductFeedback: async (input, options) => {
      sent.push({ input, options });
      return { status: 200, data: { sent: true } };
    },
    VERSION: '1.0.0',
    LOG_FILE: 'missing.log',
    osVersion: () => 'Windows 11',
    osRelease: () => '10.0',
    readFile: async () => {
      throw Error('missing');
    },
    ...over,
  };
  const routes = createProductFeedbackRoutes(() => deps);
  return { routes, sent };
}

test('only the product-feedback paths are handled', async () => {
  assert.equal(await setup().routes.handle('GET', '/feedback', ''), null);
});

test('GET says whether a form is configured', async () => {
  assert.deepEqual((await setup().routes.handle('GET', '/product-feedback', '')).data, { configured: true });
  const none = setup({ productFeedbackForm: () => null });
  assert.deepEqual((await none.routes.handle('GET', '/product-feedback', '')).data, { configured: false });
});

test('POST rejects a bad attachment, otherwise sends the note with diagnostics', async () => {
  const bad = setup({ attachmentError: async () => 'Too big.' });
  assert.deepEqual(await bad.routes.handle('POST', '/product-feedback', JSON.stringify({ attachments: ['x'] })), {
    status: 400,
    data: { error: 'Too big.' },
  });
  const { routes, sent } = setup();
  const result = await routes.handle('POST', '/product-feedback', JSON.stringify({ message: 'hi' }));
  assert.deepEqual(result, { status: 200, data: { sent: true } });
  assert.equal(sent[0].options.endpoint, 'https://form.example/submit');
  assert.deepEqual(sent[0].input.attachments, []);
  const diagnostics = await sent[0].options.diagnostics();
  assert.deepEqual(diagnostics, { version: '1.0.0', os: 'Windows 11 (10.0)', log: '' });
});
