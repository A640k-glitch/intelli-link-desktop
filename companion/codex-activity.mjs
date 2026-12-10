// Maps Codex thread items to chat activity entries and updates team member state from them (pure functions).
// Moved out of companion.mjs; only whitespace formatting differs.

const persistentCommandPattern =
  /(?:\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|preview)\b|\bvite\b.*\b(?:--host|dev)\b|\bnext\s+dev\b|\bastro\s+dev\b|\bwebpack\s+serve\b|\bpython(?:3)?\s+-m\s+http\.server\b|\bcargo\s+tauri\s+dev\b|\bdocker\s+compose\s+up\b|\buvicorn\b|\bflask\s+run\b|\bng\s+serve\b|\bngrok\b|\bcloudflared\s+tunnel\b)/i;
const finiteCommandPattern =
  /\b(?:test|vitest|jest|pytest|lint|clippy|check|build|compile|bundle|install|format|typecheck)\b/i;

function safeActivityValue(value, depth = 0) {
  if (depth > 5) return '[truncated]';
  if (typeof value === 'string') return value.length > 2400 ? `${value.slice(0, 2400)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 12).map((entry) => safeActivityValue(entry, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 40)
        .map(([key, entry]) => [
          key,
          /password|secret|token|api.?key|authorization|cookie/i.test(key)
            ? '[redacted]'
            : safeActivityValue(entry, depth + 1),
        ]),
    );
  }
  return value;
}

function activityEntry(item, method) {
  const done = method === 'item/completed';
  const status = done ? item.status || 'Completed' : 'Running';
  const entry = { id: `activity:${item.id}`, role: 'tool', text: '', status, at: new Date().toISOString() };
  if (item.type === 'commandExecution') {
    entry.text = 'Terminal command';
    entry.command = item.command || '';
    entry.output = item.aggregatedOutput || '';
    entry.processId = item.processId || null;
    entry.cwd = item.cwd || null;
    entry.durationMs = item.durationMs || null;
    entry.exitCode = item.exitCode ?? null;
    if (
      persistentCommandPattern.test(entry.command) &&
      /^(running|in.?progress|background process started)$/i.test(status)
    ) {
      entry.persistent = true;
      entry.persistentSince = entry.at;
    }
    return entry;
  }
  if (item.type === 'webSearch') {
    entry.text = `Web search · ${item.query || item.action?.query || 'Search query unavailable'}`;
    entry.output = JSON.stringify(
      safeActivityValue({ query: item.query, action: item.action, results: item.results }),
      null,
      2,
    );
    return entry;
  }
  if (item.type === 'mcpToolCall') {
    entry.text = `MCP · ${item.server || 'server unavailable'} / ${item.tool || 'tool unavailable'}`;
    entry.output = JSON.stringify(
      safeActivityValue({
        server: item.server,
        tool: item.tool,
        arguments: item.arguments,
        result: item.result,
        error: item.error,
      }),
      null,
      2,
    );
    return entry;
  }
  if (item.type === 'collabAgentToolCall') {
    entry.text = `Subagent coordination · ${item.tool || 'agent tool'}`;
    entry.output = JSON.stringify(
      safeActivityValue({
        tool: item.tool,
        prompt: item.prompt,
        model: item.model,
        reasoningEffort: item.reasoningEffort,
        receiverThreadIds: item.receiverThreadIds,
        agentsStates: item.agentsStates,
      }),
      null,
      2,
    );
    return entry;
  }
  if (item.type === 'subAgentActivity') {
    const pathName = String(item.agentPath || '')
      .split(/[\\/]/)
      .filter(Boolean)
      .at(-1);
    entry.text = `Subagent activity · ${pathName || item.agentThreadId || 'agent'} · ${item.kind || 'update'}`;
    entry.output = JSON.stringify(
      safeActivityValue({
        agentPath: item.agentPath,
        agentThreadId: item.agentThreadId,
        kind: item.kind,
        model: item.model,
        reasoningEffort: item.reasoningEffort,
      }),
      null,
      2,
    );
    return entry;
  }
  if (item.type === 'contextCompaction') {
    entry.text = 'Context compacted';
    entry.output = 'Older conversation was summarized so this thread can continue in a fresh context window.';
    return entry;
  }
  const label = String(item.type || 'Activity').replace(/([a-z])([A-Z])/g, '$1 $2');
  entry.text = label;
  entry.output = JSON.stringify(safeActivityValue(item), null, 2);
  return entry;
}

function updateTeamActivity(session, item) {
  const team = session.team;
  if (!team || !Array.isArray(team.members)) return;
  const palette = team.colorPalette || ['#a7e163', '#7ec8ff', '#d7a7ff', '#ffb36b', '#71dbc6', '#ff8fb2'];
  const parseAssignment = (prompt) => {
    const text = String(prompt || '');
    const name = text.match(/^\s*(?:Agent name|Display name|Name)\s*:\s*(.{1,48})\s*$/im)?.[1]?.trim();
    const task = text.match(/^\s*Task\s*:\s*([\s\S]*?)(?=\n\s*(?:Model|Reasoning|Notes?)\s*:|$)/im)?.[1]?.trim();
    const shortTask = task?.replace(/\s+/g, ' ').slice(0, 1500);
    const inferredName = /\b(?:design|visual|ui|ux|layout|style|graphic)\b/i.test(text)
      ? 'Designer'
      : /\b(?:research|source|search|compare|investigate)\b/i.test(text)
        ? 'Researcher'
        : /\b(?:review|audit|inspect|analyse|analyze)\b/i.test(text)
          ? 'Reviewer'
          : /\b(?:test|verify|qa|quality)\b/i.test(text)
            ? 'Tester'
            : /\b(?:document|docs|readme|guide|copy)\b/i.test(text)
              ? 'Writer'
              : /\b(?:build|implement|develop|code|fix)\b/i.test(text)
                ? 'Builder'
                : `Agent ${team.members.length + 1}`;
    return { name: name || inferredName, task: shortTask || 'Working on the team goal' };
  };
  const addAutomaticMember = (id, prompt = '') => {
    let member = team.members.find((entry) => entry.agentThreadId === id);
    if (member) return member;
    const assignment = parseAssignment(prompt);
    let name = assignment.name;
    const base = name;
    let suffix = 2;
    const names = new Set(team.members.map((entry) => entry.name.toLowerCase()));
    while (names.has(name.toLowerCase())) name = `${base} ${suffix++}`;
    member = {
      ...assignment,
      name,
      color: palette[team.members.length % palette.length],
      state: 'working',
      agentThreadId: id || null,
      model: null,
      effort: null,
      actualModel: null,
      actualEffort: null,
    };
    team.members.push(member);
    return member;
  };
  if (item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent') {
    const ids = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
    for (let index = 0; index < ids.length; index++) {
      const id = ids[index];
      let member = team.members.find((entry) => entry.agentThreadId === id);
      if (!member) member = team.members.find((entry) => !entry.agentThreadId && entry.state === 'ready');
      if (!member && team.workerMode === 'lead') member = addAutomaticMember(id, item.prompt);
      if (!member) continue;
      member.agentThreadId = id;
      member.actualModel = item.model || member.actualModel || null;
      member.actualEffort = item.reasoningEffort || member.actualEffort || null;
      const agentState = item.agentsStates?.[id];
      if (agentState?.status) member.state = agentState.status;
      member.report = agentState?.message || member.report || '';
    }
  }
  if (item.type === 'collabAgentToolCall' && item.agentsStates) {
    for (const [id, agentState] of Object.entries(item.agentsStates)) {
      const member = team.members.find((entry) => entry.agentThreadId === id);
      if (!member) continue;
      if (agentState?.status) member.state = agentState.status;
      if (agentState?.message) member.report = agentState.message;
    }
  }
  if (item.type === 'subAgentActivity') {
    const id = item.agentThreadId;
    let member = team.members.find((entry) => entry.agentThreadId === id);
    const pathName = String(item.agentPath || '')
      .split(/[\\/]/)
      .filter(Boolean)
      .at(-1)
      ?.toLowerCase();
    if (!member) {
      member =
        team.members.find(
          (entry) =>
            pathName &&
            String(entry.agentPath || '')
              .split(/[\\/]/)
              .filter(Boolean)
              .at(-1)
              ?.toLowerCase() === pathName,
        ) ||
        team.members.find((entry) => pathName && entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === pathName) ||
        team.members.find((entry) => !entry.agentThreadId && entry.state === 'ready');
      if (!member && team.workerMode === 'lead' && (id || item.agentPath)) member = addAutomaticMember(id, '');
      if (member && id) member.agentThreadId = id;
    }
    if (member) {
      member.agentPath = item.agentPath || member.agentPath || null;
      member.state = item.kind || member.state;
      member.actualModel = item.model || member.actualModel || null;
      member.actualEffort = item.reasoningEffort || member.actualEffort || null;
    }
  }
  team.updatedAt = new Date().toISOString();
}

export { activityEntry, finiteCommandPattern, persistentCommandPattern, safeActivityValue, updateTeamActivity };
