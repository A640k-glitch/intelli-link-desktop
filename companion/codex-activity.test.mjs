import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activityEntry,
  finiteCommandPattern,
  persistentCommandPattern,
  safeActivityValue,
  updateTeamActivity,
} from './codex-activity.mjs';

test('command patterns tell long-running servers from finite jobs', () => {
  for (const command of ['npm run dev', 'pnpm start', 'vite dev', 'python -m http.server 8000', 'cargo tauri dev']) {
    assert.equal(persistentCommandPattern.test(command), true, command);
  }
  for (const command of ['npm test', 'cargo clippy', 'tsc typecheck', 'npm run build']) {
    assert.equal(finiteCommandPattern.test(command), true, command);
  }
  assert.equal(persistentCommandPattern.test('npm test'), false);
});

test('activity values hide secret-looking keys and cap depth, arrays and strings', () => {
  const safe = safeActivityValue({
    apiKey: 'sk-1',
    Authorization: 'Bearer x',
    nested: { password: 'p', ok: 'fine' },
    list: Array.from({ length: 20 }, (_, index) => index),
    long: 'x'.repeat(3000),
  });
  assert.equal(safe.apiKey, '[redacted]');
  assert.equal(safe.Authorization, '[redacted]');
  assert.equal(safe.nested.password, '[redacted]');
  assert.equal(safe.nested.ok, 'fine');
  assert.equal(safe.list.length, 12);
  assert.equal(safe.long.length, 2401);
  assert.equal(safe.long.endsWith('…'), true);
  assert.equal(safeActivityValue({ a: { b: { c: { d: { e: { f: { g: 1 } } } } } } }).a.b.c.d.e.f, '[truncated]');
});

test('a command item becomes a terminal entry and a running server is marked persistent', () => {
  const item = {
    id: 'c1',
    type: 'commandExecution',
    command: 'npm run dev',
    aggregatedOutput: 'ready',
    processId: 7,
    exitCode: null,
  };
  const running = activityEntry(item, 'item/started');
  assert.equal(running.id, 'activity:c1');
  assert.equal(running.role, 'tool');
  assert.equal(running.text, 'Terminal command');
  assert.equal(running.status, 'Running');
  assert.equal(running.output, 'ready');
  assert.equal(running.exitCode, null);
  assert.equal(running.persistent, true);
  const finished = activityEntry({ ...item, command: 'npm test', status: 'completed', exitCode: 0 }, 'item/completed');
  assert.equal(finished.status, 'completed');
  assert.equal(finished.exitCode, 0);
  assert.equal(finished.persistent, undefined);
});

test('other item types get a readable label and redacted JSON output', () => {
  const search = activityEntry({ id: 's', type: 'webSearch', query: 'node test runner' }, 'item/started');
  assert.equal(search.text, 'Web search · node test runner');
  const mcp = activityEntry(
    { id: 'm', type: 'mcpToolCall', server: 'fs', tool: 'read', arguments: { token: 't' } },
    'item/started',
  );
  assert.equal(mcp.text, 'MCP · fs / read');
  assert.equal(JSON.parse(mcp.output).arguments.token, '[redacted]');
  const compaction = activityEntry({ id: 'k', type: 'contextCompaction' }, 'item/completed');
  assert.equal(compaction.text, 'Context compacted');
  assert.equal(activityEntry({ id: 'x', type: 'fileChange' }, 'item/started').text, 'file Change');
});

test('team activity adds an automatic member for a spawned agent in lead mode and tracks its state', () => {
  const session = { team: { members: [], workerMode: 'lead' } };
  updateTeamActivity(session, {
    type: 'collabAgentToolCall',
    tool: 'spawnAgent',
    prompt: 'Name: Ada\nTask: review the diff',
    model: 'gpt-x',
    reasoningEffort: 'high',
    receiverThreadIds: ['t1'],
    agentsStates: { t1: { status: 'running', message: 'started' } },
  });
  assert.equal(session.team.members.length, 1);
  const [member] = session.team.members;
  assert.equal(member.name, 'Ada');
  assert.equal(member.task, 'review the diff');
  assert.equal(member.agentThreadId, 't1');
  assert.equal(member.state, 'running');
  assert.equal(member.actualModel, 'gpt-x');
  assert.equal(member.report, 'started');
  assert.ok(session.team.updatedAt);

  updateTeamActivity(session, {
    type: 'collabAgentToolCall',
    agentsStates: { t1: { status: 'done', message: 'finished' } },
  });
  assert.equal(member.state, 'done');
  assert.equal(member.report, 'finished');
});

test('team activity ignores sessions without a team and never adds members outside lead mode', () => {
  assert.doesNotThrow(() => updateTeamActivity({}, { type: 'subAgentActivity' }));
  const session = { team: { members: [], workerMode: 'fixed' } };
  updateTeamActivity(session, {
    type: 'subAgentActivity',
    agentThreadId: 'z',
    agentPath: 'root/helper',
    kind: 'working',
  });
  assert.equal(session.team.members.length, 0);
});

test('sub-agent activity labels the entry with the agent name and kind', () => {
  const entry = activityEntry(
    { id: 'a', type: 'subAgentActivity', agentPath: 'root\\helper', kind: 'working' },
    'item/started',
  );
  assert.equal(entry.text, 'Subagent activity · helper · working');
  const coordination = activityEntry({ id: 'b', type: 'collabAgentToolCall', tool: 'spawnAgent' }, 'item/started');
  assert.equal(coordination.text, 'Subagent coordination · spawnAgent');
});

test('sub-agent activity reuses a ready member, matches by path name, and adds one in lead mode', () => {
  const ready = { name: 'Ready one', state: 'ready', agentThreadId: null };
  const named = { name: 'Helper', state: 'idle', agentThreadId: 'old', agentPath: 'root/helper' };
  const session = { team: { members: [named, ready], workerMode: 'lead' } };
  updateTeamActivity(session, {
    type: 'subAgentActivity',
    agentThreadId: 'new',
    agentPath: 'x/helper',
    kind: 'working',
    model: 'm1',
  });
  assert.equal(named.state, 'working');
  assert.equal(named.actualModel, 'm1');
  assert.equal(named.agentThreadId, 'new');
  updateTeamActivity(session, {
    type: 'subAgentActivity',
    agentThreadId: 'fresh',
    agentPath: 'x/other',
    kind: 'spawned',
  });
  assert.equal(ready.agentThreadId, 'fresh');
  assert.equal(ready.state, 'spawned');
  updateTeamActivity(session, {
    type: 'subAgentActivity',
    agentThreadId: 'third',
    agentPath: 'x/third',
    kind: 'spawned',
  });
  assert.equal(session.team.members.length, 3);
  assert.equal(session.team.members[2].agentThreadId, 'third');
});
