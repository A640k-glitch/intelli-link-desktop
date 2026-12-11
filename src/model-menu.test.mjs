import assert from 'node:assert/strict';
import test from 'node:test';
import { effortChoices, modelMenuMarkup, needsNewChat } from './model-menu.js';

test('effort choices start with the model default, then each level by name', () => {
  assert.deepEqual(
    effortChoices([{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'xhigh' }], 'medium'),
    [
      { value: '', label: 'Medium', accessibleLabel: 'Medium (model default)' },
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'xhigh', label: 'Extra high' },
    ],
  );
});

test('without a known default the first effort choice is the provider default', () => {
  assert.deepEqual(effortChoices([], ''), [{ value: '', label: 'Default', accessibleLabel: 'Provider default' }]);
});

const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const options = {
  ready: (provider) => provider !== 'opencode',
  logo: (provider) => `<i class="logo-${provider}"></i>`,
  tag: (model) => ({
    label:
      model.provider === 'claude' ? 'Claude' : model.provider === 'opencode' ? 'OpenCode Models' : 'ChatGPT / Codex',
  }),
  esc,
};
const models = [
  { id: 'gpt-5.5', displayName: 'GPT-5.5', provider: 'codex', reasoning: [{}, {}], contextWindow: 400_000 },
  { id: 'gpt-5.5-mini', displayName: 'GPT-5.5 mini', provider: 'codex', reasoning: [], contextWindow: 0, isFree: true },
  { id: 'claude-opus-5-5', displayName: 'Opus 5.5', provider: 'claude', reasoning: [], contextWindow: 1_000_000 },
  { id: 'opencode/big', displayName: 'Big', provider: 'opencode', reasoning: [], contextWindow: 0 },
];

test('the model menu groups models by provider with free models first', () => {
  const html = modelMenuMarkup(models, { ...options, selectedId: 'gpt-5.5' });
  const sections = html.split('<section>').slice(1);
  assert.equal(sections.length, 3);
  assert.match(sections[0], /^<h3><i class="logo-codex"><\/i>ChatGPT \/ Codex<\/h3>/);
  assert.ok(
    sections[0].indexOf('data-pick="gpt-5.5-mini"') < sections[0].indexOf('data-pick="gpt-5.5"'),
    'free model first',
  );
  assert.match(sections[0], /data-pick="gpt-5.5" aria-pressed="true"/);
  assert.match(sections[0], /400K context · 2 reasoning levels/);
  assert.match(sections[1], /data-pick="claude-opus-5-5" aria-pressed="false"/);
  assert.match(sections[1], /1M context/);
});

test('models of a provider that is not ready are listed but cannot be picked', () => {
  const html = modelMenuMarkup(models, { ...options, selectedId: 'gpt-5.5' });
  assert.match(html, /data-pick="opencode\/big" aria-pressed="false" disabled/);
  assert.match(html, /<small>Unavailable<\/small>/);
});

test('a chat needs a new conversation only when another model is picked', () => {
  assert.equal(needsNewChat('gpt-5.5', 'gpt-5.5'), false);
  assert.equal(needsNewChat('GPT-5.5', 'gpt-5.5'), false);
  assert.equal(needsNewChat('gpt-5.5', ''), false);
  assert.equal(needsNewChat('', 'gpt-5.5'), false);
  assert.equal(needsNewChat('gpt-5.5', 'claude-opus-5-5'), true);
});

test('setModelRows writes rows once and skips identical markup', async () => {
  const { setModelRows } = await import('./model-menu.js');
  let writes = 0;
  const host = {
    dataset: {},
    set innerHTML(value) {
      writes++;
      this.html = value;
    },
  };
  setModelRows(host, '<b>a</b>');
  setModelRows(host, '<b>a</b>');
  setModelRows(host, '<b>b</b>');
  assert.equal(writes, 2);
  assert.equal(host.html, '<b>b</b>');
});
