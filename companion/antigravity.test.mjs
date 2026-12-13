import assert from 'node:assert/strict';
import test from 'node:test';
import {
  antigravityArgs,
  antigravityContextWindow,
  antigravityUsageSnapshot,
  createAntigravityRoutes,
  parseAntigravityEvent,
  parseAntigravityModels,
  stripAntigravityPrefix,
} from './antigravity.mjs';

test('parseAntigravityModels parses live agy models output with antigravity/ prefix and contextWindow', () => {
  const raw = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    '',
  ].join('\n');
  const models = parseAntigravityModels(raw);
  assert.equal(models.length, 2);
  assert.equal(models[0].id, 'antigravity/gemini-4-neon-high');
  assert.equal(models[0].displayName, 'Gemini 4 Neon (High)');
  assert.equal(models[0].provider, 'antigravity');
  assert.equal(models[0].contextWindow, 1_000_000);
  assert.equal(models[1].id, 'antigravity/claude-opus-5-5-high');
  assert.equal(models[1].contextWindow, 200_000);
  assert.equal(stripAntigravityPrefix(models[1].id), 'claude-opus-5-5-high');
  assert.equal(antigravityContextWindow('antigravity/gemini-3-pro'), 1_000_000);
  assert.equal(antigravityContextWindow('antigravity/claude-sonnet-4-6'), 200_000);
});

test('antigravityUsageSnapshot formats context window and token totals for the usage popover', () => {
  const first = antigravityUsageSnapshot(
    'antigravity/gemini-4-neon-low',
    { input: 1200, output: 300, reasoning: 50, cached: 400, total: 1500 },
    null,
  );
  assert.equal(first.provider, 'antigravity');
  assert.equal(first.context_window, 1_000_000);
  assert.equal(first.model_context_window, 1_000_000);
  assert.equal(first.last_token_usage.input_tokens, 1600);
  assert.equal(first.total_token_usage.input_tokens, 1200);
  assert.equal(first.total_token_usage.output_tokens, 300);
  assert.equal(first.total_token_usage.reasoning_output_tokens, 50);
  assert.equal(first.total_token_usage.cached_input_tokens, 400);
  assert.equal(first.total_token_usage.total_tokens, 1500);
  assert.equal(first.total_token_usage.turns, 1);

  const second = antigravityUsageSnapshot(
    'antigravity/claude-opus-5-5-high',
    { input: 500, output: 100, reasoning: 0, cached: 0, total: 600 },
    first.total_token_usage,
  );
  assert.equal(second.context_window, 200_000);
  assert.equal(second.last_token_usage.input_tokens, 500);
  assert.equal(second.total_token_usage.total_tokens, 2100);
  assert.equal(second.total_token_usage.turns, 2);
});

test('antigravityArgs builds safe print-mode flags for model, resume, effort and permissions', () => {
  const args = antigravityArgs({
    prompt: 'Hello world',
    model: 'antigravity/gemini-4-neon-medium',
    sessionId: '3eac64ca-d9cb-4654-82bd-ccaef954cc8c',
    effort: 'high',
    permissionMode: 'auto',
  });
  assert.deepEqual(args, [
    '--output-format',
    'stream-json',
    '--model',
    'gemini-4-neon-medium',
    '--effort',
    'high',
    '--mode',
    'accept-edits',
    '--resume',
    '3eac64ca-d9cb-4654-82bd-ccaef954cc8c',
    '-p',
    'Hello world',
  ]);
  const full = antigravityArgs({ prompt: 'Run', model: 'antigravity/gemini-4-neon-low', permissionMode: 'full' });
  assert.ok(full.includes('--dangerously-skip-permissions'));
});

test('parseAntigravityEvent extracts conversation id, streaming delta, usage and final result', () => {
  const init = parseAntigravityEvent(
    JSON.stringify({ event: 'init', conversation_id: 'conv-1', init: { model: 'gemini-4-neon-low' } }),
  );
  assert.equal(init.conversationId, 'conv-1');

  const delta = parseAntigravityEvent(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        conversation_id: 'conv-1',
        state: 'ACTIVE',
        step_type: 'agent_response',
        text_delta: 'Hello',
      },
    }),
  );
  assert.equal(delta.delta, 'Hello');
  assert.equal(delta.conversationId, 'conv-1');

  const done = parseAntigravityEvent(
    JSON.stringify({
      event: 'result',
      result: {
        conversation_id: 'conv-1',
        status: 'SUCCESS',
        response: 'Hello\n',
        usage: { input_tokens: 100, output_tokens: 12, thinking_tokens: 5, total_tokens: 112 },
      },
    }),
  );
  assert.equal(done.done, true);
  assert.equal(done.response, 'Hello\n');
  assert.equal(done.usage.input, 100);
  assert.equal(done.usage.output, 12);
  assert.equal(done.usage.reasoning, 5);
  assert.equal(done.usage.total, 112);

  assert.equal(parseAntigravityEvent('not json'), null);
});

test('createAntigravityRoutes handles status, login and config routes', async () => {
  let saved = null;
  let loggedIn = 0;
  const routes = createAntigravityRoutes({
    parseBody: (text) => JSON.parse(text || '{}'),
    authStatus: async (refresh) => ({ installed: true, signedIn: true, refreshed: refresh, models: [] }),
    startLogin: async () => {
      loggedIn++;
      return { started: true };
    },
    writeConfig: async (patch) => {
      saved = patch;
    },
    resetStatus: () => {},
  });
  const status = await routes.handle('GET', '/antigravity/status', new URLSearchParams('refresh=true'), '');
  assert.equal(status.status, 200);
  assert.equal(status.data.refreshed, true);

  const login = await routes.handle('POST', '/antigravity/login', new URLSearchParams(), '{}');
  assert.equal(login.status, 200);
  assert.equal(loggedIn, 1);

  const bad = await routes.handle(
    'POST',
    '/antigravity/config',
    new URLSearchParams(),
    JSON.stringify({ permissionMode: 'bogus' }),
  );
  assert.equal(bad.status, 400);

  const good = await routes.handle(
    'POST',
    '/antigravity/config',
    new URLSearchParams(),
    JSON.stringify({ permissionMode: 'auto' }),
  );
  assert.equal(good.status, 200);
  assert.deepEqual(saved, { antigravityPermissionMode: 'auto' });

  assert.equal(await routes.handle('GET', '/other', new URLSearchParams(), ''), null);
});
