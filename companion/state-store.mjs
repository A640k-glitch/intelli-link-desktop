import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { forStorage } from './chat-retention.mjs';
import { recoverRelayTeam } from './team-relay.mjs';

const schemaVersion = 4;
const interruptedMessage = 'The companion restarted while this chat was active. Resume it to continue.';

function backupDatabase(db, path) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${path}.${stamp}-${randomUUID()}.bak`;
  const escapedPath = backupPath.replaceAll("'", "''");
  db.exec(`VACUUM INTO '${escapedPath}'`);
}

function canonicalId(chat) {
  if (chat.provider && chat.threadId) {
    chat.canonicalId = `${chat.provider}:${chat.threadId}`;
    return chat.canonicalId;
  }
  chat.canonicalId ||= `draft:${randomUUID()}`;
  return chat.canonicalId;
}

function rowFromChat(chat, source, name = null) {
  const now = new Date().toISOString();
  return {
    id: canonicalId(chat),
    provider: chat.provider || 'local',
    threadId: chat.threadId || null,
    sessionId: chat.sessionId || null,
    name,
    source,
    state: chat.state || 'idle',
    createdAt: chat.createdAt || now,
    updatedAt: chat.updatedAt || now,
    data: JSON.stringify(forStorage(chat)),
  };
}

export function openStateStore(path) {
  mkdirSync(dirname(path), { recursive: true });
  const existed = existsSync(path);
  const db = new DatabaseSync(path);
  // The desktop app, a browser preview and tests can each run a companion on
  // the same database; wait for a short lock instead of failing at startup.
  db.exec('PRAGMA busy_timeout = 5000');
  const version = Number(db.prepare('PRAGMA user_version').get().user_version);
  const hasData =
    existed && Number(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE type = 'table'").get().count) > 0;
  let backupCreated = false;
  if (version < schemaVersion && hasData) {
    backupDatabase(db, path);
    backupCreated = true;
  }

  const journalMode = String(db.prepare('PRAGMA journal_mode').get().journal_mode).toLowerCase();
  if (journalMode !== 'wal') {
    if (hasData && !backupCreated) backupDatabase(db, path);
    db.exec('PRAGMA journal_mode = WAL');
  }
  db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;');

  if (version < 1) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        thread_id TEXT,
        session_id TEXT,
        name TEXT,
        source TEXT NOT NULL CHECK (source IN ('owned', 'imported')),
        state TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        data_json TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS chats_provider_thread
        ON chats(provider, thread_id) WHERE thread_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS companion_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      PRAGMA user_version = 1;
      COMMIT;
    `);
  }

  if (version < 2) {
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        cwd TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        effort TEXT,
        task TEXT NOT NULL,
        policy_version TEXT NOT NULL,
        cadence_kind TEXT NOT NULL CHECK (cadence_kind IN ('daily', 'weekly')),
        time_of_day TEXT NOT NULL,
        days_of_week TEXT NOT NULL,
        timezone TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        next_run_at TEXT,
        last_run_at TEXT,
        last_run_id TEXT,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        archived_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schedule_runs (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL REFERENCES schedules(id),
        occurrence_key TEXT NOT NULL,
        due_at TEXT NOT NULL,
        run_id TEXT,
        idempotency_key TEXT NOT NULL UNIQUE,
        trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
        state TEXT NOT NULL,
        claimed_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        summary TEXT,
        error TEXT,
        definition_json TEXT NOT NULL,
        UNIQUE(schedule_id, occurrence_key)
      );
      CREATE INDEX IF NOT EXISTS schedule_runs_history
        ON schedule_runs(schedule_id, claimed_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS companion_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      PRAGMA user_version = 2;
      COMMIT;
    `);
  }

  if (version < 3) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE schedule_runs ADD COLUMN local_day TEXT;
      ALTER TABLE schedule_runs ADD COLUMN global_day TEXT;
      ALTER TABLE schedule_runs ADD COLUMN provider_thread_id TEXT;
      CREATE INDEX IF NOT EXISTS schedule_runs_local_cap ON schedule_runs(schedule_id, local_day, state);
      CREATE INDEX IF NOT EXISTS schedule_runs_global_cap ON schedule_runs(global_day, state);
      PRAGMA user_version = 3;
      COMMIT;
    `);
  }

  if (version < 4 && hasData) {
    // Message bodies the providers already keep are dropped once (the backup above keeps the old copy),
    // then the file is compacted.
    let compact = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      // Another companion may have completed the migration while this one waited for the lock.
      if (db.prepare('PRAGMA user_version').get().user_version < 4) {
        const rows = db.prepare('SELECT id, state, data_json FROM chats').all();
        const update = db.prepare('UPDATE chats SET data_json = ? WHERE id = ?');
        for (const row of rows) {
          let chat;
          try {
            chat = JSON.parse(row.data_json);
          } catch {
            continue;
          }
          const original = { ...chat, state: chat.state || row.state };
          const stored = forStorage(original);
          if (stored !== original) {
            update.run(JSON.stringify(stored), row.id);
            compact = true;
          }
        }
        if (compact) db.exec("INSERT OR REPLACE INTO companion_state VALUES ('chat_history_compaction_pending', '1')");
        db.exec('PRAGMA user_version = 4');
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } else if (version < 4) {
    db.exec('PRAGMA user_version = 4');
  }
  const compactionPending = db.prepare("SELECT 1 FROM companion_state WHERE key = 'chat_history_compaction_pending'");
  if (compactionPending.get()) {
    db.exec('VACUUM');
    db.exec("DELETE FROM companion_state WHERE key = 'chat_history_compaction_pending'");
  }

  const upsert = db.prepare(`
    INSERT INTO chats (id, provider, thread_id, session_id, name, source, state, created_at, updated_at, data_json)
    VALUES ($id, $provider, $threadId, $sessionId, $name, $source, $state, $createdAt, $updatedAt, $data)
    ON CONFLICT(id) DO UPDATE SET
      provider = excluded.provider,
      thread_id = excluded.thread_id,
      session_id = excluded.session_id,
      name = excluded.name,
      source = excluded.source,
      state = excluded.state,
      updated_at = excluded.updated_at,
      data_json = excluded.data_json
  `);
  // Listing never needs message bodies (they can be megabytes), so SQLite drops them before they are parsed.
  const selectAll = db.prepare(
    "SELECT id, provider, thread_id, session_id, name, source, state, created_at, updated_at, json_remove(data_json, '$.messages') AS data_json FROM chats ORDER BY updated_at DESC",
  );
  const selectOwned = db.prepare("SELECT data_json FROM chats WHERE source = 'owned' ORDER BY updated_at DESC");
  const selectImportedThread = db.prepare("SELECT name, data_json FROM chats WHERE id = ? AND source = 'imported'");
  const selectRecoverable = db.prepare(
    "SELECT source, name, data_json FROM chats WHERE lower(state) IN ('starting', 'working', 'responding', 'running')",
  );
  const selectChat = db.prepare('SELECT data_json FROM chats WHERE id = ?');
  const selectOwnedThread = db.prepare("SELECT 1 FROM chats WHERE source = 'owned' AND provider = ? AND thread_id = ?");
  const selectUnconfirmedImports = db.prepare(
    "SELECT name, data_json FROM chats WHERE source = 'imported' AND provider = ? AND lower(state) IN ('starting', 'working', 'responding', 'running', 'interrupted')",
  );
  const getState = db.prepare('SELECT value FROM companion_state WHERE key = ?');
  const setState = db.prepare(
    'INSERT INTO companion_state(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );

  const scheduleSelect = `SELECT id, title, cwd, provider, model, effort, task, policy_version,
    cadence_kind, time_of_day, days_of_week, timezone, enabled, next_run_at, last_run_at,
    last_run_id, consecutive_failures, archived_at, created_at, updated_at FROM schedules`;

  function scheduleFromRow(row) {
    return row
      ? {
          id: row.id,
          title: row.title,
          cwd: row.cwd,
          provider: row.provider,
          model: row.model,
          effort: row.effort,
          task: row.task,
          policyVersion: row.policy_version,
          cadenceKind: row.cadence_kind,
          timeOfDay: row.time_of_day,
          daysOfWeek: JSON.parse(row.days_of_week),
          timezone: row.timezone,
          enabled: row.enabled === 1,
          nextRunAt: row.next_run_at,
          lastRunAt: row.last_run_at,
          lastRunId: row.last_run_id,
          consecutiveFailures: row.consecutive_failures,
          archivedAt: row.archived_at,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
      : null;
  }

  const SCHEDULE_PROVIDERS = new Set(['codex', 'claude', 'opencode', 'antigravity']);
  function validatedSchedule(input) {
    const provider =
      typeof input?.provider === 'string' && input.provider.trim() ? input.provider.trim().toLowerCase() : 'codex';
    if (!SCHEDULE_PROVIDERS.has(provider))
      throw new Error('Choose ChatGPT / Codex, Claude, OpenCode, or Antigravity for this schedule.');
    if (typeof input.cwd !== 'string' || !isAbsolute(input.cwd)) throw new Error('Choose an absolute project folder.');
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 120)
      throw new Error('Enter a schedule title under 120 characters.');
    if (typeof input.task !== 'string' || !input.task.trim() || input.task.length > 20_000)
      throw new Error('Enter a task under 20 KB.');
    if (!['codex-read-only-v1', 'provider-read-only-v1'].includes(input.policyVersion))
      throw new Error('Choose the supported read-only schedule policy.');
    if (!['daily', 'weekly'].includes(input.cadenceKind)) throw new Error('Choose a daily or weekly cadence.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.timeOfDay || ''))
      throw new Error('Choose a valid local time in HH:MM format.');
    if (typeof input.timezone !== 'string') throw new Error('Choose a valid IANA time zone.');
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: input.timezone });
    } catch {
      throw new Error('Choose a valid IANA time zone.');
    }
    if (!Array.isArray(input.daysOfWeek ?? [])) throw new Error('Choose weekdays as a list.');
    const days = [...new Set(input.daysOfWeek || [])].sort((a, b) => a - b);
    if (
      days.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
      (input.cadenceKind === 'weekly' && !days.length) ||
      (input.cadenceKind === 'daily' && days.length)
    ) {
      throw new Error('Choose at least one valid weekday for a weekly schedule.');
    }
    if (input.nextRunAt != null && !Number.isFinite(Date.parse(input.nextRunAt)))
      throw new Error('Choose a valid next occurrence time.');
    return {
      title: input.title.trim(),
      cwd: resolve(input.cwd),
      provider,
      model: typeof input.model === 'string' ? input.model : null,
      effort: typeof input.effort === 'string' ? input.effort : null,
      task: input.task.trim(),
      policyVersion: input.policyVersion,
      cadenceKind: input.cadenceKind,
      timeOfDay: input.timeOfDay,
      daysOfWeek: days,
      timezone: input.timezone,
      nextRunAt:
        input.nextRunAt && Number.isFinite(Date.parse(input.nextRunAt))
          ? new Date(input.nextRunAt).toISOString()
          : null,
    };
  }

  function createSchedule(input) {
    const value = validatedSchedule(input);
    const id = randomUUID();
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO schedules
      (id,title,cwd,provider,model,effort,task,policy_version,cadence_kind,time_of_day,days_of_week,timezone,
       enabled,next_run_at,created_at,updated_at)
      VALUES ($id,$title,$cwd,$provider,$model,$effort,$task,$policyVersion,$cadenceKind,$timeOfDay,$daysOfWeek,$timezone,0,$nextRunAt,$now,$now)`).run(
      { ...value, id, daysOfWeek: JSON.stringify(value.daysOfWeek), now },
    );
    return getSchedule(id);
  }

  function getSchedule(id) {
    return scheduleFromRow(db.prepare(`${scheduleSelect} WHERE id = ?`).get(id));
  }

  function listSchedules({ includeArchived = false } = {}) {
    const archivedClause = includeArchived ? '' : ' WHERE archived_at IS NULL';
    return db
      .prepare(`${scheduleSelect}${archivedClause} ORDER BY enabled DESC, next_run_at, title`)
      .all()
      .map(scheduleFromRow);
  }

  function updateSchedule(id, patch) {
    const current = getSchedule(id);
    if (!current || current.archivedAt) throw new Error('Schedule is unavailable.');
    const value = validatedSchedule({ ...current, ...patch });
    const now = new Date().toISOString();
    db.prepare(`UPDATE schedules SET title=$title,cwd=$cwd,provider=$provider,model=$model,effort=$effort,
      task=$task,policy_version=$policyVersion,cadence_kind=$cadenceKind,time_of_day=$timeOfDay,
      days_of_week=$daysOfWeek,timezone=$timezone,next_run_at=$nextRunAt,updated_at=$now WHERE id=$id`).run({
      ...value,
      id,
      daysOfWeek: JSON.stringify(value.daysOfWeek),
      now,
    });
    return getSchedule(id);
  }

  function setScheduleEnabled(id, enabled, nextRunAt) {
    const current = getSchedule(id);
    if (!current || current.archivedAt) throw new Error('Schedule is unavailable.');
    if (typeof enabled !== 'boolean') throw new Error('Choose whether the schedule is enabled.');
    const next = enabled && Number.isFinite(Date.parse(nextRunAt)) ? new Date(nextRunAt).toISOString() : null;
    if (enabled && (!next || Date.parse(next) <= Date.now()))
      throw new Error('A future occurrence is required before enabling a schedule.');
    const now = new Date().toISOString();
    db.prepare('UPDATE schedules SET enabled=?, next_run_at=?, updated_at=? WHERE id=?').run(
      enabled ? 1 : 0,
      next,
      now,
      id,
    );
    return getSchedule(id);
  }

  function archiveSchedule(id) {
    const current = getSchedule(id);
    if (!current) throw new Error('Schedule is unavailable.');
    if (!current.archivedAt) {
      const now = new Date().toISOString();
      db.prepare('UPDATE schedules SET enabled=0,next_run_at=NULL,archived_at=?,updated_at=? WHERE id=?').run(
        now,
        now,
        id,
      );
    }
    return getSchedule(id);
  }

  function recordScheduleRun(input) {
    const schedule = getSchedule(input.scheduleId);
    if (!schedule) throw new Error('Schedule is unavailable.');
    if (
      typeof input.id !== 'string' ||
      !input.id ||
      typeof input.occurrenceKey !== 'string' ||
      !input.occurrenceKey ||
      typeof input.idempotencyKey !== 'string' ||
      !input.idempotencyKey
    )
      throw new Error('Occurrence identity is required.');
    if (!['schedule', 'manual'].includes(input.trigger)) throw new Error('Choose a valid occurrence trigger.');
    if (
      ![
        'blocked',
        'claimed',
        'completed',
        'failed',
        'interrupted',
        'missed',
        'running',
        'skipped',
        'uncertain',
      ].includes(input.state)
    ) {
      throw new Error('Choose a valid occurrence state.');
    }
    if (!Number.isFinite(Date.parse(input.dueAt))) throw new Error('Choose a valid occurrence time.');
    if (
      !input.definitionSnapshot ||
      typeof input.definitionSnapshot !== 'object' ||
      Array.isArray(input.definitionSnapshot)
    ) {
      throw new Error('An occurrence definition snapshot is required.');
    }
    const definitionJson = JSON.stringify(input.definitionSnapshot);
    if (Buffer.byteLength(definitionJson, 'utf8') > 30_000) throw new Error('The schedule snapshot is too large.');
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO schedule_runs
      (id,schedule_id,occurrence_key,due_at,run_id,idempotency_key,trigger,state,claimed_at,started_at,
       finished_at,summary,error,definition_json)
      VALUES ($id,$scheduleId,$occurrenceKey,$dueAt,$runId,$idempotencyKey,$trigger,$state,$claimedAt,$startedAt,
       $finishedAt,$summary,$error,$definitionJson)`).run({
      id: input.id,
      scheduleId: input.scheduleId,
      occurrenceKey: input.occurrenceKey,
      dueAt: input.dueAt,
      runId: input.runId || null,
      idempotencyKey: input.idempotencyKey,
      trigger: input.trigger,
      state: input.state,
      claimedAt: input.claimedAt || now,
      startedAt: input.startedAt || null,
      finishedAt: input.finishedAt || null,
      summary: typeof input.summary === 'string' ? input.summary.slice(0, 2_000) : null,
      error: typeof input.error === 'string' ? input.error.slice(0, 1_000) : null,
      definitionJson,
    });
    return getScheduleHistory(input.scheduleId, { limit: 1 })[0];
  }

  function getScheduleHistory(id, { cursor = null, limit = 50 } = {}) {
    const pageSize = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 50));
    const validCursor =
      cursor && typeof cursor === 'object' && typeof cursor.claimedAt === 'string' && typeof cursor.id === 'string';
    const oldCursor = typeof cursor === 'string';
    const cursorClause = validCursor
      ? ' AND (claimed_at < ? OR (claimed_at = ? AND id < ?))'
      : oldCursor
        ? ' AND claimed_at < ?'
        : '';
    const params = validCursor
      ? [id, cursor.claimedAt, cursor.claimedAt, cursor.id, pageSize]
      : oldCursor
        ? [id, cursor, pageSize]
        : [id, pageSize];
    return db
      .prepare(`SELECT id,schedule_id,occurrence_key,due_at,run_id,idempotency_key,trigger,state,
      claimed_at,started_at,finished_at,summary,error,definition_json,local_day,global_day,provider_thread_id FROM schedule_runs
      WHERE schedule_id = ?${cursorClause} ORDER BY claimed_at DESC,id DESC LIMIT ?`)
      .all(...params)
      .map(occurrenceFromRow);
  }

  function occurrenceFromRow(row) {
    return row
      ? {
          id: row.id,
          scheduleId: row.schedule_id,
          occurrenceKey: row.occurrence_key,
          dueAt: row.due_at,
          runId: row.run_id,
          idempotencyKey: row.idempotency_key,
          trigger: row.trigger,
          state: row.state,
          claimedAt: row.claimed_at,
          startedAt: row.started_at,
          finishedAt: row.finished_at,
          summary: row.summary,
          error: row.error,
          definitionSnapshot: JSON.parse(row.definition_json),
          localDay: row.local_day,
          globalDay: row.global_day,
          providerThreadId: row.provider_thread_id,
        }
      : null;
  }

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function occurrenceByIdempotency(idempotencyKey) {
    const row = db
      .prepare(`SELECT id,schedule_id,occurrence_key,due_at,run_id,idempotency_key,trigger,state,
      claimed_at,started_at,finished_at,summary,error,definition_json,local_day,global_day,provider_thread_id
      FROM schedule_runs WHERE idempotency_key=?`)
      .get(idempotencyKey);
    return occurrenceFromRow(row);
  }

  function occurrenceById(id) {
    const row = db
      .prepare(`SELECT id,schedule_id,occurrence_key,due_at,run_id,idempotency_key,trigger,state,
      claimed_at,started_at,finished_at,summary,error,definition_json,local_day,global_day,provider_thread_id
      FROM schedule_runs WHERE id=?`)
      .get(id);
    return occurrenceFromRow(row);
  }

  const chargedStates = "'claimed','running','completed','failed','interrupted','uncertain','blocked'";

  function activeScheduleOccurrence(scheduleId) {
    return Boolean(
      db
        .prepare(
          `SELECT 1 FROM schedule_runs WHERE schedule_id=? AND state IN ('claimed','running','uncertain') LIMIT 1`,
        )
        .get(scheduleId),
    );
  }

  function limitReason(scheduleId, localDay, globalDay) {
    if (activeScheduleOccurrence(scheduleId)) return 'This schedule already has an active or uncertain run.';
    const localCount = Number(
      db
        .prepare(
          `SELECT count(*) AS count FROM schedule_runs WHERE schedule_id=? AND local_day=? AND state IN (${chargedStates})`,
        )
        .get(scheduleId, localDay).count,
    );
    if (localCount >= 1) return 'The daily limit for this schedule has been reached.';
    const globalCount = Number(
      db
        .prepare(`SELECT count(*) AS count FROM schedule_runs WHERE global_day=? AND state IN (${chargedStates})`)
        .get(globalDay).count,
    );
    if (globalCount >= 3) return 'The daily limit of three scheduled runs has been reached.';
    return null;
  }

  function insertOccurrence(input, state, error = null) {
    const definitionJson = JSON.stringify(input.definitionSnapshot);
    if (Buffer.byteLength(definitionJson, 'utf8') > 30_000) throw new Error('The schedule snapshot is too large.');
    const now = input.claimedAt || new Date().toISOString();
    db.prepare(`INSERT INTO schedule_runs
      (id,schedule_id,occurrence_key,due_at,run_id,idempotency_key,trigger,state,claimed_at,started_at,
       finished_at,summary,error,definition_json,local_day,global_day,provider_thread_id)
      VALUES ($id,$scheduleId,$occurrenceKey,$dueAt,NULL,$idempotencyKey,$trigger,$state,$claimedAt,NULL,
       $finishedAt,NULL,$error,$definitionJson,$localDay,$globalDay,NULL)`).run({
      id: input.id || randomUUID(),
      scheduleId: input.scheduleId,
      occurrenceKey: input.occurrenceKey,
      dueAt: new Date(input.dueAt).toISOString(),
      idempotencyKey: input.idempotencyKey,
      trigger: input.trigger,
      state,
      claimedAt: now,
      finishedAt: state === 'claimed' ? null : now,
      error,
      definitionJson,
      localDay: input.localDay,
      globalDay: input.globalDay,
    });
    return occurrenceByIdempotency(input.idempotencyKey);
  }

  function setSchedulesPaused(paused) {
    if (typeof paused !== 'boolean') throw new Error('Choose whether all schedules are paused.');
    if (paused) setState.run('schedules_paused', '1');
    else db.prepare("DELETE FROM companion_state WHERE key='schedules_paused'").run();
    return paused;
  }

  function schedulesPaused() {
    return getState.get('schedules_paused')?.value === '1';
  }

  function dueSchedules(now) {
    return db
      .prepare(
        `${scheduleSelect} WHERE enabled=1 AND archived_at IS NULL AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at,id`,
      )
      .all(new Date(now).toISOString())
      .map(scheduleFromRow);
  }

  function skipMissedOccurrence(input) {
    return transaction(() => {
      const schedule = getSchedule(input.scheduleId);
      if (!schedule?.enabled || schedule.nextRunAt !== input.dueAt) return null;
      const occurrenceKey = `timed:${input.dueAt}`;
      const idempotencyKey = `schedule:${schedule.id}:${occurrenceKey}`;
      const prior = occurrenceByIdempotency(idempotencyKey);
      if (!prior)
        insertOccurrence(
          { ...input, occurrenceKey, idempotencyKey, trigger: 'schedule', definitionSnapshot: schedule },
          'missed',
          'The due time passed while scheduling was unavailable.',
        );
      db.prepare('UPDATE schedules SET next_run_at=?,updated_at=? WHERE id=?').run(
        input.nextRunAt,
        new Date().toISOString(),
        schedule.id,
      );
      return occurrenceByIdempotency(idempotencyKey);
    });
  }

  function claimTimedOccurrence(input) {
    return transaction(() => {
      const schedule = getSchedule(input.scheduleId);
      if (!schedule) throw new Error('Schedule is unavailable.');
      const occurrenceKey = `timed:${input.dueAt}`;
      const idempotencyKey = `schedule:${schedule.id}:${occurrenceKey}`;
      const prior = occurrenceByIdempotency(idempotencyKey);
      if (prior) return prior;
      if (
        !schedule.enabled ||
        schedule.archivedAt ||
        schedule.nextRunAt !== input.dueAt ||
        Date.parse(input.dueAt) > Date.parse(input.now)
      )
        return null;
      const reason = schedulesPaused()
        ? 'All scheduled runs are paused.'
        : limitReason(schedule.id, input.localDay, input.globalDay);
      const occurrence = insertOccurrence(
        {
          ...input,
          scheduleId: schedule.id,
          occurrenceKey,
          idempotencyKey,
          trigger: 'schedule',
          definitionSnapshot: schedule,
        },
        reason ? 'skipped' : 'claimed',
        reason,
      );
      db.prepare('UPDATE schedules SET next_run_at=?,updated_at=? WHERE id=?').run(
        input.nextRunAt,
        new Date().toISOString(),
        schedule.id,
      );
      return occurrence;
    });
  }

  function claimManualOccurrence(input) {
    return transaction(() => {
      const prior = occurrenceByIdempotency(input.idempotencyKey);
      if (prior) return prior;
      const schedule = getSchedule(input.scheduleId);
      if (!schedule || schedule.archivedAt) throw new Error('Schedule is unavailable.');
      const reason = schedulesPaused()
        ? 'All scheduled runs are paused.'
        : limitReason(schedule.id, input.localDay, input.globalDay);
      const occurrenceKey = `manual:${input.idempotencyKey}`;
      return insertOccurrence(
        {
          ...input,
          scheduleId: schedule.id,
          occurrenceKey,
          trigger: 'manual',
          definitionSnapshot: schedule,
        },
        reason ? 'skipped' : 'claimed',
        reason,
      );
    });
  }

  function updateScheduleRun(id, patch) {
    const current = db.prepare('SELECT schedule_id,state FROM schedule_runs WHERE id=?').get(id);
    if (!current) throw new Error('Scheduled occurrence is unavailable.');
    if (patch.runId !== undefined || patch.providerThreadId !== undefined) {
      db.prepare(`UPDATE schedule_runs SET run_id=COALESCE(?,run_id),provider_thread_id=COALESCE(?,provider_thread_id),
        state=CASE WHEN state='claimed' THEN 'running' ELSE state END,started_at=COALESCE(started_at,?) WHERE id=?`).run(
        patch.runId || null,
        patch.providerThreadId || null,
        new Date().toISOString(),
        id,
      );
    }
    if (patch.state && patch.state !== 'running') return finishScheduleRun(id, patch);
    return occurrenceById(id);
  }

  function finishScheduleRun(id, result) {
    return transaction(() => {
      const row = db.prepare('SELECT schedule_id,state,run_id FROM schedule_runs WHERE id=?').get(id);
      if (!row) throw new Error('Scheduled occurrence is unavailable.');
      if (['completed', 'failed', 'blocked', 'interrupted', 'uncertain', 'skipped', 'missed'].includes(row.state)) {
        return occurrenceById(id);
      }
      const state = result.state;
      if (!['completed', 'failed', 'blocked', 'interrupted', 'uncertain', 'skipped', 'missed'].includes(state))
        throw new Error('Choose a final occurrence state.');
      const summary = typeof result.summary === 'string' ? result.summary.slice(0, 2_000) : null;
      const error = typeof result.error === 'string' ? result.error.slice(0, 1_000) : null;
      const lastRunId = row.run_id || id;
      db.prepare('UPDATE schedule_runs SET state=?,finished_at=?,summary=?,error=? WHERE id=?').run(
        state,
        new Date().toISOString(),
        summary,
        error,
        id,
      );
      if (state === 'completed') {
        db.prepare(
          'UPDATE schedules SET consecutive_failures=0,last_run_at=?,last_run_id=?,updated_at=? WHERE id=?',
        ).run(new Date().toISOString(), lastRunId, new Date().toISOString(), row.schedule_id);
      } else if (state === 'failed' || state === 'blocked') {
        db.prepare(`UPDATE schedules SET consecutive_failures=consecutive_failures+1,last_run_at=?,last_run_id=?,
          enabled=CASE WHEN consecutive_failures+1>=2 THEN 0 ELSE enabled END,
          next_run_at=CASE WHEN consecutive_failures+1>=2 THEN NULL ELSE next_run_at END,updated_at=? WHERE id=?`).run(
          new Date().toISOString(),
          lastRunId,
          new Date().toISOString(),
          row.schedule_id,
        );
      } else {
        db.prepare('UPDATE schedules SET last_run_at=?,last_run_id=?,updated_at=? WHERE id=?').run(
          new Date().toISOString(),
          lastRunId,
          new Date().toISOString(),
          row.schedule_id,
        );
      }
      return occurrenceById(id);
    });
  }

  function recoverActiveScheduleRuns() {
    return transaction(() => {
      const rows = db
        .prepare("SELECT id,schedule_id,run_id FROM schedule_runs WHERE state IN ('claimed','running')")
        .all();
      for (const row of rows) {
        const state = row.run_id ? 'interrupted' : 'uncertain';
        db.prepare('UPDATE schedule_runs SET state=?,finished_at=?,error=? WHERE id=?').run(
          state,
          new Date().toISOString(),
          row.run_id
            ? 'The companion restarted while this run was active.'
            : 'The companion restarted before the provider run was acknowledged; dispatch is uncertain.',
          row.id,
        );
        db.prepare(
          "UPDATE schedules SET enabled=CASE WHEN ?='uncertain' THEN 0 ELSE enabled END,next_run_at=CASE WHEN ?='uncertain' THEN NULL ELSE next_run_at END,updated_at=? WHERE id=?",
        ).run(state, state, new Date().toISOString(), row.schedule_id);
      }
      return rows.length;
    });
  }

  function save(chat, source = 'owned', name = null) {
    const previousId = chat.canonicalId;
    const row = rowFromChat(chat, source, name);
    if (previousId && previousId !== row.id && previousId.startsWith('draft:')) {
      db.prepare('DELETE FROM chats WHERE id = ?').run(previousId);
    }
    upsert.run(row);
    return row.id;
  }

  // The row an imported thread should have, or null when it is owned or already stored unchanged.
  function importedRow(thread) {
    const provider = String(thread.provider || 'codex').toLowerCase();
    if (selectOwnedThread.get(provider, thread.id)) return null;
    const previous = selectImportedThread.get(`${provider}:${thread.id}`);
    let previousChat = null;
    try {
      previousChat = previous ? JSON.parse(previous.data_json) : null;
    } catch {
      /* Treat unreadable cached state as absent. */
    }
    const incomingCwd = typeof thread.cwd === 'string' && isAbsolute(thread.cwd) ? resolve(thread.cwd) : null;
    const cachedCwd =
      typeof previousChat?.cwd === 'string' && isAbsolute(previousChat.cwd) ? resolve(previousChat.cwd) : null;
    const now = new Date().toISOString();
    const observedState = String(
      thread.localObservedState || thread.status?.type || thread.status || thread.state || '',
    ).toLowerCase();
    const chat = {
      canonicalId: `${provider}:${thread.id}`,
      provider,
      threadId: thread.id,
      sessionId: thread.sessionId || null,
      model: thread.model || null,
      cwd: incomingCwd || cachedCwd,
      state: ['active', 'working', 'running', 'inprogress', 'in_progress'].includes(observedState) ? 'working' : 'idle',
      messages: [],
      usage: null,
      error: null,
      createdAt: thread.createdAt || previousChat?.createdAt || now,
      updatedAt: thread.updatedAt || previousChat?.updatedAt || now,
    };
    const row = rowFromChat(chat, 'imported', thread.name || null);
    if (previous && previous.name === row.name && previous.data_json === row.data) return null;
    return row;
  }

  // Returns whether the row was written; an unchanged thread is left alone.
  function saveImportedThread(thread) {
    const row = importedRow(thread);
    if (row) upsert.run(row);
    return Boolean(row);
  }

  // A whole list refresh: rows are compared first, and only changed ones are written, in one
  // transaction, so a refresh with nothing new takes no write lock. Returns the rows written.
  function saveImportedThreads(threads) {
    const rows = threads.map((thread) => importedRow(thread)).filter(Boolean);
    if (rows.length) {
      transaction(() => {
        for (const row of rows) upsert.run(row);
      });
    }
    return rows.length;
  }

  // One stored chat whole, messages included; null when there is none.
  function getChat(id) {
    const row = selectChat.get(id);
    return row ? JSON.parse(row.data_json) : null;
  }

  // Used only when a provider transcript is missing or its bounded reader cannot return the full history.
  function getChatFromBackup(id) {
    const directory = dirname(path);
    const prefix = `${basename(path)}.`;
    const names = readdirSync(directory)
      .filter((name) => name.startsWith(prefix) && name.endsWith('.bak'))
      .sort()
      .reverse();
    for (const name of names) {
      let backup;
      try {
        backup = new DatabaseSync(join(directory, name), { readOnly: true });
        const row = backup.prepare("SELECT data_json FROM chats WHERE id = ? AND source = 'owned'").get(id);
        const stored = row && JSON.parse(row.data_json);
        if (stored?.messages?.length) return stored;
      } catch {
        // An older backup may use a different schema or be unreadable.
      } finally {
        backup?.close();
      }
    }
    return null;
  }

  function list() {
    return selectAll.all().map((row) => ({
      id: row.id,
      provider: row.provider,
      threadId: row.thread_id,
      sessionId: row.session_id,
      name: row.name,
      source: row.source,
      state: row.state,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      chat: JSON.parse(row.data_json),
    }));
  }

  function restoreOwnedChats() {
    for (const row of selectRecoverable.all()) {
      const chat = JSON.parse(row.data_json);
      // OpenCode keeps the conversation in its own background service, so a
      // companion restart does not interrupt it. Reattach on startup instead
      // of showing a false "restart interrupted this chat" state.
      if (chat.provider === 'codex' && (chat.providerHistory || row.source === 'imported') && !chat.turnId) {
        // A provider-owned turn survives our restart. Reconcile on the next read.
        chat.state = 'unknown';
        chat.error = null;
      } else if (chat.provider === 'opencode') {
        chat.state = 'idle';
        chat.error = null;
      } else {
        chat.state = 'interrupted';
        chat.error = interruptedMessage;
      }
      chat.updatedAt = new Date().toISOString();
      save(chat, row.source, row.name);
    }
    const chats = selectOwned.all().map((row) => JSON.parse(row.data_json));
    const children = new Map(chats.filter((chat) => chat.runId).map((chat) => [chat.runId, chat]));
    for (const chat of chats) {
      // A lead can already be idle while its children are still running.
      if (recoverRelayTeam(chat, children)) save(chat);
    }
    return chats;
  }

  function markUnlistedImports(provider, presentThreadIds) {
    for (const row of selectUnconfirmedImports.all(provider)) {
      const chat = JSON.parse(row.data_json);
      if (presentThreadIds.has(chat.threadId)) continue;
      chat.state = 'unknown';
      chat.error = 'This thread was omitted from the provider listing; its activity state is unknown.';
      chat.updatedAt = new Date().toISOString();
      save(chat, 'imported', row.name);
    }
  }

  return {
    save,
    saveImportedThread,
    saveImportedThreads,
    getChat,
    getChatFromBackup,
    list,
    createSchedule,
    getSchedule,
    listSchedules,
    updateSchedule,
    setScheduleEnabled,
    archiveSchedule,
    recordScheduleRun,
    getScheduleHistory,
    getScheduleOccurrenceByIdempotency: occurrenceByIdempotency,
    setSchedulesPaused,
    schedulesPaused,
    hasActiveScheduleOccurrence: activeScheduleOccurrence,
    dueSchedules,
    skipMissedOccurrence,
    claimTimedOccurrence,
    claimManualOccurrence,
    updateScheduleRun,
    finishScheduleRun,
    recoverActiveScheduleRuns,
    findThread(id, provider = null) {
      const row = db
        .prepare(`SELECT data_json FROM chats WHERE (thread_id = ? OR session_id = ?)
        AND (? IS NULL OR provider = ?) ORDER BY (source = 'owned') DESC LIMIT 1`)
        .get(id, id, provider || null, provider || null);
      return row ? JSON.parse(row.data_json) : null;
    },
    restoreOwnedChats,
    markUnlistedImports,
    workspaceRoots() {
      try {
        return JSON.parse(getState.get('workspace_roots')?.value || '[]');
      } catch {
        return [];
      }
    },
    rememberWorkspaceRoot(path) {
      transaction(() => {
        const roots = this.workspaceRoots().filter((root) => root !== path);
        setState.run('workspace_roots', JSON.stringify([path, ...roots].slice(0, 120)));
      });
    },
    selectedChatId() {
      const value = getState.get('selected_chat_id')?.value;
      return value || null;
    },
    setSelectedChatId(id) {
      if (id) setState.run('selected_chat_id', id);
      else db.prepare("DELETE FROM companion_state WHERE key = 'selected_chat_id'").run();
    },
    agentRuns() {
      try {
        return JSON.parse(getState.get('agent_runs')?.value || '[]');
      } catch {
        return [];
      }
    },
    saveAgentRuns(runs) {
      setState.run('agent_runs', JSON.stringify(Array.isArray(runs) ? runs.slice(0, 40) : []));
    },
    reviewHistory(runId) {
      return JSON.parse(getState.get(`review.v1:${runId}`)?.value || '[]');
    },
    recordReview(runId, entry) {
      return transaction(() => {
        const history = [entry, ...this.reviewHistory(runId)].slice(0, 100);
        setState.run(`review.v1:${runId}`, JSON.stringify(history));
        return history;
      });
    },
    close() {
      db.close();
    },
  };
}

export { canonicalId };
