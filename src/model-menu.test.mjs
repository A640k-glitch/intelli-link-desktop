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

test('the model menu groups models into provider accordions with free models first and recent quick picks', () => {
  const html = modelMenuMarkup(models, {
    ...options,
    selectedId: 'gpt-5.5',
    recentIds: ['claude-opus-5-5', 'opencode/big'],
  });
  assert.match(html, /<section class="model-recent"><h3>Recent<\/h3>/);
  assert.match(html, /<section class="model-recent">[\s\S]*data-pick="claude-opus-5-5"/);
  assert.doesNotMatch(html.split('</section>')[0], /data-pick="opencode\/big"/, 'unready recent model is skipped');

  const sections = html.split('<details class="model-group"').slice(1);
  assert.equal(sections.length, 3);
  assert.match(
    sections[0],
    /^ open><summary class="model-group-head"><i class="logo-codex"><\/i><span class="model-group-title">ChatGPT \/ Codex<\/span>/,
  );
  assert.ok(
    sections[0].indexOf('data-pick="gpt-5.5-mini"') < sections[0].indexOf('data-pick="gpt-5.5"'),
    'free model first',
  );
  assert.match(sections[0], /data-pick="gpt-5.5" aria-pressed="true"/);
  assert.match(sections[0], /400K context · 2 reasoning levels/);
  assert.doesNotMatch(sections[1], /^ open>/, 'non-selected provider starts collapsed');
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

test('a conversation keeps its recorded model visible when the provider no longer lists it', () => {
  const html = modelMenuMarkup(models, { ...options, selectedId: 'gpt-6.3-astra', activeProvider: 'codex' });
  assert.match(html, /data-pick="gpt-6.3-astra" aria-pressed="true" disabled/);
  assert.match(html, /gpt-6.3-astra<small[^>]*>Current chat · Not listed/);
  assert.doesNotMatch(modelMenuMarkup(models, { ...options, selectedId: 'gpt-6.3-astra' }), /6\.3-astra/);
});

test('the picker respects observed effort before any per-thread override, without inventing support', async () => {
  const { effortSelection } = await import('./model-menu.js');
  const choices = effortChoices([{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], 'low');
  assert.equal(effortSelection(choices, null, 'high').index, 2);
  assert.equal(effortSelection(choices, '', 'high').index, 0);
  assert.equal(effortSelection(choices, 'low', 'high').index, 1);
  assert.equal(effortSelection(choices, null, 'future').label, 'Future · recorded');
  assert.equal(effortSelection(choices, null, 'future').index, 0);
});
