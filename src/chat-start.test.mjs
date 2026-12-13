import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chatFolder,
  chatStartAgents,
  cleanFolderPath,
  folderKey,
  keepsSelection,
  needsFreshChat,
} from './chat-start.js';

const providerOf = (id) => (id.startsWith('claude') ? 'claude' : id.startsWith('opencode') ? 'opencode' : 'codex');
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
  assert.deepEqual(
    agents.map((a) => [a.id, a.name, a.model, a.label, a.selected]),
    [
      ['claude', 'Claude Code', 'claude-opus-5-5', 'Claude Opus 5.5', false],
      ['codex', 'Codex', 'gpt-6.2-astra', 'GPT-6.2 Astra', true],
      ['opencode', 'OpenCode', 'opencode/kimi', 'Kimi K3', false],
    ],
  );
});

test('an agent remembers the model last picked for it', () => {
  const agents = chatStartAgents({
    providers,
    models,
    selectedModel: 'gpt-6.2-sol',
    providerOf,
    lastModel: { claude: 'claude-sonnet-5-5' },
  });
  assert.equal(agents.find((a) => a.id === 'claude').model, 'claude-sonnet-5-5');
  const stale = chatStartAgents({
    providers,
    models,
    selectedModel: 'gpt-6.2-sol',
    providerOf,
    lastModel: { claude: 'gone' },
  });
  assert.equal(stale.find((a) => a.id === 'claude').model, 'claude-opus-5-5');
});

test('agents that are not ready or have no models are left out', () => {
  const agents = chatStartAgents({
    providers: [
      { id: 'codex', installed: true, chatReady: true },
      { id: 'claude', installed: false },
      { id: 'opencode', installed: true, chatReady: false },
    ],
    models,
    selectedModel: '',
    providerOf,
  });
  assert.deepEqual(
    agents.map((a) => a.id),
    ['codex'],
  );
  assert.deepEqual(chatStartAgents({ providers, models: [], selectedModel: '', providerOf }), []);
});

test('an agent never starts on a model that is out of usage', () => {
  const blocked = (provider, model) => provider === 'codex' || model === 'claude-sonnet-5-5';
  const agents = chatStartAgents({
    providers,
    models,
    selectedModel: 'claude-sonnet-5-5',
    providerOf,
    lastModel: { claude: 'claude-sonnet-5-5' },
    blocked,
  });
  const claude = agents.find((a) => a.id === 'claude');
  assert.equal(claude.model, 'claude-opus-5-5');
  assert.equal(claude.blocked, false);
  // Every Codex model is out: the card stays, marked, so it is not picked by default.
  assert.equal(agents.find((a) => a.id === 'codex').blocked, true);
});

test('a new chat sends in the folder its composer shows', () => {
  assert.equal(chatFolder({ chat: { cwd: null, threadId: null }, chatCwd: 'C:workapp' }), 'C:workapp');
  assert.equal(chatFolder({ chat: { cwd: 'C:other', threadId: null }, chatCwd: 'C:workapp' }), 'C:other');
  // A chat that already exists never borrows the last folder.
  assert.equal(chatFolder({ chat: { cwd: null, threadId: 't1' }, chatCwd: 'C:workapp' }), '');
  assert.equal(chatFolder({ chat: null, chatCwd: 'C:workapp' }), 'C:workapp');
});

test('a new chat with no last folder uses the obvious default instead of asking', () => {
  assert.equal(
    chatFolder({ chat: { cwd: null, threadId: null }, chatCwd: '', defaultFolder: 'C:\\work\\app' }),
    'C:\\work\\app',
  );
  assert.equal(
    chatFolder({ chat: { cwd: null, threadId: null }, chatCwd: 'C:\\last', defaultFolder: 'C:\\work\\app' }),
    'C:\\last',
  );
  // An existing chat still never borrows a folder.
  assert.equal(chatFolder({ chat: { cwd: null, threadId: 't1' }, chatCwd: '', defaultFolder: 'C:\\work\\app' }), '');
});

test('a chat with no thread yet is sent as a new chat, so the message never lands in another chat', () => {
  // The companion may still have another chat selected; a chat that has no
  // thread yet must say it is new instead of relying on that selection.
  assert.equal(needsFreshChat({ chat: { cwd: null, threadId: null } }), true);
  assert.equal(needsFreshChat({ chat: { cwd: 'C:/work/app', threadId: null } }), true);
  assert.equal(needsFreshChat({ chat: null }), true);
  // An existing chat keeps its thread; a pending fork carries its context on
  // the companion's selected chat.
  assert.equal(needsFreshChat({ chat: { cwd: 'C:/work/app', threadId: 't1' } }), false);
  assert.equal(needsFreshChat({ chat: { cwd: 'C:/work/app', threadId: null, forkPending: true } }), false);
});

test('a chat that was just started stays selected until the session list catches up', () => {
  const threads = [{ id: 'older' }];
  // The new thread is not in the list yet, but it is the open chat: keep it.
  assert.equal(keepsSelection({ selected: 'new1', threads, chat: { threadId: 'new1' } }), true);
  assert.equal(keepsSelection({ selected: 'older', threads, chat: null }), true);
  // A selection that is neither listed nor open falls back.
  assert.equal(keepsSelection({ selected: 'gone', threads, chat: { threadId: 'other' } }), false);
  assert.equal(keepsSelection({ selected: '', threads, chat: { threadId: '' } }), false);
});

test('Windows extended-length folder paths normalize and deduplicate with normal paths', () => {
  assert.equal(cleanFolderPath('\\\\?\\C:\\Users\\USER\\app'), 'C:\\Users\\USER\\app');
  assert.equal(cleanFolderPath('\\\\?\\UNC\\server\\share\\app'), '\\\\server\\share\\app');
  assert.equal(folderKey('\\\\?\\C:\\Users\\USER\\app\\'), folderKey('C:/Users/USER/app'));
});
