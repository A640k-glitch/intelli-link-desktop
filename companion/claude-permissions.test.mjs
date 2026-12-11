import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeUserLine, createClaudePermissions } from './claude-permissions.mjs';

const request = (over = {}) => ({
  type: 'control_request',
  request_id: 'r1',
  request: {
    subtype: 'can_use_tool',
    tool_name: 'Bash',
    input: { command: 'npm test', description: 'Run tests' },
    permission_suggestions: [
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'npm test' }],
        behavior: 'allow',
        destination: 'localSettings',
      },
    ],
    tool_use_id: 't1',
    ...over,
  },
});

function setup() {
  const approvals = new Map();
  const emitted = [];
  const written = [];
  const permissions = createClaudePermissions({
    approvals,
    emit: (name, data) => emitted.push([name, data]),
    write: (line) => written.push(JSON.parse(line)),
    threadId: 'chat1',
    cwd: 'C:/work',
  });
  return { approvals, emitted, written, permissions };
}

test('claudeUserLine wraps text as one stream-json user message', () => {
  const line = claudeUserLine('hello');
  assert.ok(line.endsWith('\n'));
  assert.deepEqual(JSON.parse(line), { type: 'user', message: { role: 'user', content: 'hello' } });
});

test('ignores events that are not tool permission requests', () => {
  const { permissions, approvals } = setup();
  assert.equal(permissions.handle({ type: 'assistant' }), false);
  assert.equal(permissions.handle({ type: 'control_request', request_id: 'x', request: { subtype: 'other' } }), false);
  assert.equal(approvals.size, 0);
});

test('a tool request becomes one shared approval for the composer card', () => {
  const { permissions, approvals, emitted } = setup();
  assert.equal(permissions.handle(request()), true);
  const entry = approvals.get('claude:r1');
  assert.equal(entry.method, 'claude/can_use_tool');
  assert.equal(entry.params.provider, 'claude');
  assert.equal(entry.params.threadId, 'chat1');
  assert.equal(entry.params.tool, 'Bash');
  assert.equal(entry.params.command, 'npm test');
  assert.equal(entry.params.cwd, 'C:/work');
  assert.equal(emitted[0][0], 'approval');
  assert.equal(emitted[0][1].id, 'claude:r1');
  permissions.dispose();
});

test('non-shell tools show a readable summary, not raw JSON of huge inputs', () => {
  const { permissions, approvals } = setup();
  permissions.handle(
    request({ tool_name: 'Edit', input: { file_path: 'src/a.js', old_string: 'x', new_string: 'y' } }),
  );
  assert.equal(approvals.get('claude:r1').params.command, 'Edit src/a.js');
  permissions.dispose();
});

test('Allow once answers allow with the original input', () => {
  const { permissions, approvals, written, emitted } = setup();
  permissions.handle(request());
  approvals.get('claude:r1').answer({ decision: 'accept' });
  assert.deepEqual(written[0], {
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: 'r1',
      response: { behavior: 'allow', updatedInput: { command: 'npm test', description: 'Run tests' } },
    },
  });
  assert.equal(approvals.size, 0);
  assert.deepEqual(emitted.at(-1), ['approval-closed', { id: 'claude:r1', decision: 'accept' }]);
});

test('Allow for session returns the suggested rule scoped to the session', () => {
  const { permissions, approvals, written } = setup();
  permissions.handle(request());
  approvals.get('claude:r1').answer({ decision: 'session' });
  const { response } = written[0].response;
  assert.equal(response.behavior, 'allow');
  assert.deepEqual(response.updatedPermissions, [
    {
      type: 'addRules',
      rules: [{ toolName: 'Bash', ruleContent: 'npm test' }],
      behavior: 'allow',
      destination: 'session',
    },
  ]);
});

test('Deny answers deny with a message; cancel also interrupts', () => {
  const a = setup();
  a.permissions.handle(request());
  a.approvals.get('claude:r1').answer({ decision: 'deny' });
  assert.equal(a.written[0].response.response.behavior, 'deny');
  assert.match(a.written[0].response.response.message, /denied/i);
  assert.notEqual(a.written[0].response.response.interrupt, true);

  const b = setup();
  b.permissions.handle(request());
  b.approvals.get('claude:r1').answer({ decision: 'cancel' });
  assert.equal(b.written[0].response.response.interrupt, true);
});

test('an unknown decision is denied, never allowed', () => {
  const { permissions, approvals, written } = setup();
  permissions.handle(request());
  approvals.get('claude:r1').answer({ decision: 'yes please' });
  assert.equal(written[0].response.response.behavior, 'deny');
});

test('dispose denies everything still pending so Claude never hangs', () => {
  const { permissions, approvals, written, emitted } = setup();
  permissions.handle(request());
  permissions.handle({ ...request(), request_id: 'r2' });
  permissions.dispose();
  assert.equal(approvals.size, 0);
  assert.equal(written.length, 2);
  assert.ok(written.every((line) => line.response.response.behavior === 'deny'));
  assert.equal(emitted.filter(([name]) => name === 'approval-closed').length, 2);
});

test('an unanswered request times out as a denial', async () => {
  const approvals = new Map();
  const written = [];
  const emitted = [];
  const permissions = createClaudePermissions({
    approvals,
    emit: (name, data) => emitted.push([name, data]),
    write: (line) => written.push(JSON.parse(line)),
    threadId: 'c',
    timeoutMs: 10,
  });
  permissions.handle(request());
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(written[0].response.response.behavior, 'deny');
  assert.deepEqual(emitted.at(-1), ['approval-closed', { id: 'claude:r1', reason: 'timeout' }]);
});

test('a write failure after the process exits does not throw', () => {
  const approvals = new Map();
  const permissions = createClaudePermissions({
    approvals,
    emit: () => {},
    write: () => {
      throw new Error('EPIPE');
    },
    threadId: 'c',
  });
  permissions.handle(request());
  assert.doesNotThrow(() => approvals.get('claude:r1').answer({ decision: 'accept' }));
});
