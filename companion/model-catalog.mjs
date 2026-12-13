// Only the fields used by a picker or launch may cross the companion boundary.
// Provider responses can contain headers, connection settings and API keys.
const validId = (value) => typeof value === 'string' && /^[\w][\w./:@+\-[\]]{0,199}$/.test(value);
const label = (value, fallback = '') =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : fallback;
const unique = (models) => [...new Map(models.map((model) => [model.id, model])).values()];
const context = (size) => (Number.isSafeInteger(size) && size > 0 ? size : null);
function capabilities(efforts, defaultEffort, size) {
  const values = Array.isArray(efforts) ? efforts.map((item) => item?.reasoningEffort ?? item).filter(validId) : [];
  return {
    supportedReasoningEfforts: [...new Set(values)].map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort: values.includes(defaultEffort) ? defaultEffort : '',
    context_window: context(size),
  };
}

export async function readCodexModels(rpc) {
  const models = [];
  const seen = new Set();
  let cursor;
  do {
    if (seen.has(cursor) || seen.size >= 50) throw Error('The Codex model list did not finish.');
    seen.add(cursor);
    const page = await rpc('model/list', { limit: 100, ...(cursor && { cursor }) }, 15000);
    if (!Array.isArray(page?.data)) throw Error('Codex returned an invalid model list.');
    for (const row of page.data) {
      if (!validId(row?.id) || row.hidden || row.visibility === 'hide') continue;
      models.push({
        id: row.id,
        displayName: label(row.displayName || row.name, row.id),
        description: label(row.description),
        provider: 'codex',
        raw: capabilities(
          row.supportedReasoningEfforts,
          row.defaultReasoningEffort,
          row.contextWindow ?? row.context_window,
        ),
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return unique(models);
}

export function chooseCodexModel(models, requested) {
  if (requested && !models.some((model) => model.id === requested))
    throw Error('The selected Codex model is unavailable. Refresh models and choose another.');
  return requested || models[0]?.id;
}

// A change of account detaches pending work as well as the cached value.
export function catalogCache(ttl, now = Date.now) {
  let entry = null;
  return {
    invalidate() {
      entry = null;
    },
    async read(load, force = false) {
      if (entry?.pending && (!force || entry.force)) return entry.pending;
      if (!force && entry && now() < entry.expires) return entry.value;
      const current = { force };
      entry = current;
      current.pending = load()
        .then((value) => {
          if (entry !== current) throw Error('The provider catalog changed during refresh.');
          current.value = value;
          current.expires = now() + ttl;
          current.pending = null;
          return value;
        })
        .catch((error) => {
          if (entry === current) entry = null;
          throw error;
        });
      return current.pending;
    },
  };
}

export async function readOpenCodeModels(request) {
  const [models, agents] = await Promise.all(
    ['/api/model', '/api/agent'].map(async (path) => {
      const response = await request(path, { redirect: 'error' }).catch(() => null);
      return Array.isArray(response?.data)
        ? response.data.filter((row) => validId(row?.id) && !row.hidden && row.enabled !== false)
        : [];
    }),
  );
  return unique([
    ...agents.map((agent) => ({
      id: 'opencode-agent/' + agent.id,
      rawId: agent.id,
      agentId: agent.id,
      displayName: '[OpenCode Agent] ' + label(agent.name, agent.id),
      description: label(agent.description),
      provider: 'opencode',
      isAgent: true,
      isFree: false,
      raw: capabilities(),
    })),
    ...models.map((model) => {
      const variants = Array.isArray(model.variants)
        ? model.variants.map((v) => v?.id).filter((id) => id !== 'default')
        : [];
      const usage = Array.isArray(model.cost) ? model.cost : [model.cost];
      const providerID = validId(model.providerID) ? model.providerID : undefined;
      return {
        id: 'opencode/' + model.id,
        rawId: model.id,
        displayName: label(model.name, model.id),
        provider: 'opencode',
        providerID,
        isAgent: false,
        isFree: usage.length > 0 && usage.every((cost) => cost?.input === 0 && cost.output === 0),
        needsApiKey: model.needsApiKey === true,
        raw: {
          modelID: validId(model.modelID) ? model.modelID : model.id,
          providerID,
          ...capabilities(variants, model.defaultVariant, model.limit?.context),
        },
      };
    }),
  ]);
}

import { CLAUDE_EFFORTS } from './claude-models.mjs';

const claudeId = (id) => typeof id === 'string' && /^claude-[a-z0-9][a-z0-9.-]{0,72}$/.test(id);

// Initialize Claude Code's machine interface without a user message, tools or saved session.
export async function readClaudeCliModels(run) {
  const args = [
    '--bare',
    '--print',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--tools',
    '',
  ];
  const request = { type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize' } };
  const { stdout } = await run(args, JSON.stringify(request) + '\n');
  for (const line of stdout.split(/\r?\n/)) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const response = event?.response;
    if (event?.type !== 'control_response' || response?.request_id !== 'catalog' || response?.subtype !== 'success')
      continue;
    if (!Array.isArray(response.response?.models)) return [];
    const models = [];
    for (const row of response.response.models) {
      const id = row?.resolvedModel || row?.value?.replace?.(/\[1m\]$/, '');
      if (!claudeId(id)) continue;
      const efforts =
        Array.isArray(row.supportedEffortLevels) && row.supportsEffort !== false
          ? row.supportedEffortLevels.filter((level) => CLAUDE_EFFORTS.includes(level))
          : [];
      const displayName = id.replace(
        /^claude-([a-z]+)-(\d+)-(\d+)$/,
        (_, name, major, minor) => 'Claude ' + name[0].toUpperCase() + name.slice(1) + ' ' + major + '.' + minor,
      );
      models.push({
        id,
        provider: 'claude',
        displayName,
        description: label(row.description),
        raw: capabilities(efforts, row.defaultEffort, row.contextWindow),
      });
    }
    return unique(models);
  }
  return [];
}

export async function readClaudeApiModels(apiKey, request = fetch) {
  const url = new URL('https://api.anthropic.com/v1/models');
  url.searchParams.set('limit', '100');
  const models = [];
  const seen = new Set();
  const signal = AbortSignal.timeout(6000);
  while (true) {
    const response = await request(url, {
      signal,
      redirect: 'error',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    });
    if (!response.ok) throw Error('Could not refresh the Anthropic model list.');
    const page = await response.json();
    if (!Array.isArray(page?.data)) throw Error('Invalid Anthropic model list.');
    for (const row of page.data) {
      if (!claudeId(row?.id)) continue;
      // The direct Messages client does not transmit an effort setting.
      models.push({
        id: row.id,
        provider: 'claude',
        displayName: label(row.display_name, row.id),
        raw: capabilities([], null, row.max_input_tokens),
      });
    }
    if (!page.has_more) return unique(models);
    if (!validId(page.last_id) || seen.has(page.last_id) || seen.size >= 50)
      throw Error('The Anthropic model list did not finish.');
    seen.add(page.last_id);
    url.searchParams.set('after_id', page.last_id);
  }
}
