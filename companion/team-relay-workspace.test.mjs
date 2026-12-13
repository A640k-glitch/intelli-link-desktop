import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openStateStore } from './state-store.mjs';
import { createTeamRelay, createTeamWorkspace } from './team-relay.mjs';
import { workspaceGit } from './workspace-targets.mjs';

async function fixture(t, git = true) {
  // The real companion hands over canonical paths. CI temp folders can be 8.3 short names (RUNNER~1).
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'il-team-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const cwd = join(folder, 'project');
  await mkdir(cwd);
  if (git) {
    await workspaceGit(cwd, 'init', '-b', 'main');
    await writeFile(join(cwd, 'target.txt'), 'base');
    await workspaceGit(cwd, 'add', 'target.txt');
    await workspaceGit(cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=Test', 'commit', '-m', 'base');
    await writeFile(join(cwd, 'target.txt'), 'personal');
  }
  return cwd;
}

function mixedTeam(cwd, workers, workspaceMode = 'isolated') {
  const team = {
    mode: 'relay',
    id: 'team',
    provider: 'claude',
    workerProvider: 'codex',
    workerMode: 'manual',
    members: workers.map((name) => ({
      name,
      task: 'Work on target.txt',
      access: name === 'QA' ? 'read-only' : 'write',
    })),
    workspaceMode,
    cwd,
  };
  const launches = [];
  const relay = createTeamRelay({
    team,
    workerModels: [{ id: 'model' }],
    sendLead: async () => {},
    launchWorker: async ({ member, prompt }) => {
      await createTeamWorkspace(team.cwd, member);
      launches.push({ ...member, prompt });
      if (member.access === 'write') await writeFile(join(member.cwd, 'target.txt'), member.name);
      return { runId: member.runId, threadId: 't-' + member.name, actualModel: 'model' };
    },
  });
  return { team, relay, launches };
}

test('two writers get separate reviewable branches with paths shown before launch and a reviewer gets the original folder', async (t) => {
  const cwd = await fixture(t);
  const { relay, team, launches } = mixedTeam(cwd, ['Alpha', 'Bravo', 'QA']);
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: 'Ready.' });
  assert.equal(launches.length, 0);
  assert.equal(team.relay.awaiting, 'confirmation');
  const paths = team.members.map((member) => member.cwd);
  assert.equal(new Set(paths).size, 3);
  assert.equal(paths[2], cwd);
  const revision = team.relay.revision;
  await relay.confirm(revision);
  await assert.rejects(relay.confirm(revision), /expired/i);
  assert.deepEqual(
    launches.map((launch) => launch.cwd),
    paths,
  );
  for (const launch of launches.slice(0, 2)) {
    assert.equal(await workspaceGit(launch.cwd, 'branch', '--show-current'), 'intelli-link/' + launch.runId);
    assert.equal(await readFile(join(launch.cwd, 'target.txt'), 'utf8'), launch.name);
    assert.ok(launch.prompt.includes(launch.cwd));
  }
  assert.equal(await readFile(join(cwd, 'target.txt'), 'utf8'), 'personal');
});

test('non-Git isolation and extra shared writers fail closed while a single shared writer remains available', async (t) => {
  const cwd = await fixture(t, false);
  for (const mode of ['isolated', 'shared']) {
    const { team, relay, launches } = mixedTeam(cwd, ['Alpha', 'Bravo'], mode);
    await relay.start();
    await relay.leadReplied({ state: 'completed', text: 'Ready.' });
    assert.equal(launches.length, 0);
    assert.equal(team.state, 'waiting');
    assert.match(team.error, /one writer/);
  }
  const { relay, launches } = mixedTeam(cwd, ['Alpha', 'QA'], 'shared');
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: 'Ready.' });
  assert.equal(launches.length, 2);
});

test('a failed worktree creation never launches a worker in the original project', async (t) => {
  const cwd = await fixture(t);
  const { team, relay, launches } = mixedTeam(cwd, ['Alpha']);
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: 'Ready.' });
  await writeFile(team.members[0].cwd, 'collision');
  await relay.confirm(team.relay.revision);
  assert.equal(launches.length, 0);
  assert.equal(team.members[0].state, 'failed');
  assert.equal(await readFile(join(cwd, 'target.txt'), 'utf8'), 'personal');
});

test('restarting twice keeps failed and interrupted assignments attributable without scheduling a fresh launch', async (t) => {
  const cwd = await fixture(t, false);
  const { team, relay } = mixedTeam(cwd, ['Alpha', 'QA'], 'shared');
  await relay.start();
  await relay.leadReplied({ state: 'completed', text: 'Ready.' });
  await relay.workerSettled(team.members[0].runId, { state: 'failed', error: 'Compilation failed' });
  const db = join(cwd, 'state.sqlite');
  const store = openStateStore(db);
  store.save({ provider: 'claude', threadId: 'lead', state: 'completed', team });
  store.close();
  for (let i = 0; i < 2; i++) {
    const reopened = openStateStore(db);
    const [chat] = reopened.restoreOwnedChats();
    reopened.close();
    assert.equal(chat.team.state, 'interrupted');
    assert.equal(chat.team.relay.awaiting, 'interrupted');
    assert.equal(chat.team.members[0].error, 'Compilation failed');
    assert.equal(chat.team.members[1].state, 'unknown');
    assert.equal(chat.team.members[1].agentThreadId, 't-QA');
    assert.equal(chat.team.relay.runs[team.members[1].runId].state, 'unknown');
    assert.deepEqual(chat.teamMembers, chat.team.members);
  }
});
