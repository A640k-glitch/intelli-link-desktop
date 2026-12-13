import assert from 'node:assert/strict';
import test from 'node:test';

import { mergeThreadHistory } from './thread-history.mjs';

const cached = (overrides = {}) => ({
  id: 'claude:session-1',
  provider: 'claude',
  threadId: 'session-1',
  sessionId: 'session-1',
  name: 'Cached Claude chat',
  source: 'imported',
  state: 'idle',
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T11:00:00.000Z',
  chat: {
    provider: 'claude',
    cwd: 'C:\\work\\project',
    model: 'claude-sonnet',
    messages: [],
  },
  ...overrides,
});

test('live provider threads keep their fresh fields and are not duplicated by the cache', () => {
  const live = [
    {
      id: 'session-1',
      provider: 'claude',
      name: 'Fresh title',
      cwd: 'C:\\work\\project',
      updatedAt: '2026-11-21T09:00:00.000Z',
    },
  ];

  const merged = mergeThreadHistory(live, [cached()]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'Fresh title');
  assert.equal(merged[0].cached, undefined);
});

test('a cached chat missing from a partial provider list is still shown', () => {
  const merged = mergeThreadHistory([], [cached()]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'session-1');
  assert.equal(merged[0].provider, 'claude');
  assert.equal(merged[0].name, 'Cached Claude chat');
  assert.equal(merged[0].cached, true);
  assert.equal(merged[0].cwd, 'C:\\work\\project');
  assert.equal(merged[0].localObservedState, 'idle');
});

test('unbound draft rows are not shown in history', () => {
  const merged = mergeThreadHistory([], [cached({ id: 'draft:123', threadId: null }), cached()]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'session-1');
});

test('a cached working chat keeps its active state', () => {
  const merged = mergeThreadHistory([], [cached({ state: 'working' })]);
  assert.equal(merged[0].localObservedState, 'active');
});

test('OpenCode sessions dedupe by session id and keep team metadata', () => {
  const live = [{ id: 'ses_abc', sessionId: 'ses_abc', provider: 'opencode', name: 'Live OpenCode' }];
  const merged = mergeThreadHistory(live, [
    cached({
      id: 'opencode:ses_abc',
      provider: 'opencode',
      threadId: 'ses_abc',
      sessionId: 'ses_abc',
      name: 'Cached OpenCode',
      chat: {
        provider: 'opencode',
        cwd: 'C:\\work',
        model: 'opencode/big',
        workType: 'team',
        teamMembers: [{ name: 'Reviewer' }],
      },
    }),
  ]);

  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'Live OpenCode');
});

test('cached team metadata is preserved when the provider listing omits the chat', () => {
  const merged = mergeThreadHistory(
    [],
    [
      cached({
        provider: 'codex',
        id: 'codex:thread-1',
        threadId: 'thread-1',
        sessionId: null,
        chat: {
          provider: 'codex',
          cwd: 'C:\\work',
          model: 'gpt-5',
          workType: 'team',
          teamMembers: [{ name: 'Reviewer' }],
        },
      }),
    ],
  );

  assert.equal(merged[0].workType, 'team');
  assert.deepEqual(merged[0].teamMembers, [{ name: 'Reviewer' }]);
});

test('read actual per-turn Codex settings without treating config defaults as observed', async () => {
  const { codexTurnSettings } = await import('./thread-history.mjs');
  const observed = codexTurnSettings({
    model: 'future',
    effort: 'high',
    turn_id: 't',
    approval_policy: 'never',
    sandbox_policy: { type: 'danger-full-access' },
  });
  assert.equal(observed.observedPermission, 'full');
  assert.equal(observed.reasoningEffort, 'high');
  assert.equal(observed.model, 'future');
  assert.equal(observed.observedTurnId, 't');
  assert.equal(
    codexTurnSettings({ approval_policy: 'never', sandbox_policy: { type: 'read-only' } }).observedPermission,
    'read-only',
  );
  assert.equal(
    codexTurnSettings({
      approval_policy: 'on-request',
      approvals_reviewer: 'auto_review',
      sandbox_policy: { type: 'workspace-write' },
    }).observedPermission,
    'auto',
  );
  assert.equal(codexTurnSettings({}).observedPermission, null);
});

test('compaction clears stale context without replaying the replacement history or ending the turn', async () => {
  const { observeCodexEvent } = await import('./thread-history.mjs');
  const state = {};
  const event = (type, fields = {}) => observeCodexEvent(state, { type: 'event_msg', payload: { type, ...fields } });
  event('task_started', { turn_id: 't' });
  event('token_count', { info: { last_token_usage: { total_tokens: 240000 } } });
  const entry = {
    type: 'compacted',
    timestamp: '2026-12-12T07:53:41Z',
    payload: { window_number: 3, replacement_history: ['secret'] },
  };
  const marker = observeCodexEvent(state, entry);
  assert.equal(state.usage, null);
  assert.equal(marker.role, 'compaction');
  assert.equal(state.observedState, 'active');
  assert.equal(state.activeTurn, 't');
  assert.doesNotMatch(JSON.stringify([state, marker]), /secret/);
  event('token_count', { info: { last_token_usage: { total_tokens: 56000 } } });
  assert.equal(state.usage.last_token_usage.total_tokens, 56000);
  event('task_complete', { turn_id: 't' });
  assert.equal(state.observedState, 'idle');
  assert.equal(state.activeTurn, null);
});
