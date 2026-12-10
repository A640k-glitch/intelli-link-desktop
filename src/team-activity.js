// A team's subagents as a quiet accordion: Running / Finished groups, one
// collapsed row per subagent, and inside each row its assignment, report and
// the commands and tools it ran (themselves collapsed). Pure markup builders;
// app.js fetches the activity and owns the DOM.

const GROUPS = [
  ['running', 'Running'],
  ['attention', 'Needs attention'],
  ['waiting', 'Waiting'],
  ['finished', 'Finished'],
];

export function memberStatus(member) {
  const state = String(member?.state || '').toLowerCase();
  if (/fail|error|attention/.test(state)) return { group: 'attention', label: 'Needs attention' };
  if (!/not.?started/.test(state) && /work|start|run|progress|interact/.test(state))
    return { group: 'running', label: 'Working' };
  if (/complete|done|report/.test(state))
    return { group: 'finished', label: /report/.test(state) ? 'Reported' : 'Finished' };
  return { group: 'waiting', label: 'Not started' };
}

export function groupTeamMembers(members) {
  const items = (Array.isArray(members) ? members : []).map((member, index) => ({
    member,
    index,
    status: memberStatus(member),
  }));
  return GROUPS.map(([group, label]) => ({
    group,
    label,
    items: items.filter((item) => item.status.group === group),
  })).filter((group) => group.items.length);
}

const firstLine = (text, max = 110) => {
  const line = String(text || '')
    .split(/\r?\n/, 1)[0]
    .trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export function activityMarkup(messages, { esc, loading = false, error = '' }) {
  if (error) return `<p class="team-note">${esc(error)}</p>`;
  if (!Array.isArray(messages)) return loading ? '<p class="team-note">Loading this subagent’s work…</p>' : '';
  const actions = messages.filter((message) => message?.role === 'tool' || message?.command);
  if (!actions.length) return '<p class="team-note">No tool or terminal activity was recorded for this subagent.</p>';
  const rows = actions.slice(-40).map((message) => {
    const failed = Number.isInteger(message.exitCode) && message.exitCode !== 0;
    const title = firstLine(message.command || message.text || 'Tool operation', 160);
    const status = failed ? `Exit ${message.exitCode}` : message.status || '';
    const body = [
      message.command && `$ ${message.command}`,
      message.output,
      Number.isInteger(message.exitCode) && `Exit code ${message.exitCode}`,
    ]
      .filter(Boolean)
      .join('\n');
    return `<details class="team-act"><summary><span class="team-act-title">${esc(title)}</span><small>${esc(status)}</small></summary><pre>${esc(body || 'No output was recorded.')}</pre></details>`;
  });
  return `<p class="team-note">Work activity · ${actions.length}</p>${rows.join('')}`;
}

export function teamMembersMarkup(members, { esc, open = new Set(), activityFor = () => '' }) {
  return groupTeamMembers(members)
    .map(({ label, items }) => {
      const rows = items
        .map(({ member, index, status }) => {
          const key = `${member.name || 'member'}|${index}`;
          const color = /^#[0-9a-f]{6}$/i.test(member.color || '') ? member.color : '#7f8b90';
          const meta =
            [member.actualModel || member.model, member.actualEffort || member.effort].filter(Boolean).join(' · ') ||
            'Model and effort chosen by the lead';
          const thread = member.agentThreadId ? esc(member.agentThreadId) : '';
          const report = String(member.report || '').trim();
          return `<details class="team-agent" data-member-key="${esc(key)}"${open.has(key) ? ' open' : ''}${thread ? ` data-agent-thread="${thread}"` : ''} style="--agent-color:${color}">
  <summary><span class="team-dot" aria-hidden="true"></span><span class="team-title"><strong>${esc(member.name || `Teammate ${index + 1}`)}</strong><small>${esc(firstLine(report || member.task || 'Working on the team goal'))}</small></span><span class="team-state">${esc(status.label)}</span></summary>
  <div class="team-body">
    <p class="team-label">Assignment</p><p>${esc(member.task || 'No assignment was recorded.')}</p>
    <p class="team-meta">${esc(meta)}</p>
    ${report ? `<p class="team-label">Report</p><p>${esc(report)}</p>` : ''}
    ${thread ? `<div class="team-activity" data-activity-for="${thread}">${activityFor(member)}</div>` : '<p class="team-note">This subagent has no separate work log yet.</p>'}
  </div>
</details>`;
        })
        .join('');
      return `<section class="team-group"><h4 class="team-group-head">${esc(label)} <b>${items.length}</b></h4>${rows}</section>`;
    })
    .join('');
}

// " · 2 running" for a collapsed roster's toggle; empty when nothing is running.
export function runningSummary(members) {
  const running = (Array.isArray(members) ? members : []).filter(
    (member) => memberStatus(member).group === 'running',
  ).length;
  return running ? ` · ${running} running` : '';
}
