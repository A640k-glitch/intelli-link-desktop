// Companion replies for the Agent runs view, read defensively: a reply of another shape
// (an older companion, an error body) shows as empty, never as a script error.

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function runsOf(reply) {
  return Array.isArray(reply?.runs) ? reply.runs.filter(isRecord) : [];
}

export function scheduleState(reply) {
  const list = Array.isArray(reply?.schedules) ? reply.schedules.filter(isRecord) : [];
  return {
    schedules: list.map((item) =>
      Array.isArray(item.daysOfWeek) || item.cadenceKind !== 'weekly' ? item : { ...item, daysOfWeek: [] },
    ),
    paused: reply?.paused === true,
    available: reply?.available === true,
    policyVerified: reply?.policyVerified === true,
    uptimeOnly: true,
  };
}

export function historyOf(reply) {
  return Array.isArray(reply?.history) ? reply.history.filter(isRecord) : [];
}
