import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { openStateStore } from './state-store.mjs';
import { createScheduleService } from './schedule-service.mjs';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'intelli-link-scheduler-'));
  const path = join(directory, 'state.sqlite');
  const store = openStateStore(path);
  return { directory, path, store, close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

function createService(options) { return createScheduleService({ policyVerified: true, ...options }); }

function createEnabled(store, nextRunAt = new Date(Date.now() + 60_000).toISOString()) {
  const timeOfDay = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Johannesburg', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(nextRunAt));
  const schedule = store.createSchedule({
    title: 'Daily report', cwd: process.cwd(), provider: 'codex', model: 'gpt-5-codex', effort: 'medium',
    task: 'Read the repository and summarize tests.', policyVersion: 'codex-read-only-v1',
    cadenceKind: 'daily', timeOfDay, daysOfWeek: [], timezone: 'Africa/Johannesburg',
    nextRunAt,
  });
  store.setScheduleEnabled(schedule.id, true, nextRunAt);
  return store.getSchedule(schedule.id);
}

test('startup records an elapsed occurrence as missed and advances without dispatch', async () => {
  const temp = fixture();
  const dueAt = new Date(Date.now() + 60_000);
  let dispatches = 0;
  try {
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const service = createService({
      store: temp.store,
      now: () => new Date(dueAt.getTime() + 60 * 60_000),
      dispatch: async () => { dispatches += 1; return { id: 'unexpected' }; },
    });
    await service.start();
    assert.equal(dispatches, 0);
    assert.equal(temp.store.getScheduleHistory(schedule.id)[0].state, 'missed');
    const nextExpected = new Date(Math.floor(dueAt.getTime() / 60_000) * 60_000 + 24 * 60 * 60_000).toISOString();
    assert.equal(temp.store.getSchedule(schedule.id).nextRunAt, nextExpected);
    service.stop();
  } finally { temp.close(); }
});

test('unverified installed read-only policy blocks schedule creation, enablement, and Run now', async () => {
  const temp = fixture();
  try {
    const schedule = createEnabled(temp.store);
    const service = createScheduleService({ store: temp.store, dispatch: async () => ({ id: 'should-not-run' }) });
    assert.equal(service.isAvailable(), false);
    service.setAvailable(true);
    assert.equal(service.isAvailable(), false);
    assert.throws(() => service.createSchedule({}), /sandbox passes disposable-repository verification/);
    assert.throws(() => service.toggleSchedule(schedule.id, true), /read-only sandbox verification/);
    await assert.rejects(service.runNow(schedule.id, 'gate-test'), /read-only sandbox verification/);
    await service.stop();
  } finally { temp.close(); }
});

test('competing timer ticks claim and dispatch one timed occurrence once', async () => {
  const temp = fixture();
  const dueAt = new Date(Date.now() + 60_000);
  let dispatches = 0;
  try {
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const service = createService({
      store: temp.store,
      now: () => new Date(dueAt.getTime() + 20_000),
      dispatch: async () => { dispatches += 1; return { id: 'run-1', state: 'working' }; },
    });
    await Promise.all([service.tick(), service.tick()]);
    assert.equal(dispatches, 1);
    assert.equal(temp.store.getScheduleHistory(schedule.id).length, 1);
    assert.equal(temp.store.getScheduleHistory(schedule.id)[0].state, 'running');
    service.stop();
  } finally { temp.close(); }
});

test('two companion scheduler instances cannot claim the same SQLite occurrence', async () => {
  const temp = fixture();
  const dueAt = new Date(Date.now() + 60_000);
  let dispatches = 0;
  const secondStore = openStateStore(temp.path);
  try {
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const options = {
      now: () => new Date(dueAt.getTime() + 20_000),
      dispatch: async () => { dispatches += 1; return { id: `run-${dispatches}`, state: 'working' }; },
    };
    const first = createService({ store: temp.store, ...options });
    const second = createService({ store: secondStore, ...options });
    await Promise.all([first.tick(), second.tick()]);
    assert.equal(dispatches, 1);
    assert.equal(temp.store.getScheduleHistory(schedule.id).length, 1);
    first.stop();
    second.stop();
  } finally { secondStore.close(); temp.close(); }
});

test('terminal run results are summarized and remain readable after live-run eviction', async () => {
  const temp = fixture();
  const dueAt = new Date(Date.now() + 60_000);
  const run = { id: 'durable-run', threadId: 'provider-thread', state: 'working', answer: '', commands: [{ output: 'private transcript' }] };
  try {
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const service = createService({
      store: temp.store,
      now: () => new Date(dueAt.getTime() + 20_000),
      dispatch: async () => run,
      getRun: () => run,
    });
    await service.tick();
    run.state = 'completed';
    run.answer = 'Report ready; token=secret-value';
    await service.refresh();
    const history = temp.store.getScheduleHistory(schedule.id);
    assert.equal(history[0].state, 'completed');
    assert.match(history[0].summary, /token=\[redacted\]/);
    assert.doesNotMatch(history[0].summary, /private transcript|secret-value/);
    service.stop();
  } finally { temp.close(); }
});

test('Run now retries are idempotent and do not change the timed occurrence', async () => {
  const temp = fixture();
  let dispatches = 0;
  try {
    const nextRunAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const schedule = createEnabled(temp.store, nextRunAt);
    const service = createService({
      store: temp.store,
      now: () => new Date(),
      dispatch: async () => { dispatches += 1; return { id: 'manual-run', state: 'working' }; },
    });
    const first = await service.runNow(schedule.id, 'request-1');
    const retry = await service.runNow(schedule.id, 'request-1');
    assert.equal(dispatches, 1);
    assert.equal(retry.occurrence.id, first.occurrence.id);
    assert.equal(temp.store.getSchedule(schedule.id).nextRunAt, nextRunAt);
    service.stop();
  } finally { temp.close(); }
});

test('daily per-schedule and global dispatch caps return durable skipped outcomes', async () => {
  const temp = fixture();
  let dispatches = 0;
  try {
    const schedules = Array.from({ length: 4 }, () => createEnabled(temp.store));
    const service = createService({
      store: temp.store,
      now: () => new Date(),
      dispatch: async () => { dispatches += 1; return { id: `run-${dispatches}`, state: 'completed', answer: 'Report ready.' }; },
    });
    for (let index = 0; index < 3; index += 1) await service.runNow(schedules[index].id, `first-${index}`);
    const cappedScheduleRun = await service.runNow(schedules[0].id, 'second-for-same-schedule');
    const cappedGlobalRun = await service.runNow(schedules[3].id, 'fourth-for-day');
    assert.equal(dispatches, 3);
    assert.match(cappedScheduleRun.occurrence.error, /daily limit for this schedule/);
    assert.match(cappedGlobalRun.occurrence.error, /limit of three/);
    service.stop();
  } finally { temp.close(); }
});

test('global pause blocks Run now and resume does not replay paused timed work', async () => {
  const temp = fixture();
  let dispatches = 0;
  try {
    const dueAt = new Date(Date.now() + 60_000);
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const service = createService({
      store: temp.store,
      now: () => new Date(dueAt.getTime() + 20_000),
      dispatch: async () => { dispatches += 1; return { id: `run-${dispatches}`, state: 'working' }; },
    });
    await service.pauseAll(true);
    const result = await service.runNow(schedule.id, 'while-paused');
    assert.equal(result.occurrence.state, 'skipped');
    await service.pauseAll(false);
    assert.equal(dispatches, 0);
    assert.equal(temp.store.getSchedule(schedule.id).nextRunAt, new Date(Math.floor(dueAt.getTime() / 60_000) * 60_000 + 24 * 60 * 60_000).toISOString());
    service.stop();
  } finally { temp.close(); }
});

test('a Windows resume signal skips elapsed work instead of running it after wake', async () => {
  const temp = fixture();
  const dueAt = new Date(Date.now() + 60_000);
  let instant = new Date(dueAt.getTime() - 10_000);
  let dispatches = 0;
  try {
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const service = createService({
      store: temp.store,
      now: () => instant,
      dispatch: async () => { dispatches += 1; return { id: 'should-not-run', state: 'working' }; },
    });
    service.suspend();
    instant = new Date(dueAt.getTime() + 20_000);
    await service.tick();
    assert.equal(dispatches, 0);
    await service.resume();
    assert.equal(dispatches, 0);
    assert.equal(temp.store.getScheduleHistory(schedule.id)[0].state, 'missed');
    service.stop();
  } finally { temp.close(); }
});

test('creation stays disabled until explicit enable and edits recalculate next time', () => {
  const temp = fixture();
  try {
    const service = createService({ store: temp.store, dispatch: async () => null });
    const schedule = service.createSchedule({
      title: 'Draft', cwd: process.cwd(), provider: 'codex', model: 'gpt-5-codex', effort: 'medium',
      task: 'Read tests.', policyVersion: 'codex-read-only-v1', cadenceKind: 'daily',
      timeOfDay: '08:00', daysOfWeek: [], timezone: 'Africa/Johannesburg',
    });
    assert.equal(schedule.enabled, false);
    assert.throws(() => service.createSchedule({ ...schedule, enabled: true }), /separate action/);
    const edited = service.updateSchedule(schedule.id, { title: 'Edited draft' });
    assert.equal(edited.enabled, false);
    assert.equal(edited.title, 'Edited draft');
    service.stop();
  } finally { temp.close(); }
});

test('a second consecutive failure pauses the schedule without automatic retry', async () => {
  const temp = fixture();
  let dispatches = 0;
  const dueAt = new Date(Date.now() + 60_000);
  let currentTime = new Date(dueAt.getTime() + 20_000);
  try {
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const service = createService({
      store: temp.store,
      now: () => currentTime,
      dispatch: async () => { dispatches += 1; throw new Error('provider offline'); },
    });
    await service.tick();
    currentTime = new Date(dueAt.getTime() + 24 * 60 * 60_000 + 20_000);
    await service.tick();
    assert.equal(dispatches, 2);
    assert.equal(temp.store.getSchedule(schedule.id).enabled, false);
    assert.equal(temp.store.getSchedule(schedule.id).consecutiveFailures, 2);
    service.stop();
  } finally { temp.close(); }
});

test('a claimed run without an acknowledged provider id becomes uncertain on restart', async () => {
  const temp = fixture();
  const dueAt = new Date(Date.now() + 60_000);
  try {
    const schedule = createEnabled(temp.store, dueAt.toISOString());
    const first = createService({
      store: temp.store,
      now: () => new Date(dueAt.getTime() + 20_000),
      dispatch: async () => new Promise(() => {}),
    });
    const pending = first.tick();
    await new Promise(resolve => setTimeout(resolve, 0));
    const restarted = createService({ store: temp.store, dispatch: async () => null });
    await restarted.start();
    assert.equal(temp.store.getScheduleHistory(schedule.id)[0].state, 'uncertain');
    assert.equal(temp.store.getSchedule(schedule.id).enabled, false);
    first.stop();
    restarted.stop();
    void pending;
  } finally { temp.close(); }
});
