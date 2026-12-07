import { randomUUID } from 'node:crypto';
import { localDayFor, nextOccurrence } from './schedule-clock.mjs';

const activeStates = new Set(['claimed', 'starting', 'working', 'responding', 'running']);

function safeSummary(value) {
  return String(value || '')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/((?:api[_ -]?key|token|password|secret|authorization)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]')
    .slice(0, 2_000);
}

function isTerminal(state) { return !activeStates.has(String(state || '').toLowerCase()); }

function finalState(run) {
  const state = String(run?.state || '').toLowerCase();
  if (state === 'completed') return 'completed';
  if (state === 'blocked') return 'blocked';
  if (['interrupted', 'disconnected', 'cancelled', 'canceled'].includes(state)) return 'interrupted';
  return 'failed';
}

export function createScheduleService({
  store,
  dispatch,
  getRun = () => null,
  now = () => new Date(),
  machineTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  tickMs = 30_000,
  lateWindowMs = 90_000,
  policyVerified = false,
}) {
  if (!store || typeof dispatch !== 'function') throw new Error('A schedule store and dispatch adapter are required.');
  const activeOccurrences = new Map();
  const pendingDispatches = new Set();
  let timer = null;
  let ticking = false;
  let stopped = false;
  let suspended = false;
  let available = true;
  const readOnlyPolicyVerified = policyVerified === true;

  function currentTime() {
    const instant = now();
    if (!(instant instanceof Date) || !Number.isFinite(instant.getTime())) throw new Error('The schedule clock returned an invalid time.');
    return instant;
  }

  function nextFor(schedule, from) {
    return nextOccurrence(schedule, from).toISOString();
  }

  function createSchedule(definition) {
    if (!readOnlyPolicyVerified) throw new Error('Scheduled runs are unavailable until the installed Codex read-only sandbox passes disposable-repository verification.');
    if (definition?.enabled === true) throw new Error('Review the schedule and enable it in a separate action.');
    return store.createSchedule({ ...definition, enabled: false, nextRunAt: nextFor(definition, currentTime()) });
  }

  function updateSchedule(scheduleId, patch) {
    if (Object.hasOwn(patch || {}, 'enabled') || Object.hasOwn(patch || {}, 'archivedAt')) {
      throw new Error('Enable and archive schedules with their separate actions.');
    }
    const current = store.getSchedule(scheduleId);
    if (!current || current.archivedAt) throw new Error('Schedule is unavailable.');
    const updatedDefinition = { ...current, ...patch };
    const nextRunAt = nextFor(updatedDefinition, currentTime());
    const updated = store.updateSchedule(scheduleId, { ...patch, nextRunAt });
    return updated.enabled ? store.setScheduleEnabled(scheduleId, true, nextRunAt) : updated;
  }

  function archiveSchedule(scheduleId) { return store.archiveSchedule(scheduleId); }

  async function finishOccurrence(occurrenceId, run) {
    const state = finalState(run);
    store.finishScheduleRun(occurrenceId, {
      state,
      summary: safeSummary(run?.answer || run?.summary || ''),
      error: safeSummary(run?.error || ''),
    });
    activeOccurrences.delete(occurrenceId);
  }

  async function reconcileActiveRuns() {
    for (const [occurrenceId, runId] of activeOccurrences) {
      const run = getRun(runId);
      if (run && isTerminal(run.state)) await finishOccurrence(occurrenceId, run);
    }
  }

  async function refresh() { await reconcileActiveRuns(); }

  async function dispatchClaimed(occurrence) {
    if (!occurrence || occurrence.state !== 'claimed') return occurrence;
    const pending = (async () => {
      try {
        const run = await dispatch(occurrence.definitionSnapshot, occurrence);
        if (!run || typeof run.id !== 'string' || !run.id) throw new Error('The Codex run did not return a stable run id.');
        store.updateScheduleRun(occurrence.id, { runId: run.id, providerThreadId: run.threadId || null });
        if (isTerminal(run.state)) await finishOccurrence(occurrence.id, run);
        else activeOccurrences.set(occurrence.id, run.id);
        return { ...occurrence, runId: run.id, state: isTerminal(run.state) ? finalState(run) : 'running' };
      } catch (error) {
        const message = String(error?.message || error || 'Scheduled dispatch failed.');
        const state = /Eight agents are already running|runtime busy/i.test(message) ? 'skipped' : 'failed';
        return store.finishScheduleRun(occurrence.id, { state, error: safeSummary(message) });
      }
    })();
    pendingDispatches.add(pending);
    try { return await pending; }
    finally { pendingDispatches.delete(pending); }
  }

  async function tick({ startup = false } = {}) {
    if (stopped || ticking) return [];
    ticking = true;
    try {
      await reconcileActiveRuns();
      const instant = currentTime();
      if (!isAvailable() || suspended || store.schedulesPaused()) return [];
      const results = [];
      for (const schedule of store.dueSchedules(instant.toISOString())) {
        if (stopped) break;
        const dueAt = schedule.nextRunAt;
        const nextRunAt = nextFor(schedule, dueAt);
        const lateness = instant.getTime() - Date.parse(dueAt);
        const localDay = localDayFor(dueAt, schedule.timezone);
        const globalDay = localDayFor(instant, machineTimezone);
        if (startup || lateness > lateWindowMs) {
          results.push(store.skipMissedOccurrence({
            scheduleId: schedule.id, dueAt, nextRunAt, localDay, globalDay,
          }));
          continue;
        }
        const occurrence = store.claimTimedOccurrence({
          id: randomUUID(), scheduleId: schedule.id, dueAt, nextRunAt,
          now: instant.toISOString(), localDay, globalDay,
        });
        if (occurrence?.state === 'claimed') results.push(await dispatchClaimed(occurrence));
        else if (occurrence) results.push(occurrence);
      }
      return results;
    } finally { ticking = false; }
  }

  async function start() {
    if (stopped) throw new Error('The schedule service has been stopped.');
    if (timer) return;
    store.recoverActiveScheduleRuns();
    await tick({ startup: true });
    timer = setInterval(() => { void tick().catch(() => {}); }, tickMs);
    timer.unref?.();
  }

  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    return Promise.allSettled([...pendingDispatches]);
  }

  async function runNow(scheduleId, idempotencyKey) {
    if (stopped) throw new Error('Scheduled runs are unavailable while the companion is stopped.');
    if (!isAvailable()) throw new Error('Scheduled runs are unavailable until sleep detection and read-only sandbox verification are active.');
    if (typeof idempotencyKey !== 'string' || !idempotencyKey || idempotencyKey.length > 200) {
      throw new Error('A valid Run now request id is required.');
    }
    const scopedIdempotencyKey = `manual:${scheduleId}:${idempotencyKey}`;
    const prior = store.getScheduleOccurrenceByIdempotency(scopedIdempotencyKey);
    if (prior) return { occurrence: prior };
    const schedule = store.getSchedule(scheduleId);
    if (!schedule || schedule.archivedAt) throw new Error('Schedule is unavailable.');
    const instant = currentTime();
    const occurrence = store.claimManualOccurrence({
      id: randomUUID(), scheduleId, dueAt: instant.toISOString(),
      idempotencyKey: scopedIdempotencyKey, claimedAt: instant.toISOString(),
      localDay: localDayFor(instant, schedule.timezone),
      globalDay: localDayFor(instant, machineTimezone),
    });
    if (occurrence.state !== 'claimed') return { occurrence };
    return { occurrence: await dispatchClaimed(occurrence) };
  }

  function toggleSchedule(scheduleId, enabled) {
    if (enabled && !isAvailable()) throw new Error('Scheduled runs are unavailable until sleep detection and read-only sandbox verification are active.');
    const schedule = store.getSchedule(scheduleId);
    if (!schedule || schedule.archivedAt) throw new Error('Schedule is unavailable.');
    return enabled
      ? store.setScheduleEnabled(scheduleId, true, nextFor(schedule, currentTime()))
      : store.setScheduleEnabled(scheduleId, false, null);
  }

  async function pauseAll(paused) {
    store.setSchedulesPaused(paused);
    if (!paused) await tick({ startup: true });
    return store.schedulesPaused();
  }

  function setAvailable(value) { available = value === true; }
  function isAvailable() { return available && readOnlyPolicyVerified; }
  function suspend() { suspended = true; }
  async function resume() {
    if (!suspended) return [];
    suspended = false;
    return tick({ startup: true });
  }

  return {
    start, stop, tick, runNow, toggleSchedule, pauseAll, createSchedule, updateSchedule, archiveSchedule,
    refresh, setAvailable, suspend, resume,
    isAvailable, isPolicyVerified: () => readOnlyPolicyVerified,
  };
}
