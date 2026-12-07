// Mixed-provider teams: a lead on one provider (for example ChatGPT / Codex)
// supervises subagents on another (for example Claude). The lead cannot
// spawn another provider's agents itself, so Intelli-Link relays: the lead
// plans in a `team-assignments` block, each assignment runs as its own
// agent on the subagent provider, and the reports go back to the lead for
// review. The lead may send further rounds until it gives a final report.

const PROVIDER_NAMES = { codex: 'ChatGPT / Codex', claude: 'Claude', opencode: 'OpenCode' };
const BLOCK = /```team-assignments[^\n]*\n([\s\S]*?)```/g;
const REPORT_LIMIT = 6000;

export function parseAssignments(text) {
  const blocks = [...String(text || '').matchAll(BLOCK)];
  if (!blocks.length) return null;
  let list;
  try { list = JSON.parse(blocks.at(-1)[1]); } catch { return null; }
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
      name, task,
      model: typeof item.model === 'string' && item.model.trim() ? item.model.trim() : null,
      effort: typeof item.effort === 'string' && item.effort.trim() ? item.effort.trim() : null,
    });
    if (assignments.length === 4) break;
  }
  return assignments.length ? assignments : null;
}

const providerName = provider => PROVIDER_NAMES[provider] || provider;

function modelList(models) {
  return models.map(model => `- ${model.id}${model.displayName ? ` (${model.displayName})` : ''}${model.efforts?.length ? `, reasoning: ${model.efforts.join(', ')}` : ''}`).join('\n');
}

function leadPrompt(team, workerModels, maxRounds) {
  const workers = providerName(team.workerProvider);
  const manual = team.workerMode === 'manual' && team.members.length
    ? ['The user already chose these assignments. Return them in the block, sharpened if useful; keep the names.', '```team-assignments', JSON.stringify(team.members.map(({ name, task, model, effort }) => ({ name, task, model: model || undefined, effort: effort || undefined })), null, 2), '```'].join('\n')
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
    `Project folder: ${team.cwd}`,
    'Do only your assignment. Other subagents may work in the same folder at the same time, so keep to the files your task needs.',
    'Finish with a completion summary for the lead: what you did, files changed, checks run and their results, and any blockers.',
  ].join('\n');
}

function reviewPrompt(team, round, maxRounds, members) {
  const reports = members.map(member => {
    const report = String(member.report || '').trim();
    return [
      `### ${member.name} (${member.state}${member.actualModel ? `, ${member.actualModel}` : ''})`,
      `Assignment: ${member.task}`,
      member.error ? `Error: ${member.error}` : '',
      report ? (report.length > REPORT_LIMIT ? `${report.slice(0, REPORT_LIMIT)}\n(report shortened)` : report) : '(no report)',
    ].filter(Boolean).join('\n');
  }).join('\n\n');
  const next = round >= maxRounds
    ? 'This was the last round. Reply with the final report for the user, with no team-assignments block.'
    : 'Review the reports against the goal. Reply with a new team-assignments block for any follow-up work, or with the final report and no block.';
  return [`## Subagent reports, round ${round} of ${maxRounds}`, reports, next].join('\n\n');
}

export function createTeamRelay({ team, workerModels, sendLead, launchWorker, maxRounds = 3 }) {
  const relay = team.relay = { round: 0, awaiting: 'lead', reminded: false, runs: {} };
  const defaultModel = workerModels[0]?.id || null;
  const finish = (state, extra = {}) => {
    relay.awaiting = 'none';
    Object.assign(team, { state, completedAt: new Date().toISOString() }, extra);
  };
  const choose = assignment => {
    const model = workerModels.find(item => item.id === assignment.model) || workerModels.find(item => item.id === defaultModel);
    const effort = assignment.effort && model?.efforts?.includes(assignment.effort) ? assignment.effort : null;
    return { model: model?.id || defaultModel, actualModel: model?.displayName || model?.id || null, effort };
  };

  async function launchRound(assignments) {
    relay.round += 1;
    relay.awaiting = 'workers';
    relay.current = [];
    team.state = 'working';
    for (const assignment of assignments) {
      let member = team.members.find(item => item.name.toLowerCase() === assignment.name.toLowerCase());
      if (!member) {
        member = { name: assignment.name, state: 'ready' };
        team.members.push(member);
      }
      const { model, actualModel, effort } = choose(assignment);
      Object.assign(member, { task: assignment.task, model, actualModel, effort, actualEffort: effort, report: '', error: null, state: 'working', round: relay.round });
      relay.current.push(member);
      try {
        const { runId, threadId } = await launchWorker({ member, prompt: workerPrompt(team, member), model, effort });
        member.runId = runId;
        member.agentThreadId = threadId || null;
        relay.runs[runId] = member;
      } catch (error) {
        member.state = 'failed';
        member.error = error.message;
      }
    }
    await maybeReview();
  }

  async function maybeReview() {
    if (relay.awaiting !== 'workers' || relay.current.some(member => member.state === 'working')) return;
    relay.awaiting = 'lead';
    await sendLead(reviewPrompt(team, relay.round, maxRounds, relay.current));
  }

  return {
    async start() {
      team.state = 'working';
      await sendLead(leadPrompt(team, workerModels, maxRounds));
    },
    async leadReplied({ state, text, error }) {
      if (relay.awaiting !== 'lead') return;
      if (state !== 'completed') return finish('failed', { error: error || 'The lead stopped before finishing.' });
      const assignments = parseAssignments(text)
        || (relay.round === 0 && team.workerMode === 'manual' && team.members.length ? team.members.map(({ name, task, model, effort }) => ({ name, task, model, effort })) : null);
      if (relay.round === 0 && !assignments) {
        if (relay.reminded) return finish('failed', { error: 'The lead did not return any team assignments.' });
        relay.reminded = true;
        return sendLead('Intelli-Link could not read your assignments. Reply with one fenced ```team-assignments block containing a JSON list of {"name", "task"} entries.');
      }
      if (!assignments) return finish('completed');
      if (relay.round >= maxRounds) return finish('completed', { note: `The team stopped at the ${maxRounds}-round limit.` });
      await launchRound(assignments);
    },
    async workerSettled(runId, { state, report, error }) {
      const member = relay.runs[runId];
      if (!member || member.state !== 'working') return;
      member.state = state === 'completed' ? 'completed' : state || 'failed';
      member.report = report || '';
      member.error = error || null;
      await maybeReview();
    },
    memberForRun: runId => relay.runs[runId] || null,
  };
}
