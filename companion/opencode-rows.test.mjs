import assert from 'node:assert/strict';
import test from 'node:test';
import { completeRows, createRowCache, readRows } from './opencode-rows.mjs';

// A fake OpenCode server holding rows r1..rN (oldest to newest), served newest first like order=desc.
function server(count) {
  const rows = Array.from({ length: count }, (_, index) => ({ id: `r${index + 1}`, v: 1 }));
  const calls = [];
  async function fetchPage({ limit, cursor }) {
    calls.push({ limit, cursor });
    const newest = cursor ? Number(cursor) : rows.length;
    const page = rows.slice(Math.max(0, newest - limit), newest).reverse();
    const next = newest - limit > 0 ? String(newest - limit) : null;
    return { rows: page.map((row) => ({ ...row })), next };
  }
  return { rows, calls, fetchPage };
}
const ids = (rows) => rows.map((row) => row.id);

test('a first read returns every row, oldest first', async () => {
  const s = server(250);
  const { rows, complete } = await readRows(createRowCache(), 'a', s.fetchPage);
  assert.equal(complete, true);
  assert.deepEqual(
    ids(rows),
    s.rows.map((row) => row.id),
  );
});

test('a later read fetches only the newest rows and keeps the cached older ones', async () => {
  const s = server(250);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage);
  s.calls.length = 0;
  s.rows.push({ id: 'r251', v: 1 });
  const { rows } = await readRows(cache, 'a', s.fetchPage);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].limit < 100, true);
  assert.equal(rows.length, 251);
  assert.equal(rows.at(-1).id, 'r251');
});

test('a changed row inside the refreshed window replaces the cached copy', async () => {
  const s = server(120);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage);
  s.rows[119].v = 2;
  const { rows } = await readRows(cache, 'a', s.fetchPage);
  assert.equal(rows.at(-1).v, 2);
  assert.equal(rows.length, 120);
});

test('more new rows than one small page keeps paging until it meets the cache', async () => {
  const s = server(100);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage);
  for (let i = 101; i <= 170; i += 1) s.rows.push({ id: `r${i}`, v: 1 });
  const { rows } = await readRows(cache, 'a', s.fetchPage);
  assert.deepEqual(
    ids(rows),
    s.rows.map((row) => row.id),
  );
});

test('a cold read can stop early with the newest rows, and completeRows fills in the rest', async () => {
  const s = server(250);
  const cache = createRowCache();
  const first = await readRows(cache, 'a', s.fetchPage, { stopAfter: 40 });
  assert.equal(first.complete, false);
  assert.equal(first.rows.length >= 40 && first.rows.length < 250, true);
  assert.equal(first.rows.at(-1).id, 'r250');
  const done = await completeRows(cache, 'a', s.fetchPage);
  assert.equal(done.complete, true);
  assert.deepEqual(
    ids(done.rows),
    s.rows.map((row) => row.id),
  );
});

test('a read of a partial cache keeps the unread older part pending', async () => {
  const s = server(250);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage, { stopAfter: 40 });
  s.rows.push({ id: 'r251', v: 1 });
  const mid = await readRows(cache, 'a', s.fetchPage, { stopAfter: 40 });
  assert.equal(mid.complete, false);
  assert.equal(mid.rows.at(-1).id, 'r251');
  const done = await completeRows(cache, 'a', s.fetchPage);
  assert.deepEqual(
    ids(done.rows),
    s.rows.map((row) => row.id),
  );
});

test('a cache older than the full-refresh age is read again from scratch', async () => {
  const s = server(150);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage, { now: 0 });
  s.rows.splice(10, 1);
  const { rows } = await readRows(cache, 'a', s.fetchPage, { now: 10 * 60_000 });
  assert.deepEqual(
    ids(rows),
    s.rows.map((row) => row.id),
  );
});

test('a repeating cursor or an endless server cannot loop forever', async () => {
  const fetchPage = async () => ({ rows: [{ id: `x${Math.random()}` }], next: 'same' });
  const { rows } = await readRows(createRowCache(), 'a', fetchPage);
  assert.equal(rows.length <= 2, true);
});

test('forget drops a session so the next read starts over', async () => {
  const s = server(150);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage);
  cache.delete('a');
  s.calls.length = 0;
  await readRows(cache, 'a', s.fetchPage);
  assert.equal(s.calls[0].limit, 100);
});

test('a very long session is read up to a cap, newest rows kept, and flagged as cut', async () => {
  const s = server(260);
  const { rows, truncated } = await readRows(createRowCache(), 'a', s.fetchPage, { maxRows: 120 });
  assert.equal(truncated, true);
  assert.equal(rows.length >= 120 && rows.length < 260, true);
  assert.equal(rows.at(-1).id, 'r260');
  const whole = await readRows(createRowCache(), 'b', s.fetchPage);
  assert.equal(whole.truncated, false);
});

test('only the most recently read sessions stay cached', async () => {
  const s = server(5);
  const cache = createRowCache();
  for (let i = 0; i < 12; i += 1) await readRows(cache, `s${i}`, s.fetchPage);
  assert.equal(cache.size, 8);
  assert.equal(cache.has('s0'), false);
  assert.equal(cache.has('s11'), true);
});

test('a refresh after a quick open stops at the cached window instead of reading the whole session', async () => {
  const s = server(3000);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage, { stopAfter: 40 });
  for (let n = 3001; n <= 3050; n += 1) s.rows.push({ id: `r${n}`, v: 1 });
  s.calls.length = 0;
  const { rows, complete } = await readRows(cache, 'a', s.fetchPage);
  const fetched = s.calls.reduce((sum, call) => sum + call.limit, 0);
  assert.equal(fetched <= 230, true, `fetched ${fetched} rows`);
  assert.equal(complete, false);
  assert.equal(rows.at(-1).id, 'r3050');
  assert.equal(rows.length, 90);
});

test('syncs that arrive together share one cold read', async () => {
  const s = server(300);
  const cache = createRowCache();
  const results = await Promise.all([1, 2, 3].map(() => readRows(cache, 'a', s.fetchPage)));
  assert.equal(s.calls.length, 3);
  assert.deepEqual(new Set(results.map((r) => r.rows.length)), new Set([300]));
});

test('a refresh that finishes after the background completion keeps the older rows', async () => {
  const s = server(500);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage, { stopAfter: 40 });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const slow = async (args) => {
    await gate;
    return s.fetchPage(args);
  };
  const refresh = readRows(cache, 'a', slow);
  await completeRows(cache, 'a', s.fetchPage);
  release();
  const { rows, complete } = await refresh;
  assert.equal(complete, true);
  assert.equal(rows.length, 500);
});

test('the cap is exact after a quick open and completion', async () => {
  const s = server(6000);
  const cache = createRowCache();
  await readRows(cache, 'a', s.fetchPage, { stopAfter: 40, maxRows: 1000 });
  const { rows, truncated } = await completeRows(cache, 'a', s.fetchPage, { maxRows: 1000 });
  assert.equal(truncated, true);
  assert.equal(rows.length, 1000);
  assert.equal(rows.at(-1).id, 'r6000');
});
