import test from 'node:test';
import assert from 'node:assert/strict';
import { sendProductFeedback, formEndpoint } from './product-feedback.mjs';

const ENDPOINT = 'https://formspree.io/f/xyzabcd';
const valid = { type: 'idea', title: 'Split view should remember pane widths', details: 'It goes back to 440 px.' };

function recorder(response = { ok: true, status: 200, json: async () => ({ ok: true }) }) {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url, init }); return response; };
  return { calls, fetch };
}

test('without a configured form nothing is sent and the person is told it is not set up', async () => {
  const { calls, fetch } = recorder();
  const result = await sendProductFeedback(valid, { endpoint: '', fetch });
  assert.equal(result.status, 503);
  assert.match(result.data.error, /not set up/i);
  assert.equal(calls.length, 0);
});

test('a note goes to the form with its type, title and details, and the form confirms it', async () => {
  const { calls, fetch } = recorder();
  const result = await sendProductFeedback(valid, { endpoint: ENDPOINT, fetch });
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ENDPOINT);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Accept, 'application/json');
  const body = calls[0].init.body;
  assert.equal(body.get('_subject'), 'Intelli-Link idea: Split view should remember pane widths');
  assert.equal(body.get('type'), 'Idea');
  assert.equal(body.get('title'), 'Split view should remember pane widths');
  assert.equal(body.get('message'), 'It goes back to 440 px.');
});

test('a note without a known type, a title or details is refused before sending', async () => {
  const { calls, fetch } = recorder();
  for (const bad of [{ ...valid, type: 'spam' }, { ...valid, title: '  ' }, { ...valid, details: '' }, { ...valid, title: 'x'.repeat(201) }, { ...valid, details: 'x'.repeat(8001) }, null]) {
    const result = await sendProductFeedback(bad, { endpoint: ENDPOINT, fetch });
    assert.equal(result.status, 400);
  }
  assert.equal(calls.length, 0);
});

test('when the form refuses the note, its reason is shown and nothing claims it was sent', async () => {
  const { fetch } = recorder({ ok: false, status: 422, json: async () => ({ errors: [{ message: 'File uploads not permitted on this form' }] }) });
  const result = await sendProductFeedback(valid, { endpoint: ENDPOINT, fetch });
  assert.equal(result.status, 502);
  assert.equal(result.data.error, 'File uploads not permitted on this form');
});

test('when the form cannot be reached, the person is told to try again', async () => {
  const fetch = async () => { throw new TypeError('fetch failed'); };
  const result = await sendProductFeedback(valid, { endpoint: ENDPOINT, fetch });
  assert.equal(result.status, 502);
  assert.match(result.data.error, /could not reach/i);
});

const LOG = [
  '2026-12-06T10:00:00Z Codex started: C:\codex.exe (0.50.0)',
  '2026-12-06T10:00:01Z [codex] the user asked me to rewrite their essay',
  '2026-12-06T10:00:02Z [claude] unparsed output: private reply text',
  '2026-12-06T10:00:03Z IPC GET /threads failed: timeout',
].join('\n');

test('diagnostics carry version, OS and log lines, but no agent output, and only when asked', async () => {
  const { calls, fetch } = recorder();
  const diagnostics = async () => ({ version: '2.0.0', os: 'Windows 11 (10.0.26300)', log: LOG });
  await sendProductFeedback(valid, { endpoint: ENDPOINT, fetch, diagnostics });
  assert.equal(calls[0].init.body.get('diagnostics'), null);
  await sendProductFeedback({ ...valid, diagnostics: true }, { endpoint: ENDPOINT, fetch, diagnostics });
  const sent = calls[1].init.body.get('diagnostics');
  assert.match(sent, /Intelli-Link 2\.0\.0/);
  assert.match(sent, /Windows 11/);
  assert.match(sent, /Codex started/);
  assert.match(sent, /IPC GET \/threads failed/);
  assert.doesNotMatch(sent, /essay|private reply/);
});

test('diagnostics keep only the last 200 log lines', async () => {
  const { calls, fetch } = recorder();
  const lines = Array.from({ length: 250 }, (_, i) => `line ${i + 1}`).join('\n');
  await sendProductFeedback({ ...valid, diagnostics: true }, { endpoint: ENDPOINT, fetch, diagnostics: async () => ({ version: '2.0.0', os: 'Windows', log: lines }) });
  const sent = calls[0].init.body.get('diagnostics');
  assert.doesNotMatch(sent, /(^|\n)line 50\n/);
  assert.match(sent, /(^|\n)line 51\n/);
  assert.match(sent, /line 250/);
});

test('attached files are sent with the note under their own names', async () => {
  const { calls, fetch } = recorder();
  const readAttachment = async path => Buffer.from(`bytes of ${path}`);
  await sendProductFeedback({ ...valid, attachments: ['C:/shots/Screenshot.png'] }, { endpoint: ENDPOINT, fetch, readAttachment });
  const file = calls[0].init.body.get('attachment-1');
  assert.equal(file.name, 'Screenshot.png');
  assert.equal(await file.text(), 'bytes of C:/shots/Screenshot.png');
});

test('only a Formspree form address counts as set up', () => {
  assert.equal(formEndpoint('https://formspree.io/f/xyzabcd'), 'https://formspree.io/f/xyzabcd');
  assert.equal(formEndpoint('  https://formspree.io/f/xyzabcd  '), 'https://formspree.io/f/xyzabcd');
  for (const bad of ['', undefined, 'http://formspree.io/f/xyzabcd', 'https://evil.example/f/xyz', 'https://formspree.io.evil.example/f/x', 'https://formspree.io/f/']) {
    assert.equal(formEndpoint(bad), '');
  }
});
