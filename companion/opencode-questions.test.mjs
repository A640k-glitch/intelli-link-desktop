import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openCodeQuestions } from './opencode-questions.mjs';

test('a pending OpenCode form can be recovered and answered once in its original session', async () => {
  const form = { id: 'form1', sessionID: 'chat1', title: 'Next capability', fields: [
    { key: 'next', type: 'string', title: 'What should we build?', options: [{ value: 'schedule', label: 'Scheduled runs', description: 'Run tasks later' }], custom: true },
    { key: 'days', type: 'multiselect', title: 'Which days?', options: [{ value: 'mon', label: 'Monday' }, { value: 'fri', label: 'Friday' }] },
  ] };
  const calls = [];
  const bridge = openCodeQuestions(async (url, options) => {
    if (!options) return { data: [form, { ...form, id: 'external', sessionID: 'other' }] };
    calls.push([url, options.method, JSON.parse(options.body)]);
  }, id => id === 'chat1', () => {});
  await bridge.recover();
  bridge.event({ type: 'form.created', data: { form } });
  assert.equal(bridge.list().length, 1);
  const [pending] = bridge.list();
  assert.equal(pending.params.questions[0].options[0].description, 'Run tasks later');
  assert.equal(pending.params.questions[1].multiple, true);
  await bridge.resolve(pending.id, { decision: 'accept', answers: { next: { answers: ['schedule'] }, days: { answers: ['mon', 'fri'] } } });
  assert.deepEqual(calls, [['/api/session/chat1/form/form1/reply', 'POST', { answer: { next: 'schedule', days: ['mon', 'fri'] } }]]);
  assert.equal(bridge.list().length, 0);
});
