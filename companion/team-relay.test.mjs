import assert from 'node:assert/strict';
import test from 'node:test';
import { createTeamRelay, parseAssignments } from './team-relay.mjs';

const workerModels = [
  { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', efforts: ['low', 'medium', 'high'] },
  { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high', 'max'] },
];

function setup({ workerMode = 'lead', workers = [], maxRounds = 3, failLaunch = null } = {}) {
  const leadMessages = [];
  const launches = [];
  const team = { goal: 'Add a health route', cwd: 'C:\\repo', provider: 'codex', model: 'gpt-6.2', workerProvider: 'claude', workerMode, members: workers.map(worker => ({ ...worker, state: 'ready' })) };
  const relay = createTeamRelay({
    team,
    workerModels,
    maxRounds,
    sendLead: async text => { leadMessages.push(text); },
    launchWorker: async ({ member, prompt, model, effort }) => {
      if (failLaunch === member.name) throw Error('Claude is not signed in.');
      const runId = `run-${launches.length + 1}`;
      launches.push({ name: member.name, prompt, model, effort, runId });
      return { runId, threadId: `thread-${runId}` };
    },
  });
  return { team, relay, leadMessages, launches };
}

const plan = assignments => `Here is the plan.\n\n\`\`\`team-assignments\n${JSON.stringify(assignments)}\n\`\`\``;

test('the lead plans the team and each assignment starts on the subagent provider', async () => {
  const { team, relay, leadMessages, launches } = setup();
  await relay.start();
  assert.equal(leadMessages.length, 1);
  assert.match(leadMessages[0], /Claude/);
  assert.match(leadMessages[0], /team-assignments/);

  await relay.leadReplied({ state: 'completed', text: plan([
    { name: 'Router', task: 'Add GET /health' },
    { name: 'Tester', task: 'Write a test for /health', model: 'claude-opus-5-5', effort: 'high' },
  ]) });

  assert.deepEqual(launches.map(launch => [launch.name, launch.model, launch.effort]), [
    ['Router', 'claude-sonnet-5-5', null],
    ['Tester', 'claude-opus-5-5', 'high'],
  ]);
  assert.match(launches[0].prompt, /Agent name: Router\nTask: Add GET \/health/);
  assert.match(launches[0].prompt, /Add a health route/);
  assert.deepEqual(team.members.map(member => [member.name, member.state, member.agentThreadId]), [
    ['Router', 'working', 'thread-run-1'],
    ['Tester', 'working', 'thread-run-2'],
  ]);
});

test('when every subagent finishes, the lead gets one review with each report', async () => {
  const { team, relay, leadMessages } = setup();
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'Add route' }, { name: 'Tester', task: 'Test route' }]) });

  await relay.workerSettled('run-1', { state: 'completed', report: 'Added src/health.js' });
  assert.equal(leadMessages.length, 1, 'waits for the whole round');
  await relay.workerSettled('run-2', { state: 'failed', report: '', error: 'Tests could not run' });

  assert.equal(leadMessages.length, 2);
  assert.match(leadMessages[1], /Router[\s\S]*completed[\s\S]*Added src\/health\.js/);
  assert.match(leadMessages[1], /Tester[\s\S]*failed[\s\S]*Tests could not run/);
  assert.equal(team.members[0].report, 'Added src/health.js');
  assert.equal(team.relay.round, 1);
});

test('a lead reply with no new assignments after a review completes the team', async () => {
  const { team, relay, launches } = setup();
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'Add route' }]) });
  await relay.workerSettled('run-1', { state: 'completed', report: 'Done' });
  await relay.leadReplied({ state: 'completed', text: 'Final report: the route works.' });

  assert.equal(team.state, 'completed');
  assert.equal(launches.length, 1);
});

test('the lead can send a follow-up round to an existing subagent', async () => {
  const { team, relay, launches } = setup();
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'Add route' }]) });
  await relay.workerSettled('run-1', { state: 'completed', report: 'Done, but no error handling' });
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'Handle errors in the route' }]) });

  assert.equal(launches.length, 2);
  assert.equal(team.members.length, 1);
  assert.equal(team.members[0].task, 'Handle errors in the route');
  assert.equal(team.members[0].state, 'working');
});

test('in manual mode the user assignments are used when the lead does not change them', async () => {
  const { relay, launches } = setup({ workerMode: 'manual', workers: [{ name: 'Docs', task: 'Document /health', model: 'claude-opus-5-5' }] });
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: 'Looks good, start them.' });

  assert.deepEqual(launches.map(launch => [launch.name, launch.model]), [['Docs', 'claude-opus-5-5']]);
});

test('models from another provider fall back to the default subagent model', async () => {
  const { relay, launches } = setup();
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'Add route', model: 'gpt-6.2', effort: 'ultra' }]) });

  assert.deepEqual([launches[0].model, launches[0].effort], ['claude-sonnet-5-5', null]);
});

test('a plan without assignments is asked for once, then the team fails', async () => {
  const { team, relay, leadMessages, launches } = setup();
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: 'I will get started.' });
  assert.equal(leadMessages.length, 2);
  assert.match(leadMessages[1], /team-assignments/);
  await relay.leadReplied({ state: 'completed', text: '```team-assignments\nnot json\n```' });

  assert.equal(launches.length, 0);
  assert.equal(team.state, 'failed');
  assert.match(team.error, /assignments/i);
});

test('a subagent that cannot start is reported as failed and the round still finishes', async () => {
  const { team, relay, leadMessages } = setup({ failLaunch: 'Router' });
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'Add route' }, { name: 'Tester', task: 'Test route' }]) });
  assert.equal(team.members[0].state, 'failed');
  assert.match(team.members[0].error, /not signed in/);
  await relay.workerSettled('run-1', { state: 'completed', report: 'Tested' });

  assert.equal(leadMessages.length, 2);
  assert.match(leadMessages[1], /Router[\s\S]*not signed in/);
});

test('rounds stop at the limit and the team completes', async () => {
  const { team, relay, launches } = setup({ maxRounds: 1 });
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'Add route' }]) });
  await relay.workerSettled('run-1', { state: 'completed', report: 'Done' });
  await relay.leadReplied({ state: 'completed', text: plan([{ name: 'Router', task: 'More work' }]) });

  assert.equal(launches.length, 1);
  assert.equal(team.state, 'completed');
  assert.match(team.note, /limit/i);
});

test('a failed lead turn fails the team', async () => {
  const { team, relay } = setup();
  await relay.start();
  await relay.leadReplied({ state: 'failed', text: '', error: 'Usage limit reached' });
  assert.equal(team.state, 'failed');
  assert.equal(team.error, 'Usage limit reached');
});

test('parseAssignments keeps one to four named tasks with distinct names', () => {
  assert.equal(parseAssignments('no block'), null);
  assert.deepEqual(parseAssignments(plan([{ name: ' A ', task: ' one ' }, { name: 'a', task: 'dup' }, { name: 'B', task: '' }])), [{ name: 'A', task: 'one', model: null, effort: null }]);
  assert.equal(parseAssignments(plan(Array.from({ length: 6 }, (_, index) => ({ name: `N${index}`, task: 't' })))).length, 4);
});
