import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activitySummary, classifyAction, extractSteps, groupTranscriptItems } from './turn-activity.js';

test('classifies Claude, Codex, and OpenCode tool outputs into minimal structured actions', () => {
  const read = classifyAction({
    role: 'tool',
    outputType: 'tool',
    text: 'Read src/workspace-pane.js',
    status: 'completed',
  });
  assert.equal(read.kind, 'read');
  assert.equal(read.verb, 'Analyzed');
  assert.equal(read.target, 'workspace-pane.js');
  assert.equal(read.ext, 'js');

  const edit = classifyAction({
    role: 'tool',
    outputType: 'tool',
    text: 'Edit src/workspace-sim.css (+17/-4)',
    status: 'completed',
  });
  assert.equal(edit.kind, 'edit');
  assert.equal(edit.verb, 'Edited');
  assert.equal(edit.target, 'workspace-sim.css');
  assert.equal(edit.ext, 'css');
  assert.equal(edit.added, 17);
  assert.equal(edit.removed, 4);

  const cmd = classifyAction({
    role: 'tool',
    outputType: 'tool',
    command: 'npm run lint',
    text: 'npm run lint',
    status: 'completed',
    exitCode: 0,
  });
  assert.equal(cmd.kind, 'command');
  assert.equal(cmd.verb, 'Ran');
  assert.equal(cmd.target, 'npm run lint');
  assert.equal(cmd.exitCode, 0);

  const failedCmd = classifyAction({
    role: 'tool',
    outputType: 'tool',
    command: 'node test.mjs',
    text: 'node test.mjs',
    status: 'failed',
    exitCode: 1,
  });
  assert.equal(failedCmd.failed, true);
  assert.equal(failedCmd.exitCode, 1);

  const search = classifyAction({
    role: 'tool',
    outputType: 'tool',
    text: 'Grep "scrollToLine" in src/',
    status: 'completed',
  });
  assert.equal(search.kind, 'search');
  assert.equal(search.verb, 'Searched');

  const inst = classifyAction({
    role: 'instruction',
    outputType: 'instruction',
    text: 'AGENTS.md instructions for repo',
  });
  assert.equal(inst.kind, 'instruction');
  assert.equal(inst.verb, 'Loaded');
  assert.equal(inst.target, 'Project instructions');
});

test('extracts checklist steps from Claude TodoWrite, Codex update_plan, and OpenCode todowrite', () => {
  const claudeTodo = extractSteps({
    role: 'tool',
    text: 'TodoWrite',
    output: JSON.stringify({
      todos: [
        { content: 'Audit layout shift', status: 'completed' },
        { content: 'Fix edge dots', status: 'in_progress' },
        { content: 'Run lint', status: 'pending' },
      ],
    }),
  });
  assert.deepEqual(claudeTodo, [
    { title: 'Audit layout shift', status: 'done' },
    { title: 'Fix edge dots', status: 'in_progress' },
    { title: 'Run lint', status: 'pending' },
  ]);

  const codexPlan = extractSteps({
    role: 'tool',
    text: 'update_plan',
    output: JSON.stringify({
      plan: [
        { step: 'Read workspace-files.mjs', status: 'completed' },
        { step: 'Add commit diff route', status: 'in_progress' },
      ],
    }),
  });
  assert.deepEqual(codexPlan, [
    { title: 'Read workspace-files.mjs', status: 'done' },
    { title: 'Add commit diff route', status: 'in_progress' },
  ]);
});

test('groups consecutive tool/instruction messages into one Turn Activity block while keeping user/agent messages intact', () => {
  const messages = [
    { id: 'u1', role: 'user', text: 'Fix the bug', at: '2026-12-11T10:00:00Z' },
    {
      id: 't1',
      role: 'tool',
      outputType: 'tool',
      text: 'Read src/app.js',
      status: 'completed',
      at: '2026-12-11T10:00:01Z',
    },
    {
      id: 't2',
      role: 'tool',
      outputType: 'tool',
      text: 'Edit src/app.js (+5/-2)',
      status: 'completed',
      at: '2026-12-11T10:00:03Z',
    },
    {
      id: 't3',
      role: 'tool',
      outputType: 'tool',
      command: 'npm test',
      text: 'npm test',
      status: 'running',
      at: '2026-12-11T10:00:05Z',
    },
    { id: 'a1', role: 'assistant', text: 'All fixed!', at: '2026-12-11T10:00:10Z' },
  ];
  const grouped = groupTranscriptItems(messages, { threadId: 'thr-1', working: true });
  assert.equal(grouped.length, 3);
  assert.equal(grouped[0].type, 'message');
  assert.equal(grouped[0].message.id, 'u1');
  assert.equal(grouped[1].type, 'activity');
  assert.equal(grouped[1].entries.length, 3);
  assert.equal(grouped[1].active, true);
  assert.match(activitySummary(grouped[1]), /Ran npm test|Analyzed|Edited/);
  assert.equal(grouped[2].type, 'message');
  assert.equal(grouped[2].message.id, 'a1');
});
