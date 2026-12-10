import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenCodeAccounts, isOpenCodeAccountId, openCodeLimitRows } from './opencode-accounts.mjs';

const PALETTE = ['#111111', '#222222', '#333333'];

function setup({ credentials = [], integrations = [], fail = null } = {}) {
  const calls = [];
  let colours = {};
  const request = async (method, path, body) => {
    calls.push([method, path, body]);
    if (fail?.(method, path)) throw Error(fail(method, path));
    if (method === 'GET' && path === '/api/credential') return { data: credentials };
    if (method === 'GET' && path === '/api/integration') return { data: integrations };
    if (path.endsWith('/connect/oauth') && method === 'POST')
      return { data: { attemptID: 'att_1', url: 'https://x/y', mode: 'code', time: { expires: 99 } } };
    if (method === 'GET' && path.includes('/connect/oauth/')) return { data: { status: 'pending' } };
    return null;
  };
  const accounts = createOpenCodeAccounts({
    request,
    palette: PALETTE,
    colourStore: {
      load: async () => ({ ...colours }),
      save: async (map) => {
        colours = map;
      },
    },
  });
  return { accounts, calls, colours: () => colours };
}
const credential = (id, extra = {}) => ({
  id,
  integrationID: 'openai',
  label: 'OpenAI',
  active: false,
  value: { type: 'oauth' },
  ...extra,
});
const integration = (id, name = id, types = ['key']) => ({
  id,
  name,
  methods: types.map((type) => ({ type, id: type === 'oauth' ? 'sign-in' : undefined, label: 'Sign in' })),
});

test('credentials become accounts with names, kinds and distinct colours', async () => {
  const { accounts, colours } = setup({
    credentials: [
      credential('cred_a', { active: true }),
      credential('cred_b', { integrationID: 'groq', label: 'Work', value: { type: 'key' } }),
    ],
    integrations: [integration('openai', 'OpenAI', ['oauth']), integration('groq', 'Groq')],
  });
  const list = (await accounts.list()).filter((a) => a.id !== 'opencode:local');
  assert.deepEqual(
    list.map((a) => [a.id, a.kind, a.integrationName, a.label, a.active]),
    [
      ['opencode:cred_a', 'oauth', 'OpenAI', 'OpenAI', true],
      ['opencode:cred_b', 'api_key', 'Groq', 'Work', false],
    ],
  );
  assert.deepEqual(
    list.map((a) => a.color),
    ['#111111', '#222222'],
  );
  assert.deepEqual(colours(), { cred_a: '#111111', cred_b: '#222222', local: '#333333' });
});

test('OpenCode own sign-ins are told apart from the providers it runs models with', async () => {
  const { accounts } = setup({
    credentials: [credential('cred_a'), credential('cred_b', { integrationID: 'opencode', label: 'Me' })],
    integrations: [integration('openai', 'OpenAI'), integration('opencode', 'OpenCode Console')],
  });
  assert.deepEqual(
    (await accounts.list()).map((a) => [a.integrationName, a.own]),
    [
      ['OpenAI', false],
      ['OpenCode Console', true],
    ],
  );
});

test('a saved colour is kept and one for a removed credential is dropped', async () => {
  const { accounts, colours } = setup({ credentials: [credential('cred_a')] });
  await accounts.update('opencode:cred_a', { color: '#333333' });
  assert.equal((await accounts.list()).find((a) => a.id === 'opencode:cred_a').color, '#333333');
  const gone = setup({ credentials: [] });
  await gone.accounts.list();
  assert.deepEqual(gone.colours(), { local: '#111111' });
  assert.equal(colours().cred_a, '#333333');
});

test('rename, colour and ids are validated before anything is sent', async () => {
  const { accounts, calls } = setup({ credentials: [credential('cred_a')] });
  await assert.rejects(accounts.update('opencode:cred_a', { label: '   ' }), /Enter a name/);
  await assert.rejects(accounts.update('opencode:cred_a', { color: 'red' }), /colour/);
  await assert.rejects(accounts.activate('cred_a'), /Choose an OpenCode account/);
  await assert.rejects(accounts.remove('opencode:../x'), /Choose an OpenCode account/);
  assert.equal(calls.length, 0);
  await accounts.update('opencode:cred_a', { label: ' Personal ' });
  assert.deepEqual(calls[0], ['PATCH', '/api/credential/cred_a', { label: 'Personal' }]);
});

test('activate and remove use the credential routes', async () => {
  const { accounts, calls } = setup({ credentials: [credential('cred_a')] });
  await accounts.activate('opencode:cred_a');
  await accounts.remove('opencode:cred_a');
  assert.deepEqual(
    calls.map((c) => c.slice(0, 2)),
    [
      ['POST', '/api/credential/cred_a/activate'],
      ['DELETE', '/api/credential/cred_a'],
    ],
  );
});

test('ensureActive switches only when the account is not already in use', async () => {
  const { accounts, calls } = setup({ credentials: [credential('cred_a', { active: true }), credential('cred_b')] });
  assert.equal(await accounts.ensureActive('opencode:cred_a'), false);
  assert.equal(await accounts.ensureActive('claude-account'), false);
  assert.equal(await accounts.ensureActive('opencode:missing'), false);
  assert.equal(await accounts.ensureActive('opencode:cred_b'), true);
  assert.equal(calls.filter((c) => c[1].endsWith('/activate')).length, 1);
});

test('connecting a key validates input and never repeats the key in an error', async () => {
  const key = 'sk-very-secret-key-123';
  const { accounts, calls } = setup({ fail: (_m, p) => (p.includes('/connect/key') ? `bad key ${key}` : null) });
  await assert.rejects(accounts.connectKey({ integrationID: '../x', key }), /valid provider/);
  await assert.rejects(accounts.connectKey({ integrationID: 'groq', key: 'short' }), /Paste the API key/);
  assert.equal(calls.length, 0);
  await assert.rejects(accounts.connectKey({ integrationID: 'groq', key }), (error) => !error.message.includes(key));
});

test('OAuth sign-in begins, reports status and completes with a pasted code', async () => {
  const { accounts, calls } = setup();
  const attempt = await accounts.beginOAuth({ integrationID: 'openai', methodID: 'chatgpt-browser', label: 'Me' });
  assert.deepEqual([attempt.attemptID, attempt.mode, attempt.url], ['att_1', 'code', 'https://x/y']);
  assert.deepEqual(await accounts.oauthStatus('openai', 'att_1'), { status: 'pending', message: '' });
  await accounts.completeOAuth('openai', 'att_1', ' abc ');
  assert.deepEqual(calls.at(-1), ['POST', '/api/integration/openai/connect/oauth/att_1/complete', { code: 'abc' }]);
  await assert.rejects(accounts.beginOAuth({ integrationID: 'openai', methodID: 'a b' }), /sign-in method/);
});

test('the provider list offers only key and OAuth sign-in methods', async () => {
  const { accounts } = setup({
    integrations: [
      integration('groq'),
      integration('envonly', 'Env', []),
      { id: 'weird id', name: 'x', methods: [{ type: 'key' }] },
    ],
  });
  assert.deepEqual(
    (await accounts.integrations()).map((i) => i.id),
    ['groq'],
  );
});

test('usage windows become percentage rows, and no workspace gives none', async () => {
  const window = (percent, limited = false) => ({ percent, limited, resetsAt: 1_800_000_000_000 });
  const rows = openCodeLimitRows({
    go: { rolling: window(12.4), weekly: window(130, true), monthly: { percent: 'x' } },
  });
  assert.deepEqual(
    rows.map((r) => [r.label, r.usedPercent, r.limited]),
    [
      ['Rolling', 12, false],
      ['Weekly', 100, true],
    ],
  );
  assert.match(rows[0].resetsAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(openCodeLimitRows(null), []);
  assert.equal(await setup().accounts.limits(), null);
  assert.equal(isOpenCodeAccountId('opencode:x'), true);
});

test('OpenCode itself is always an account with a name and a colour, even offline', async () => {
  const { accounts } = setup({ fail: () => 'offline' });
  const [local] = await accounts.list();
  assert.equal(local.id, 'opencode:local');
  assert.equal(local.kind, 'local');
  assert.equal(local.own, true);
  assert.equal(local.label, 'OpenCode');
  assert.match(local.color, /^#/);
  assert.equal(local.active, true);
});

test('the built-in OpenCode account can be renamed and recoloured, but not removed', async () => {
  const { accounts, colours } = setup();
  const renamed = await accounts.update('opencode:local', { label: ' Work OpenCode ', color: '#333333' });
  assert.equal(renamed.label, 'Work OpenCode');
  assert.equal(renamed.color, '#333333');
  assert.equal((await accounts.list())[0].label, 'Work OpenCode');
  assert.equal(colours().local, '#333333');
  await assert.rejects(() => accounts.remove('opencode:local'), /can't be removed/);
  assert.equal(await accounts.ensureActive('opencode:local'), false);
});

test('a signed-in OpenCode Console account replaces the built-in one', async () => {
  const { accounts } = setup({ credentials: [credential('cred_1', { integrationID: 'opencode', label: 'Me' })] });
  const list = await accounts.list();
  assert.equal(
    list.some((account) => account.id === 'opencode:local'),
    false,
  );
  assert.equal(list.find((account) => account.own)?.label, 'Me');
});
