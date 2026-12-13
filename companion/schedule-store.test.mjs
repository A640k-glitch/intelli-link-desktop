import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { openStateStore } from './state-store.mjs';

function temporaryDatabase() {
  const directory = mkdtempSync(join(tmpdir(), 'intelli-link-schedules-'));
  return { directory, path: join(directory, 'state.sqlite') };
}

function createVersionOneFixture(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE chats (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, thread_id TEXT, session_id TEXT,
      name TEXT, source TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, data_json TEXT NOT NULL
    );
    CREATE TABLE companion_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO chats VALUES ('codex:thread-1','codex','thread-1',NULL,'Fixture','owned','idle',
      '2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z','{"threadId":"thread-1"}');
    INSERT INTO companion_state VALUES ('selected_chat_id','codex:thread-1');
    PRAGMA user_version = 1;
  `);
  db.close();
}

function definition(overrides = {}) {
  return {
    title: 'Nightly repository report',
    cwd: 'C:\\repos\\example',
    provider: 'codex',
    model: 'gpt-5-codex',
    effort: 'medium',
    task: 'Read the repository and report test failures.',
    policyVersion: 'codex-read-only-v1',
    cadenceKind: 'daily',
    timeOfDay: '08:00',
    daysOfWeek: [],
    timezone: 'Africa/Johannesburg',
    nextRunAt: '2026-11-27T06:00:00.000Z',
    ...overrides,
  };
}

test('version-one chat and settings survive migration while schedules start disabled', () => {
  const temp = temporaryDatabase();
  try {
    createVersionOneFixture(temp.path);
    const store = openStateStore(temp.path);
    try {
      assert.equal(store.list()[0].chat.threadId, 'thread-1');
      assert.equal(store.selectedChatId(), 'codex:thread-1');
      assert.ok(readdirSync(temp.directory).some((name) => name.endsWith('.bak')));

      const created = store.createSchedule(definition());
      assert.equal(created.enabled, false);
      assert.equal(created.provider, 'codex');
      assert.equal(store.getSchedule(created.id).nextRunAt, '2026-11-27T06:00:00.000Z');
    } finally {
      store.close();
    }
    const reopened = openStateStore(temp.path);
    try {
      assert.equal(reopened.listSchedules()[0].enabled, false);
      assert.equal(reopened.listSchedules()[0].task, 'Read the repository and report test failures.');
      assert.equal(reopened.list()[0].chat.threadId, 'thread-1');
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(temp.directory, { recursive: true, force: true });
  }
});

test('schedule definitions can be edited, paused, resumed and archived without losing history', () => {
  const temp = temporaryDatabase();
  try {
    let store = openStateStore(temp.path);
    try {
      const created = store.createSchedule(definition());
      store.setScheduleEnabled(created.id, true, new Date(Date.now() + 86_400_000).toISOString());
      store.updateSchedule(created.id, { title: 'Updated report', task: 'Read tests and summarize.' });
      store.recordScheduleRun({
        id: 'occurrence-1',
        scheduleId: created.id,
        occurrenceKey: '2026-11-27T06:00:00.000Z',
        dueAt: '2026-11-27T06:00:00.000Z',
        idempotencyKey: 'schedule-1:2026-11-27T06:00:00.000Z',
        trigger: 'schedule',
        state: 'completed',
        definitionSnapshot: definition(),
        summary: 'All tests passed.',
      });
      store.setScheduleEnabled(created.id, false, null);
      store.archiveSchedule(created.id);
      assert.equal(store.getSchedule(created.id).archivedAt !== null, true);
      assert.equal(store.getSchedule(created.id).enabled, false);
      assert.equal(store.getScheduleHistory(created.id)[0].summary, 'All tests passed.');
      assert.equal(store.getScheduleHistory(created.id)[0].definitionSnapshot.title, 'Nightly repository report');
    } finally {
      store.close();
    }
    store = openStateStore(temp.path);
    try {
      assert.equal(
        store.getScheduleHistory(store.listSchedules({ includeArchived: true })[0].id)[0].summary,
        'All tests passed.',
      );
    } finally {
      store.close();
    }
  } finally {
    rmSync(temp.directory, { recursive: true, force: true });
  }
});

test('schedule persistence rejects invalid schedules and duplicate occurrences', () => {
  const temp = temporaryDatabase();
  try {
    const store = openStateStore(temp.path);
    try {
      assert.throws(
        () => store.createSchedule(definition({ provider: 'unknown' })),
        /Codex, Claude, OpenCode, or Antigravity/,
      );
      const agy = store.createSchedule(definition({ provider: 'antigravity', model: 'antigravity/gemini-4-neon-low' }));
      assert.equal(agy.provider, 'antigravity');
      const created = store.createSchedule(definition());
      const occurrence = {
        id: 'occurrence-1',
        scheduleId: created.id,
        occurrenceKey: '2026-11-27T06:00:00.000Z',
        dueAt: '2026-11-27T06:00:00.000Z',
        idempotencyKey: 'schedule-1:2026-11-27T06:00:00.000Z',
        trigger: 'schedule',
        state: 'skipped',
        definitionSnapshot: definition(),
        summary: null,
      };
      store.recordScheduleRun(occurrence);
      assert.throws(() => store.recordScheduleRun({ ...occurrence, id: 'occurrence-2' }));
      assert.equal(store.getScheduleHistory(created.id).length, 1);
    } finally {
      store.close();
    }
  } finally {
    rmSync(temp.directory, { recursive: true, force: true });
  }
});
