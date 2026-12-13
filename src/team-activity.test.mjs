import assert from 'node:assert/strict';
import test from 'node:test';

import { activityMarkup, groupTeamMembers, memberStatus, runningSummary, teamMembersMarkup } from './team-activity.js';

const esc = (text) =>
  String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

test('member states map to Running, Needs attention, Waiting or Finished', () => {
  assert.equal(memberStatus({ state: 'working' }).group, 'running');
  assert.equal(memberStatus({ state: 'inProgress' }).group, 'running');
  assert.equal(memberStatus({ state: 'failed' }).group, 'attention');
  assert.equal(memberStatus({ state: 'completed' }).group, 'finished');
  assert.equal(memberStatus({ state: 'reported' }).group, 'finished');
  assert.equal(memberStatus({ state: 'notStarted' }).group, 'waiting');
  assert.equal(memberStatus({}).group, 'waiting');
});

test('members are grouped in a fixed order and empty groups are dropped', () => {
  const groups = groupTeamMembers([
    { name: 'a', state: 'completed' },
    { name: 'b', state: 'working' },
    { name: 'c', state: 'working' },
  ]);
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.map((i) => i.member.name)]),
    [
      ['Running', ['b', 'c']],
      ['Finished', ['a']],
    ],
  );
});

test('each member is a collapsed accordion with its assignment, model and report inside', () => {
  const html = teamMembersMarkup(
    [
      {
        name: 'Reviewer <1>',
        task: 'Check the diff',
        state: 'working',
        model: 'gpt-5',
        effort: 'high',
        report: 'Found <b>2</b> issues',
        agentThreadId: 't-9',
      },
    ],
    { esc },
  );
  assert.match(html, /<details class="team-agent"/);
  assert.doesNotMatch(html, /<details[^>]* open/);
  assert.match(html, /Reviewer &lt;1&gt;/);
  assert.match(html, /Found &lt;b&gt;2&lt;\/b&gt; issues/);
  assert.match(html, /data-agent-thread="t-9"/);
  assert.match(html, /data-activity-for="t-9"/);
  assert.match(html, /Running/);
});

test('members that were open stay open when the list is redrawn', () => {
  const members = [{ name: 'a', task: 't', state: 'working', agentThreadId: 'x' }];
  const html = teamMembersMarkup(members, { esc, open: new Set(['a|0']) });
  assert.match(html, /<details class="team-agent" data-member-key="a\|0" open/);
});

test('activity lists commands as collapsed rows and escapes everything', () => {
  const html = activityMarkup(
    [
      { role: 'assistant', text: 'ok' },
      { role: 'tool', command: 'npm test <x>', status: 'completed', exitCode: 0, output: 'pass' },
      { role: 'tool', text: 'Edited file', status: 'completed' },
    ],
    { esc },
  );
  assert.equal((html.match(/<details class="team-act"/g) || []).length, 2);
  assert.match(html, /npm test &lt;x&gt;/);
  assert.doesNotMatch(html, /<details class="team-act"[^>]* open/);
  assert.match(activityMarkup([], { esc }), /No tool or terminal activity/);
  assert.match(activityMarkup(null, { esc, loading: true }), /Loading/);
  assert.match(activityMarkup(null, { esc, error: 'boom' }), /boom/);
});

test('the collapsed roster toggle says how many subagents are running', () => {
  assert.equal(runningSummary([{ state: 'working' }, { state: 'working' }, { state: 'completed' }]), ' · 2 running');
  assert.equal(runningSummary([{ state: 'completed' }]), '');
  assert.equal(runningSummary(undefined), '');
});

test('a member with no model or effort recorded shows one neutral line, not the same phrase twice', () => {
  const html = teamMembersMarkup([{ name: 'A', state: 'working', task: 't' }], { esc: String });
  assert.ok(!/Lead chooses · Lead chooses/.test(html));
  assert.match(html, /Model and effort chosen by the lead/);
  const set = teamMembersMarkup([{ name: 'A', state: 'working', task: 't', model: 'gpt-5', effort: 'high' }], {
    esc: String,
  });
  assert.match(set, /gpt-5 · high/);
});

test('team activity distinguishes unresolved outcomes, planned paths and actual provider settings', () => {
  assert.equal(memberStatus({ state: 'working', pendingApproval: true }).group, 'attention');
  assert.equal(memberStatus({ state: 'interrupted' }).label, 'Stopped');
  assert.equal(memberStatus({ state: 'unknown' }).label, 'Status unknown');
  const html = teamMembersMarkup(
    [
      {
        name: 'Worker',
        requestedModel: 'pinned',
        requestedEffort: 'high',
        actualModel: 'actual',
        actualEffort: 'low',
        runId: 'run-7',
        cwd: 'C:/team/<repo>',
        branch: 'intelli-link/run-7',
        access: 'write',
        state: 'failed',
        error: 'check <failed>',
        verification: 'unverified',
      },
    ],
    { esc },
  );
  assert.match(html, /Requested · pinned · high/);
  assert.match(html, /Actual · actual · low/);
  assert.match(html, /C:\/team\/&lt;repo&gt;/);
  assert.match(html, /check &lt;failed&gt;/);
  assert.match(html, /No checks recorded/);
  assert.match(html, /data-team-review="run-7"/);
});
