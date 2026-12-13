import assert from 'node:assert/strict';
import test from 'node:test';
import { readCodexModels } from './model-catalog.mjs';

test('Codex walks the catalog, keeps only visible models and never substitutes another requested model', async () => {
  const pages = [
    { data: [{ id: 'gpt-6.2-sol' }, { id: 'internal', hidden: true }], nextCursor: 'more' },
    {
      data: [
        {
          id: 'gpt-6.3-astra',
          displayName: 'GPT-6.3-Astra',
          supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
          privateField: 'secret',
        },
        { id: 'gpt-6.2-sol' },
      ],
    },
  ];
  const models = await readCodexModels(async (method, params) => {
    assert.equal(method, 'model/list');
    return pages[params.cursor === 'more' ? 1 : 0];
  });
  assert.deepEqual(
    models.map((model) => model.id),
    ['gpt-6.2-sol', 'gpt-6.3-astra'],
  );
  assert.deepEqual(models[1].raw.supportedReasoningEfforts, [{ reasoningEffort: 'high' }]);
  assert.doesNotMatch(JSON.stringify(models), /secret/);
});

test('fresh reads bypass warm catalogs and invalidation discards late responses from the previous account', async () => {
  const { catalogCache, chooseCodexModel } = await import('./model-catalog.mjs');
  let now = 0;
  const cache = catalogCache(15000, () => now);
  let finish;
  const pending = cache.read(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  cache.invalidate();
  assert.equal(await cache.read(async () => 'B'), 'B');
  finish('A');
  await assert.rejects(pending, /changed/);
  assert.equal(await cache.read(async () => 'C'), 'B');
  assert.equal(await cache.read(async () => 'C', true), 'C');
  now = 15001;
  assert.equal(await cache.read(async () => 'D'), 'D');
  assert.throws(() => chooseCodexModel([{ id: 'A' }], 'B'), /unavailable/);
  assert.equal(chooseCodexModel([{ id: 'A' }, { id: 'B' }], 'B'), 'B');
});

test('OpenCode exposes enabled models and visible agents without credentials or invented capabilities', async () => {
  const { readOpenCodeModels } = await import('./model-catalog.mjs');
  const models = await readOpenCodeModels(async (path) => ({
    data:
      path === '/api/agent'
        ? [
            { id: 'build', request: { token: 'secret' } },
            { id: 'hidden', hidden: true },
          ]
        : [
            {
              id: 'gpt',
              modelID: 'gpt-6.3-astra',
              providerID: 'openai',
              headers: { Authorization: 'secret' },
              settings: { apiKey: 'secret' },
              variants: [{ id: 'high' }, { id: 'default' }],
            },
            { id: 'unavailable', enabled: false },
            { id: 'no', hidden: true },
            { id: 'free-name-only', cost: [{ input: 0, output: 1 }] },
            { id: 'zero', cost: [{ input: 0, output: 0 }], limit: { context: 200000 } },
          ],
  }));
  assert.deepEqual(
    models.map((m) => m.id),
    ['opencode-agent/build', 'opencode/gpt', 'opencode/free-name-only', 'opencode/zero'],
  );
  assert.doesNotMatch(JSON.stringify(models), /secret/);
  assert.deepEqual(models[0].raw.supportedReasoningEfforts, []);
  assert.equal(models[0].isFree, false);
  assert.equal(models[1].raw.context_window, null);
  assert.equal(models[1].raw.modelID, 'gpt-6.3-astra');
  assert.deepEqual(models[1].raw.supportedReasoningEfforts, [{ reasoningEffort: 'high' }]);
  assert.equal(models[2].isFree, false);
  assert.equal(models[3].isFree, true);
  assert.equal(models[3].raw.context_window, 200000);
});

test('Claude CLI uses only the initialization response and retains resolved IDs with their reported effort levels', async () => {
  const { readClaudeCliModels } = await import('./model-catalog.mjs');
  const result = await readClaudeCliModels(async (args, input) => {
    assert.ok(
      args.includes('--bare') && args.includes('--no-session-persistence') && args.includes('--strict-mcp-config'),
    );
    assert.deepEqual(JSON.parse(input), {
      type: 'control_request',
      request_id: 'catalog',
      request: { subtype: 'initialize' },
    });
    return {
      stdout: JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: 'catalog',
          response: {
            account: { token: 'secret' },
            models: [
              { value: 'default', resolvedModel: 'claude-next-6-2' },
              { value: 'next', resolvedModel: 'claude-next-6-2', supportedEffortLevels: ['medium', 'unsupported'] },
              { value: '--unsafe' },
              { resolvedModel: 'other-provider' },
            ],
          },
        },
      }),
    };
  });
  assert.deepEqual(
    result.map((model) => model.id),
    ['claude-next-6-2'],
  );
  assert.deepEqual(result[0].raw.supportedReasoningEfforts, [{ reasoningEffort: 'medium' }]);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('Claude API catalog uses the fixed HTTPS origin, never follows redirects, and walks pages', async () => {
  const { readClaudeApiModels } = await import('./model-catalog.mjs');
  const models = await readClaudeApiModels('test-key', async (url, options) => {
    assert.equal(url.origin, 'https://api.anthropic.com');
    assert.equal(url.pathname, '/v1/models');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['x-api-key'], 'test-key');
    return Response.json(
      url.searchParams.has('after_id')
        ? { data: [{ id: 'claude-next-7-7', max_input_tokens: 123456 }], has_more: false }
        : { data: [{ id: 'claude-next-6-4', display_name: 'Next 6.4' }], last_id: 'claude-next-6-4', has_more: true },
    );
  });
  assert.deepEqual(
    models.map((model) => model.id),
    ['claude-next-6-4', 'claude-next-7-7'],
  );
  assert.equal(models[1].raw.context_window, 123456);
  assert.doesNotMatch(JSON.stringify(models), /test-key/);
});
