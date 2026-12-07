import test from 'node:test';
import assert from 'node:assert/strict';
import { chatStartAgents } from './chat-start.js';

const providerOf = id => id.startsWith('claude') ? 'claude' : id.startsWith('opencode') ? 'opencode' : 'codex';
const models = [
  { id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' },
  { id: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra' },
  { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', provider: 'claude' },
  { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', provider: 'claude' },
  { id: 'opencode-agent/build', displayName: '[OpenCode Agent] Build', isAgent: true },
  { id: 'opencode/kimi', displayName: '[OpenCode] Kimi K3' },
];
const providers = [
  { id: 'codex', installed: true, chatReady: true },
  { id: 'claude', installed: true, chatReady: true },
  { id: 'opencode', installed: true, chatReady: true },
];

test('each ready agent offers its model, the chosen one is marked', () => {
  const agents = chatStartAgents({ providers, models, selectedModel: 'gpt-6.2-astra', providerOf });
  assert.deepEqual(agents.map(a => [a.id, a.name, a.model, a.label, a.selected]), [
    ['claude', 'Claude Code', 'claude-opus-5-5', 'Claude Opus 5.5', false],
    ['codex', 'Codex', 'gpt-6.2-astra', 'GPT-6.2 Astra', true],
    ['opencode', 'OpenCode', 'opencode/kimi', 'Kimi K3', false],
  ]);
});

test('an agent remembers the model last picked for it', () => {
  const agents = chatStartAgents({ providers, models, selectedModel: 'gpt-6.2-sol', providerOf, lastModel: { claude: 'claude-sonnet-5-5' } });
  assert.equal(agents.find(a => a.id === 'claude').model, 'claude-sonnet-5-5');
  const stale = chatStartAgents({ providers, models, selectedModel: 'gpt-6.2-sol', providerOf, lastModel: { claude: 'gone' } });
  assert.equal(stale.find(a => a.id === 'claude').model, 'claude-opus-5-5');
});

test('agents that are not ready or have no models are left out', () => {
  const agents = chatStartAgents({
    providers: [{ id: 'codex', installed: true, chatReady: true }, { id: 'claude', installed: false }, { id: 'opencode', installed: true, chatReady: false }],
    models, selectedModel: '', providerOf,
  });
  assert.deepEqual(agents.map(a => a.id), ['codex']);
  assert.deepEqual(chatStartAgents({ providers, models: [], selectedModel: '', providerOf }), []);
});
