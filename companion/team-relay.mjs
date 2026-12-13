// Mixed-provider teams: a lead on one provider (for example ChatGPT / Codex)
// supervises subagents on another (for example Claude). The lead cannot
// spawn another provider's agents itself, so Intelli-Link relays: the lead
// plans in a `team-assignments` block, each assignment runs as its own
// agent on the subagent provider, and the reports go back to the lead for
// review. The lead may send further rounds until it gives a final report.

import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { workspaceGit, worktreeBase } from './workspace-targets.mjs';

const PROVIDER_NAMES = { codex: 'ChatGPT / Codex', claude: 'Claude', opencode: 'OpenCode' };
const BLOCK = /```team-assignments[^\n]*\n([\s\S]*?)```/g;
const REPORT_LIMIT = 6000;

export function parseAssignments(text, strict = false) {
  const blocks = [...String(text || '').matchAll(BLOCK)];
  if (!blocks.length) return null;
  let list;
  try {
    list = JSON.parse(blocks.at(-1)[1]);
  } catch {
    return null;
  }
  if (list && !Array.isArray(list) && Array.isArray(list.assignments)) list = list.assignments;
  if (!Array.isArray(list)) return null;
  const seen = new Set();
  const assignments = [];
  for (const item of list) {
    const name = typeof item?.name === 'string' ? item.name.trim().slice(0, 48) : '';
    const task = typeof item?.task === 'string' ? item.task.trim().slice(0, 4000) : '';
    if (!name || !task || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    assignments.push({
      name,
      task,
      ...(item.assignmentId ? { assignmentId: item.assignmentId } : {}),
      model: typeof item.model === 'string' && item.model.trim() ? item.model.trim() : null,
      effort: typeof item.effort === 'string' && item.effort.trim() ? item.effort.trim() : null,
    });
    if (assignments.length === 4) break;
  }
  if (strict && assignments.length !== list.length) return null;
  return assignments.length ? assignments : null;
}

const providerName = (provider) => PROVIDER_NAMES[provider] || provider;

function modelList(models) {
  return models
    .map(
      (model) =>
        `- ${model.id}${model.displayName ? ` (${model.displayName})` : ''}${model.efforts?.length ? `, reasoning: ${model.efforts.join(', ')}` : ''}`,
    )
    .join('\n');
}

function leadPrompt(team, workerModels, maxRounds) {
  const workers = providerName(team.workerProvider);
  const manual =
    team.workerMode === 'manual' && team.members.length
      ? [
          'The user chose these assignments. Keep every assignmentId, name, task, model and effort as given. Fill only unset choices.',
          '```team-assignments',
          JSON.stringify(team.assignments, null, 2),
          '```',
        ].join('\n')
      : 'Choose the smallest useful team of one to four subagents and split the goal into clear, non-overlapping assignments.';
  return [
    `You are the lead of an agent team. You supervise; your subagents run on ${workers} models.`,
    `Intelli-Link starts the ${workers} subagents for you. Do not spawn subagents with your own tools and do not do their assignments yourself.`,
    manual,
    'Reply with a short plan, then one fenced block in exactly this form (JSON, one to four entries; model and effort are optional):',
    '```team-assignments\n[{"name": "Short name", "task": "Clear, self-contained assignment", "model": "model id", "effort": "reasoning level"}]\n```',
    `Subagent models you can choose from:\n${modelList(workerModels)}`,
    `When the subagents finish, their reports come back to you. Review them against the goal. If more work is needed, reply with a new team-assignments block (reuse a name to give that subagent a follow-up). Otherwise reply with the final report and no block. At most ${maxRounds} rounds.`,
    `Shared goal: ${team.goal}`,
    `Project folder: ${team.cwd}`,
  ].join('\n\n');
}

function workerPrompt(team, member) {
  return [
    `Agent name: ${member.name}`,
    `Task: ${member.task}`,
    '',
    `You are a subagent on a team led by a ${providerName(team.provider)} model.`,
    `Shared goal: ${team.goal}`,
    `Project folder: ${member.cwd || team.cwd}`,
    member.access === 'read-only'
      ? 'Review only. Do not change files.'
      : 'Work only in the indicated folder on your assignment.',
    'Finish with a completion summary for the lead: what you did, files changed, checks run and their results, and any blockers.',
  ].join('\n');
}

function reviewPrompt(team, round, maxRounds, members) {
  const reports = members
    .map((member) => {
      const report = String(member.report || '').trim();
      return [
        `### ${member.name} (${member.state}${member.actualModel ? `, ${member.actualModel}` : ''})`,
        `Assignment: ${member.task}`,
        member.cwd ? `Folder: ${member.cwd} ${member.branch || ''}` : '',
        member.error ? `Error: ${member.error}` : '',
        report
          ? report.length > REPORT_LIMIT
            ? `${report.slice(0, REPORT_LIMIT)}\n(report shortened)`
            : report
          : '(no report)',
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
  const next =
    round >= maxRounds
      ? 'This was the last round. Reply with the final report for the user, with no team-assignments block.'
      : 'Review the reports against the goal. Reply with a new team-assignments block for any follow-up work, or with the final report and no block.';
  return [`## Subagent reports, round ${round} of ${maxRounds}`, reports, next].join('\n\n');
}

async function repositoryBase(cwd) {
  try {
    const root = await realpath(await workspaceGit(cwd, 'rev-parse', '--show-toplevel'));
    if (!relative(cwd, root)) return await worktreeBase(root);
  } catch {
    // Never widen the user's folder to a parent project.
  }
  throw Error('Choose a Git project root with an existing commit, or use one writer in the shared folder.');
}

function writerPath(root, id) {
  return join(dirname(root), `${basename(root)}-agent-${id.slice(0, 8)}`);
}

export function recoverRelayTeam(chat, children) {
  const team = chat.team;
  const relay = team?.relay;
  if (team?.mode !== 'relay' || !relay || ['none', 'blocked', 'interrupted'].includes(relay.awaiting)) return false;
  relay.awaiting = 'interrupted';
  team.state = 'interrupted';
  team.error =
    'The companion restarted. Check each child in Agent runs before starting a new team. Nothing was resent.';
  team.completedAt = null;
  for (const member of team.members) {
    if (!['ready', 'starting', 'working', 'running'].includes(member.state)) continue;
    const child = children.get(member.runId);
    if (child?.teamParentId === team.id) member.agentThreadId ||= child.threadId;
    member.state = member.state === 'ready' ? 'not started' : 'unknown';
    member.error =
      member.state === 'unknown' ? 'Status unknown after restart. Inspect the child run.' : 'Launch paused by restart.';
    if (relay.runs?.[member.runId]) relay.runs[member.runId] = member;
  }
  relay.current = team.members.filter((member) => member.round === relay.round);
  chat.teamMembers = team.members;
  return true;
}

// Called only with the server-owned plan, under the workspace mutation lock.
export async function createTeamWorkspace(cwd, member) {
  if (relative(cwd, await realpath(cwd))) throw Error('The selected project folder moved. Choose it again.');
  if (!member.branch) {
    if (member.cwd !== cwd) throw Error('The shared project folder changed.');
    return {};
  }
  const base = await repositoryBase(cwd);
  if (
    member.branch !== `intelli-link/${member.runId}` ||
    member.cwd !== writerPath(cwd, member.runId) ||
    base.baseCommit !== member.baseCommit ||
    base.baseBranch !== member.baseBranch
  ) {
    throw Error('The project or target changed. Review the team folders again.');
  }
  await workspaceGit(cwd, 'worktree', 'add', '-b', member.branch, member.cwd, base.baseCommit);
  return { ...base, repoRoot: cwd };
}

export function createTeamRelay({ team, workerModels, sendLead, launchWorker, maxRounds = 3, save = () => {} }) {
  const manual = team.workerMode === 'manual';
  team.assignments = Object.freeze(
    team.members.map((member) => {
      member.assignmentId = randomUUID();
      const { assignmentId, name, task, model, effort, access } = member;
      return Object.freeze({ assignmentId, name, task, model, effort, access });
    }),
  );
  const relay = {
    version: 2,
    revision: randomUUID(),
    round: 0,
    awaiting: 'lead',
    reminded: false,
    runs: {},
    failures: [],
  };
  team.relay = relay;
  const defaultModel = workerModels[0]?.id || null;
  const finish = (state, extra = {}) => {
    relay.awaiting = 'none';
    const unresolved = relay.failures.length;
    const successful = Object.values(relay.runs).some((run) => run.state === 'completed');
    const outcome =
      state === 'completed' && !unresolved
        ? 'completed'
        : successful
          ? 'partial'
          : state === 'completed'
            ? 'failed'
            : state;
    Object.assign(team, { state: outcome, verification: 'unverified', completedAt: new Date().toISOString() }, extra);
    if (unresolved)
      team.error ||= `${unresolved} required assignment(s) did not finish successfully. Review the failed attempts.`;
  };
  const pause = (message) => {
    relay.awaiting = 'blocked';
    team.state = 'waiting';
    team.error = `${message} Check the assignments and start a new team.`;
  };

  async function launchRound(assignments) {
    if (manual && !relay.round && assignments.length !== team.assignments.length) {
      return pause('The lead omitted or added a teammate.');
    }
    const resolved = [];
    for (const proposal of assignments) {
      const pin = manual && team.assignments.find((item) => item.name === proposal.name);
      if (manual && (!pin || (proposal.assignmentId && proposal.assignmentId !== pin.assignmentId))) {
        return pause(`The lead returned an unknown assignment for ${proposal.name}.`);
      }
      const requestedModel = pin?.model || proposal.model || null;
      const effort = pin?.effort || proposal.effort || null;
      const model = workerModels.find((item) => item.id === (requestedModel || defaultModel));
      if (!model || (effort && !model.efforts?.includes(effort))) {
        return pause(`The model or reasoning level for ${proposal.name} is unavailable.`);
      }
      resolved.push({ ...(pin || proposal), requestedModel, model: model.id, effort });
    }
    const writers = resolved.filter((item) => item.access !== 'read-only');
    if (team.workspaceMode === 'shared' && writers.length > 1) {
      return pause('A shared folder allows only one writer.');
    }
    if (writers.length !== resolved.length && team.workerProvider !== 'codex') {
      return pause('Read-only review requires a Codex worker.');
    }
    const isolated = team.workspaceMode === 'isolated' && writers.length;
    relay.awaiting = 'planning';
    let base;
    try {
      if (isolated) base = await repositoryBase(team.cwd);
    } catch (error) {
      return pause(error.message);
    }
    if (relay.awaiting !== 'planning') return;
    relay.round += 1;
    relay.current = [];
    team.state = 'working';
    for (const assignment of resolved) {
      const index = team.members.findIndex((item) => item.name.toLowerCase() === assignment.name.toLowerCase());
      const previous = team.members[index];
      const member = {
        name: assignment.name,
        assignmentId: previous?.assignmentId || randomUUID(),
        color: previous?.color,
        provider: team.workerProvider,
        access: assignment.access || 'write',
        required: true,
        verification: 'unverified',
      };
      if (previous) team.members[index] = member;
      else team.members.push(member);
      const { model, effort } = assignment;
      member.requestedModel = assignment.requestedModel;
      member.requestedEffort = assignment.effort || null;
      Object.assign(member, {
        task: assignment.task,
        model,
        effort,
        report: '',
        error: null,
        state: 'ready',
        round: relay.round,
        cwd: team.cwd,
      });
      if (team.workspaceMode) member.runId = randomUUID();
      if (isolated && member.access === 'write') {
        Object.assign(member, base, {
          branch: `intelli-link/${member.runId}`,
          cwd: writerPath(team.cwd, member.runId),
        });
      }
      relay.current.push(member);
    }
    if (isolated) {
      relay.revision = randomUUID();
      relay.awaiting = 'confirmation';
      team.state = 'waiting';
      return;
    }
    await dispatch();
  }

  async function dispatch() {
    relay.revision = randomUUID();
    relay.awaiting = 'launching';
    team.state = 'working';
    for (const member of relay.current) {
      if (relay.awaiting !== 'launching') return;
      member.state = 'working';
      if (member.runId) relay.runs[member.runId] = member;
      save();
      try {
        const { runId, threadId, actualModel, actualEffort } = await launchWorker({
          member,
          prompt: workerPrompt(team, member),
          model: member.model,
          effort: member.effort,
        });
        member.runId = runId;
        member.agentThreadId = threadId || null;
        member.actualModel = actualModel || null;
        member.actualEffort = actualEffort || null;
        relay.runs[runId] = member;
      } catch (error) {
        member.state = 'failed';
        member.error = error.message;
        member.completedAt = new Date().toISOString();
        relay.failures.push(member);
      }
    }
    if (relay.awaiting !== 'launching') return maybeReview();
    relay.awaiting = 'workers';
    await maybeReview();
  }

  async function maybeReview() {
    if (relay.awaiting === 'stopping' && !(relay.current || []).some((member) => member.state === 'working')) {
      relay.awaiting = 'none';
      team.state = 'interrupted';
      team.completedAt = new Date().toISOString();
      return;
    }
    if (relay.awaiting !== 'workers' || relay.current.some((member) => member.state === 'working')) return;
    relay.awaiting = 'lead';
    relay.revision = randomUUID();
    await sendLead(reviewPrompt(team, relay.round, maxRounds, relay.current));
  }

  return {
    fail(error) {
      finish('failed', { error: error.message });
    },
    async stop(revision, scope, interrupt) {
      const lead = relay.awaiting === 'lead' || relay.awaiting === 'stopping-lead';
      if (!revision || revision !== relay.revision || relay.awaiting === 'none' || (!lead && scope === 'lead')) {
        throw Error('This team action expired. Refresh the team.');
      }
      relay.awaiting = lead ? 'stopping-lead' : 'stopping';
      relay.revision = randomUUID();
      team.state = 'stopping';
      const targets = lead ? [null] : (relay.current || []).filter((member) => member.state === 'working');
      for (const member of relay.current || []) {
        if (member.state === 'ready') member.state = 'cancelled';
      }
      save();
      relay.stops = await Promise.all(
        targets.map(async (member) => {
          const name = member?.name || 'Lead';
          try {
            const result = await interrupt(member);
            const status = result.interrupted
              ? 'confirmed'
              : result.requested
                ? 'requested'
                : result.alreadyFinished
                  ? 'already ended'
                  : 'unknown';
            return { name, status };
          } catch (error) {
            return { name, status: 'unavailable', error: error.message };
          }
        }),
      );
      await maybeReview();
      return relay.stops;
    },
    async confirm(revision) {
      if (relay.awaiting !== 'confirmation' || relay.revision !== revision) throw Error('This team plan expired.');
      await dispatch();
    },
    async start() {
      team.state = 'working';
      await sendLead(leadPrompt(team, workerModels, maxRounds));
    },
    async leadReplied({ state, text, error }) {
      if (relay.awaiting === 'stopping-lead')
        return finish('interrupted', { error: error || 'Team coordination stopped.' });
      if (relay.awaiting !== 'lead') return;
      if (state !== 'completed')
        return finish(/interrupt|cancel|stop/.test(state) ? 'interrupted' : 'failed', {
          error: error || 'The lead stopped before finishing.',
        });
      const parsed = parseAssignments(text, true);
      if (!parsed && text?.includes('```team-assignments') && (manual || relay.round))
        return pause('The lead returned invalid assignments.');
      const assignments = parsed || (relay.round === 0 && manual ? team.assignments : null);
      if (relay.round === 0 && !assignments) {
        if (relay.reminded) return finish('failed', { error: 'The lead did not return any team assignments.' });
        relay.reminded = true;
        relay.revision = randomUUID();
        return sendLead(
          'Intelli-Link could not read your assignments. Reply with one fenced ```team-assignments block containing a JSON list of {"name", "task"} entries.',
        );
      }
      if (!assignments) return finish('completed');
      if (relay.round >= maxRounds)
        return finish('partial', {
          note: `The team stopped at the ${maxRounds}-round limit.`,
          error: 'More work was requested after the round limit.',
        });
      await launchRound(assignments);
    },
    async workerSettled(runId, { state, report, error }) {
      const member = relay.runs[runId];
      if (!member || member.state !== 'working') return;
      member.providerStatus = state || 'unknown';
      member.state = state || 'unknown';
      member.completedAt = new Date().toISOString();
      member.report = report || '';
      member.error = error || null;
      if (member.state !== 'completed') relay.failures.push(member);
      await maybeReview();
    },
    memberForRun: (runId) => relay.runs[runId] || null,
  };
}
