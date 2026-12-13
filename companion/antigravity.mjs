// Google Antigravity CLI (`agy`) provider adapter:
// parses `agy models`, builds print-mode streaming CLI arguments, parses
// NDJSON stream-json events, and exposes /antigravity/* companion routes.

const PREFIX = 'antigravity/';
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const PERMISSION_MODES = ['ask', 'auto', 'full'];

export function stripAntigravityPrefix(model) {
  const value = String(model || '').trim();
  return value.startsWith(PREFIX) ? value.slice(PREFIX.length) : value;
}

export function antigravityContextWindow(model) {
  const id = stripAntigravityPrefix(model).toLowerCase();
  if (id.startsWith('gemini-')) return 1_000_000;
  if (id.startsWith('claude-')) return 200_000;
  return 200_000;
}

export function antigravityUsageSnapshot(model, usage, previousTotals = null) {
  if (!usage || typeof usage !== 'object') return null;
  const contextWindow = antigravityContextWindow(model);
  const base = previousTotals || {
    input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    cached_input_tokens: 0,
    total_tokens: 0,
    turns: 0,
  };
  const input = Number(usage.input || 0);
  const output = Number(usage.output || 0);
  const reasoning = Number(usage.reasoning || 0);
  const cached = Number(usage.cached || 0);
  const total = Number(usage.total || input + output);
  return {
    provider: 'antigravity',
    model: String(model || ''),
    context_window: contextWindow,
    model_context_window: contextWindow,
    last_token_usage: {
      input_tokens: input + cached,
      output_tokens: output,
      reasoning_output_tokens: reasoning,
      cached_input_tokens: cached,
      total_tokens: total,
    },
    total_token_usage: {
      input_tokens: Number(base.input_tokens || 0) + input,
      output_tokens: Number(base.output_tokens || 0) + output,
      reasoning_output_tokens: Number(base.reasoning_output_tokens || 0) + reasoning,
      cached_input_tokens: Number(base.cached_input_tokens || 0) + cached,
      total_tokens: Number(base.total_tokens || 0) + total,
      turns: Number(base.turns || 0) + 1,
    },
  };
}

export function parseAntigravityModels(stdout) {
  const seen = new Set();
  const models = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line?.includes('\t')) continue;
    const [rawId, ...rest] = line.split('\t');
    const cleanId = rawId.trim();
    const displayName = rest.join('\t').trim() || cleanId;
    if (!cleanId || /\s/.test(cleanId)) continue;
    const id = `${PREFIX}${cleanId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      model: id,
      rawId: cleanId,
      displayName,
      provider: 'antigravity',
      contextWindow: antigravityContextWindow(cleanId),
      description: 'Google Antigravity subscription model',
      isFree: false,
      needsApiKey: false,
      supportedReasoningEfforts: [],
    });
  }
  return models;
}

export function antigravityArgs({ prompt, model = '', sessionId = '', effort = '', permissionMode = 'ask' } = {}) {
  const args = ['--output-format', 'stream-json'];
  const rawModel = stripAntigravityPrefix(model);
  if (rawModel) args.push('--model', rawModel);
  if (effort && EFFORTS.has(String(effort).toLowerCase())) {
    args.push('--effort', String(effort).toLowerCase());
  }
  if (permissionMode === 'full') args.push('--dangerously-skip-permissions');
  else if (permissionMode === 'auto') args.push('--mode', 'accept-edits');
  if (sessionId) args.push('--resume', String(sessionId));
  args.push('-p', String(prompt || ''));
  return args;
}

function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const input = Number(usage.input_tokens || 0);
  const output = Number(usage.output_tokens || 0);
  const reasoning = Number(usage.thinking_tokens || 0);
  const cached = Number(usage.cache_read_tokens || 0);
  const total = Number(usage.total_tokens || input + output);
  return { input, output, reasoning, cached, total };
}

export function parseAntigravityEvent(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed?.startsWith('{')) return null;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  if (parsed.event === 'init') {
    return {
      type: 'init',
      conversationId: parsed.conversation_id || null,
      model: parsed.init?.model || null,
    };
  }
  if (parsed.event === 'step_update' && parsed.step_update) {
    const step = parsed.step_update;
    return {
      type: 'step',
      conversationId: step.conversation_id || null,
      stepType: step.step_type || '',
      state: step.state || '',
      delta: step.step_type === 'agent_response' && typeof step.text_delta === 'string' ? step.text_delta : '',
      usage: normalizeUsage(step.usage),
    };
  }
  if (parsed.event === 'result' && parsed.result) {
    const result = parsed.result;
    const failed = result.status && result.status !== 'SUCCESS';
    return {
      type: 'result',
      done: true,
      conversationId: result.conversation_id || null,
      response: typeof result.response === 'string' ? result.response : '',
      error: failed ? result.error || `Antigravity returned status ${result.status}.` : null,
      usage: normalizeUsage(result.usage),
    };
  }
  if (parsed.event === 'error' || parsed.error) {
    return {
      type: 'error',
      done: true,
      error: String(parsed.error?.message || parsed.error || 'Antigravity request failed.'),
    };
  }
  return null;
}

export function createAntigravityRoutes({ parseBody, authStatus, startLogin, readConfig, writeConfig, resetStatus }) {
  const ok = (data) => ({ status: 200, data });
  async function handle(method, pathname, searchParams, bodyText) {
    if (method === 'GET' && pathname === '/antigravity/status') {
      return ok(await authStatus(searchParams.get('refresh') === 'true'));
    }
    if (method === 'GET' && pathname === '/antigravity/config') {
      const cfg = (await readConfig?.().catch(() => ({}))) || {};
      const permissionMode = PERMISSION_MODES.includes(cfg.antigravityPermissionMode)
        ? cfg.antigravityPermissionMode
        : 'ask';
      return ok({ permissionMode });
    }
    if (method !== 'POST') return null;
    if (pathname === '/antigravity/login') {
      return ok(await startLogin());
    }
    if (pathname === '/antigravity/config') {
      const mode = String(parseBody(bodyText).permissionMode || '');
      if (!PERMISSION_MODES.includes(mode)) {
        return { status: 400, data: { error: 'Unknown Antigravity permission mode.' } };
      }
      await writeConfig({ antigravityPermissionMode: mode });
      resetStatus();
      return ok({ saved: true, permissionMode: mode });
    }
    return null;
  }
  return { handle };
}
