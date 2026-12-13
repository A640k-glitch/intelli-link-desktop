import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterAndPartitionSessions,
  formatModelBadge,
  groupSessionsByProject,
  hasRealSessionTitle,
  isInternalRunSession,
  sessionDisplayTitle,
  sessionFolderName,
} from './sessions-view.js';

test('isInternalRunSession separates subagents, swarm tasks and QA/probe runs from interactive sessions', () => {
  assert.equal(isInternalRunSession({ id: '1', title: 'Fix login bug', cwd: 'C:\\repo\\intelli-link-desktop' }), false);
  assert.equal(
    isInternalRunSession({ id: '2', title: 'Refactor accounts', provider: 'antigravity', cwd: 'C:\\repo\\app' }),
    false,
  );
  assert.equal(isInternalRunSession({ id: '3', title: 'Child', parentThreadId: 'parent-1' }), true);
  assert.equal(isInternalRunSession({ id: '4', title: 'Agent name: Verifier Task: check layout' }), true);
  assert.equal(isInternalRunSession({ id: '5', title: 'QA-STOP-1234 verify stop button' }), true);
  assert.equal(isInternalRunSession({ id: '6', title: 'You are a subagent spawned by coordinator' }), true);
  assert.equal(isInternalRunSession({ id: '7', title: 'Run task', workType: 'agent' }), true);
  assert.equal(isInternalRunSession({ id: '8', title: 'Helper', agentNickname: 'verifier' }), true);
  assert.equal(isInternalRunSession({ id: '9', title: 'Check file', cwd: 'C:\\tmp\\qa-project' }), true);
  assert.equal(isInternalRunSession({ id: '10', title: 'Untitled', cwd: 'C:\\tmp\\probe' }), true);
  assert.equal(isInternalRunSession({ id: '11', title: 'Run in disposable QA project' }), true);
  assert.equal(isInternalRunSession({ id: '12', title: 'Read route.txt and reply' }), true);
  assert.equal(isInternalRunSession({ id: '13', title: 'Reply with only OK' }), true);
  assert.equal(isInternalRunSession({ id: '14', title: 'approval-test-ok check' }), true);
});

test('formatModelBadge humanizes raw model slugs and respects catalog displayName', () => {
  assert.equal(formatModelBadge('antigravity/gemini-4-neon-low'), 'Gemini 4 Neon (Low)');
  assert.equal(formatModelBadge('antigravity/gemini-4-neon-high'), 'Gemini 4 Neon (High)');
  assert.equal(formatModelBadge('claude-opus-5-5'), 'Claude Opus 5.5');
  assert.equal(formatModelBadge('claude-sonnet-4-6'), 'Claude Sonnet 4.6');
  assert.equal(formatModelBadge('gpt-6.3-astra'), 'GPT-6.3-Astra');
  assert.equal(formatModelBadge('opencode/openai/gpt-5.3'), 'GPT-5.3');
  assert.equal(formatModelBadge('opencode/muse-ember-1.1-free'), 'Muse Ember 1.1 Free');
  assert.equal(formatModelBadge('opencode-agent/build'), 'Agent: Build');
  assert.equal(
    formatModelBadge('antigravity/gemini-4-neon-low', { displayName: 'Gemini 4 Neon (Low)' }),
    'Gemini 4 Neon (Low)',
  );
  assert.equal(formatModelBadge('opencode'), '');
  assert.equal(formatModelBadge(''), '');
});

test('sessionDisplayTitle uses clean Untitled session for generic titles instead of duplicating folder and model', () => {
  const generic = {
    title: 'Intelli-Link Session',
    cwd: 'C:\\repo\\intelli-link-desktop',
    model: 'opencode/gpt-5.3',
    provider: 'opencode',
  };
  assert.equal(sessionDisplayTitle(generic), 'Untitled session');
  assert.equal(hasRealSessionTitle(generic), false);

  const withPreview = {
    title: 'Intelli-Link Session',
    cwd: 'C:\\repo\\intelli-link-desktop',
    provider: 'opencode',
    raw: { preview: 'Audit the CSS layout for narrow panes' },
  };
  assert.equal(sessionDisplayTitle(withPreview), 'Audit the CSS layout for narrow panes');
  assert.equal(hasRealSessionTitle(withPreview), true);

  const genericAgy = {
    title: 'antigravity',
    cwd: 'C:\\repo\\app-agent-1a2b3c4d',
    model: 'antigravity/gemini-4-neon-high',
    provider: 'antigravity',
  };
  assert.equal(sessionDisplayTitle(genericAgy), 'Untitled session');
  assert.equal(hasRealSessionTitle(genericAgy), false);

  const titled = {
    title: 'Fix settings header overlap',
    cwd: 'C:\\repo\\intelli-link-desktop',
    provider: 'claude',
  };
  assert.equal(sessionDisplayTitle(titled), 'Fix settings header overlap');
  assert.equal(hasRealSessionTitle(titled), true);
  assert.equal(sessionFolderName('C:\\repo\\demo-agent-1234abcd\\'), 'demo');
});

test('filterAndPartitionSessions hides internal agent runs by default and includes Antigravity provider filter', () => {
  const threads = [
    {
      id: 'a1',
      title: 'Build Antigravity card',
      provider: 'antigravity',
      cwd: 'C:\\repo\\desk',
      model: 'antigravity/gemini-4-neon-low',
    },
    { id: 'c1', title: 'Fix Codex rate limits', provider: 'codex', cwd: 'C:\\repo\\desk', model: 'gpt-5.4' },
    { id: 'q1', title: 'QA-STOP-99 verify stop', provider: 'codex', cwd: 'C:\\repo\\desk' },
    { id: 's1', title: 'Agent name: Verifier Task: check UI', provider: 'claude', cwd: 'C:\\repo\\desk' },
    { id: 'p1', title: 'Reply with only OK', provider: 'antigravity', cwd: 'C:\\repo\\qa-project' },
  ];
  const hidden = filterAndPartitionSessions(threads, { provider: 'all', showInternalRuns: false });
  assert.deepEqual(
    hidden.shown.map((t) => t.id),
    ['a1', 'c1'],
  );
  assert.equal(hidden.internalCount, 3);

  const revealed = filterAndPartitionSessions(threads, { provider: 'all', showInternalRuns: true });
  assert.deepEqual(
    revealed.shown.map((t) => t.id),
    ['a1', 'c1', 'q1', 's1', 'p1'],
  );

  const agyOnly = filterAndPartitionSessions(threads, { provider: 'antigravity', showInternalRuns: false });
  assert.deepEqual(
    agyOnly.shown.map((t) => t.id),
    ['a1'],
  );
});

test('groupSessionsByProject groups by folder ordered by most recent activity', () => {
  const threads = [
    { id: '1', cwd: 'C:\\code\\alpha', updated: '2026-12-12T10:00:00Z' },
    { id: '2', cwd: 'C:\\code\\beta', updated: '2026-12-12T12:00:00Z' },
    { id: '3', cwd: 'C:\\code\\alpha', updated: '2026-12-12T11:00:00Z' },
    { id: '4', cwd: '', updated: '2026-12-12T09:00:00Z' },
  ];
  const groups = groupSessionsByProject(threads, { when: (t) => new Date(t.updated) });
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.map((t) => t.id)]),
    [
      ['beta', ['2']],
      ['alpha', ['3', '1']],
      ['Other', ['4']],
    ],
  );
});
