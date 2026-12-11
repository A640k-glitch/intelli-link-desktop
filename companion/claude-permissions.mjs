// Claude Code asks for tool permission over its stream-json control protocol
// (`--permission-prompts host`). This turns each request into the shared
// approval the composer card already shows, and writes the user's answer back.

const METHOD = 'claude/can_use_tool';
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export function claudeUserLine(text) {
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content: String(text) } })}\n`;
}

function summarize(tool, input) {
  if (typeof input?.command === 'string') return input.command;
  const target = input?.file_path || input?.notebook_path || input?.path || input?.url || input?.pattern;
  if (typeof target === 'string') return `${tool} ${target}`;
  return tool;
}

function decide(request, input) {
  const decision = String(input?.decision || '').toLowerCase();
  if (decision === 'accept' || decision === 'session') {
    const allow = { behavior: 'allow', updatedInput: request.input };
    if (decision === 'session' && Array.isArray(request.permission_suggestions)) {
      allow.updatedPermissions = request.permission_suggestions.map((rule) => ({ ...rule, destination: 'session' }));
    }
    return allow;
  }
  const deny = { behavior: 'deny', message: 'The user denied this request in Intelli-Link.' };
  if (decision === 'cancel') deny.interrupt = true;
  return deny;
}

export function createClaudePermissions({
  approvals,
  emit,
  write,
  threadId,
  cwd = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const open = new Set();

  function respond(requestId, response) {
    try {
      write(
        `${JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id: requestId, response },
        })}\n`,
      );
    } catch {
      // Claude already exited; there is nobody left to answer.
    }
  }

  function settle(id, requestId, response, closed) {
    if (!open.delete(id)) return;
    const entry = approvals.get(id);
    clearTimeout(entry?.timer);
    approvals.delete(id);
    respond(requestId, response);
    emit('approval-closed', { id, ...closed });
  }

  function handle(event) {
    const request = event?.request;
    if (event?.type !== 'control_request' || request?.subtype !== 'can_use_tool' || !event.request_id) return false;
    const requestId = String(event.request_id);
    const id = `claude:${requestId}`;
    const tool = String(request.tool_name || 'tool');
    const params = {
      provider: 'claude',
      threadId,
      tool,
      command: summarize(tool, request.input),
      description: typeof request.description === 'string' ? request.description : '',
      cwd,
    };
    const timer = setTimeout(
      () => settle(id, requestId, decide(request, { decision: 'deny' }), { reason: 'timeout' }),
      timeoutMs,
    );
    timer.unref?.();
    open.add(id);
    approvals.set(id, {
      id,
      method: METHOD,
      params,
      timer,
      answer: (input) => {
        const response = decide(request, input);
        settle(id, requestId, response, { decision: response.behavior === 'allow' ? 'accept' : 'decline' });
        return response;
      },
    });
    emit('approval', { id, method: METHOD, params, kind: 'command', createdAt: Date.now() });
    return true;
  }

  function dispose() {
    for (const id of [...open]) {
      const entry = approvals.get(id);
      entry?.answer({ decision: 'deny' });
    }
  }

  return { handle, dispose };
}
