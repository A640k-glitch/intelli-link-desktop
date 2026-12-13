// Scheduled-run routes (/schedules...). Kept apart from handleRoute so they can be tested with a fake store and
// schedule service; everything the routes touch comes in through `deps`.

import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const SCHEDULE_PROVIDERS = new Set(['codex', 'claude', 'opencode', 'antigravity']);

export function createScheduleRoutes({
  store,
  service,
  codexReady,
  codexOffline,
  codexModels,
  modelsForProvider = null,
  parseBody,
}) {
  const providerModels = async (provider) => {
    if (provider === 'codex') return codexModels();
    if (typeof modelsForProvider === 'function') return modelsForProvider(provider);
    return [];
  };

  // Returns { status, data }, or null when the path is not a schedule route.
  async function handle(method, pathname, searchParams, bodyText) {
    if (pathname === '/schedules' && method === 'GET') {
      const schedules = store()
        .listSchedules({ includeArchived: true })
        .map((schedule) => ({
          ...schedule,
          lastOutcome: store().getScheduleHistory(schedule.id, { limit: 1 })[0] || null,
          active: store().hasActiveScheduleOccurrence(schedule.id),
        }));
      return {
        status: 200,
        data: {
          schedules,
          paused: store().schedulesPaused(),
          uptimeOnly: true,
          available: service().isAvailable(),
          policyVerified: service().isPolicyVerified(),
        },
      };
    }
    if (pathname === '/schedules' && method === 'POST') {
      const input = parseBody(bodyText);
      const provider =
        typeof input.provider === 'string' && input.provider.trim() ? input.provider.trim().toLowerCase() : 'codex';
      if (!SCHEDULE_PROVIDERS.has(provider)) {
        return {
          status: 400,
          data: { error: 'Choose ChatGPT / Codex, Claude, OpenCode, or Antigravity for this schedule.' },
        };
      }
      if (provider === 'codex' && !service().isPolicyVerified())
        return {
          status: 503,
          data: {
            error:
              'Scheduled runs are unavailable until the installed Codex read-only sandbox passes disposable-repository verification.',
          },
        };
      if (provider === 'codex' && !codexReady())
        return { status: 503, data: { error: codexOffline() || 'ChatGPT / Codex is offline.' } };
      if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd))
        return { status: 400, data: { error: 'Choose a project folder first.' } };
      let cwd;
      try {
        cwd = await realpath(input.cwd);
        if (!(await stat(cwd)).isDirectory()) throw new Error('Choose an existing folder.');
        await access(cwd, constants.R_OK);
      } catch (error) {
        return { status: 400, data: { error: `The read-only project folder is unavailable: ${error.message}` } };
      }
      const models = await providerModels(provider);
      const model = models.find((entry) => entry.id === input.model);
      if (
        !model ||
        (input.effort &&
          !model.raw?.supportedReasoningEfforts?.some((option) => option.reasoningEffort === input.effort))
      ) {
        return { status: 400, data: { error: 'Choose an available model and supported reasoning effort.' } };
      }
      return { status: 200, data: service().createSchedule({ ...input, cwd, provider, enabled: false }) };
    }
    if (pathname === '/schedules/update' && method === 'POST') {
      const input = parseBody(bodyText);
      if (typeof input.id !== 'string' || !input.patch || typeof input.patch !== 'object')
        return { status: 400, data: { error: 'Choose a schedule and enter its updated details.' } };
      if (input.patch.model || input.patch.effort || input.patch.provider) {
        const existing = store().getSchedule(input.id);
        const provider = String(input.patch.provider || existing?.provider || 'codex').toLowerCase();
        if (!SCHEDULE_PROVIDERS.has(provider))
          return {
            status: 400,
            data: { error: 'Choose ChatGPT / Codex, Claude, OpenCode, or Antigravity for this schedule.' },
          };
        const modelId = input.patch.model || existing?.model;
        const effort = Object.hasOwn(input.patch, 'effort') ? input.patch.effort : existing?.effort;
        const models = await providerModels(provider);
        const model = models.find((entry) => entry.id === modelId);
        if (
          !model ||
          (effort && !model.raw?.supportedReasoningEfforts?.some((option) => option.reasoningEffort === effort))
        ) {
          return { status: 400, data: { error: 'Choose an available model and supported reasoning effort.' } };
        }
      }
      if (input.patch.cwd) {
        try {
          const cwd = await realpath(input.patch.cwd);
          if (!(await stat(cwd)).isDirectory()) throw new Error('Choose an existing folder.');
          await access(cwd, constants.R_OK);
          input.patch.cwd = cwd;
        } catch (error) {
          return { status: 400, data: { error: `The read-only project folder is unavailable: ${error.message}` } };
        }
      }
      return { status: 200, data: service().updateSchedule(input.id, input.patch) };
    }
    if (pathname === '/schedules/archive' && method === 'POST') {
      const input = parseBody(bodyText);
      return { status: 200, data: service().archiveSchedule(input.id) };
    }
    if (pathname === '/schedules/toggle' && method === 'POST') {
      const input = parseBody(bodyText);
      if (typeof input.enabled !== 'boolean')
        return { status: 400, data: { error: 'Choose whether this schedule should run.' } };
      if (input.enabled && input.confirmed !== true)
        return {
          status: 400,
          data: { error: 'Review the schedule details and explicitly confirm before enabling it.' },
        };
      const schedule = store().getSchedule(input.id);
      const provider = String(schedule?.provider || 'codex').toLowerCase();
      if (input.enabled && provider === 'codex' && !codexReady())
        return { status: 503, data: { error: codexOffline() || 'ChatGPT / Codex is offline.' } };
      if (input.enabled && !service().isAvailable())
        return {
          status: 503,
          data: { error: 'Scheduled runs are unavailable because Windows sleep detection is not active.' },
        };
      if (input.enabled) {
        const models = await providerModels(provider);
        const model = models.find((entry) => entry.id === schedule?.model);
        if (
          !model ||
          (schedule.effort &&
            !model.raw?.supportedReasoningEfforts?.some((option) => option.reasoningEffort === schedule.effort))
        ) {
          return { status: 400, data: { error: 'The saved model or reasoning level is no longer available.' } };
        }
      }
      return { status: 200, data: service().toggleSchedule(input.id, input.enabled) };
    }
    if (pathname === '/schedules/pause-all' && method === 'POST') {
      const input = parseBody(bodyText);
      if (typeof input.paused !== 'boolean')
        return { status: 400, data: { error: 'Choose whether to pause all scheduled runs.' } };
      return { status: 200, data: { paused: await service().pauseAll(input.paused) } };
    }
    if (pathname === '/schedules/run' && method === 'POST') {
      if (!service().isAvailable())
        return {
          status: 503,
          data: { error: 'Scheduled runs are unavailable because Windows sleep detection is not active.' },
        };
      const input = parseBody(bodyText);
      return { status: 200, data: await service().runNow(input.id, input.requestId) };
    }
    if (pathname === '/schedules/history' && method === 'GET') {
      const id = searchParams.get('id');
      if (!id || !store().getSchedule(id)) return { status: 404, data: { error: 'Schedule history is unavailable.' } };
      const limitValue = Number(searchParams.get('limit'));
      const limit = Number.isInteger(limitValue) && limitValue >= 1 && limitValue <= 100 ? limitValue : 50;
      let cursor = null;
      const rawCursor = searchParams.get('cursor');
      if (rawCursor) {
        try {
          const value = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8'));
          if (typeof value.claimedAt === 'string' && typeof value.id === 'string') cursor = value;
        } catch {
          return { status: 400, data: { error: 'History cursor is invalid. Refresh the list and try again.' } };
        }
      }
      const page = store().getScheduleHistory(id, { cursor, limit: limit + 1 });
      const history = page.slice(0, limit);
      const last = history.at(-1);
      const nextCursor =
        page.length > limit && last
          ? Buffer.from(JSON.stringify({ claimedAt: last.claimedAt, id: last.id }), 'utf8').toString('base64url')
          : null;
      return { status: 200, data: { history, nextCursor } };
    }
    return null;
  }
  return { handle };
}
