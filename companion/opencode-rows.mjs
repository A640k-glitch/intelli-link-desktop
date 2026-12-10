// Reading an OpenCode session's messages without re-reading all of them each time.
//
// A request to the OpenCode service costs about 5 ms per row (large rows with reasoning text are the slow ones),
// and a running agent makes the companion re-read the session many times a minute. Rows are read newest first.
// Each session's rows stay in a cache, and a later read fetches only the newest few and joins them to the cached
// older rows, so the cost follows what changed, not the length of the chat. A cold read can also stop early with
// just the newest rows (so the chat opens at once) and `completeRows` reads the older rest afterwards.

export const PAGE_ROWS = 100;
export const MAX_ROWS = 5000; // a session longer than this keeps only its newest rows
export const REFRESH_ROWS = 30; // the newest rows are always read again: a running turn changes them
export const FULL_REFRESH_MS = 5 * 60_000; // older rows are read again now and then, in case one changed
const MAX_PAGES = 200;
const KEEP_SESSIONS = 8; // most recently read sessions stay cached

export const createRowCache = () => new Map();

function store(cache, sessionId, entry) {
  cache.delete(sessionId);
  cache.set(sessionId, entry);
  while (cache.size > KEEP_SESSIONS) cache.delete(cache.keys().next().value);
  return entry;
}

// fetchPage({ limit, cursor }) -> { rows: newest first, next: cursor for older rows or null }
async function readOlder(fetchPage, { cursor = '', limit, until, maxRows = MAX_ROWS }) {
  const found = [];
  const seenIds = new Set();
  const seenCursors = new Set();
  let next = cursor;
  let first = true;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetchPage({ limit: first ? limit : PAGE_ROWS, cursor: next });
    first = false;
    for (const row of result.rows) {
      if (!row?.id || seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      found.push(row);
    }
    next = result.next || null;
    if (!next || seenCursors.has(next)) return { found, next: null, truncated: false };
    if (found.length >= maxRows) return { found, next: null, truncated: true };
    seenCursors.add(next);
    if (until?.(found)) return { found, next };
  }
  return { found, next, truncated: false };
}

const coldReads = new WeakMap(); // cache -> Map(sessionId -> promise): one cold read per session at a time

// Returns { rows: oldest first, complete, truncated }. complete is false when only the newest rows were read (stopAfter).
export async function readRows(
  cache,
  sessionId,
  fetchPage,
  { stopAfter = 0, now = Date.now(), maxRows = MAX_ROWS } = {},
) {
  let entry = cache.get(sessionId);
  if (entry && now - entry.at > FULL_REFRESH_MS) entry = null;
  if (!entry) {
    // Several syncs arriving together (a running agent) share one cold read instead of each reading the session.
    const running = coldReads.get(cache) || coldReads.set(cache, new Map()).get(cache);
    if (running.has(sessionId)) return running.get(sessionId);
    const read = coldRead(cache, sessionId, fetchPage, { stopAfter, now, maxRows }).finally(() =>
      running.delete(sessionId),
    );
    running.set(sessionId, read);
    return read;
  }
  const known = new Set(entry.rows.map((row) => row.id));
  const { found } = await readOlder(fetchPage, {
    limit: REFRESH_ROWS,
    until: (rows) => rows.length >= REFRESH_ROWS && rows.some((row) => known.has(row.id)),
  });
  // Join against the entry as it is now: a background completion may have stored older rows while this waited.
  const base = cache.get(sessionId) || entry;
  const baseIndex = new Map(base.rows.map((row, index) => [row.id, index]));
  // The oldest fetched row that the cache also holds: everything older than it is already cached.
  let overlap = -1;
  for (let index = found.length - 1; index >= 0; index -= 1) {
    if (baseIndex.has(found[index].id)) {
      overlap = index;
      break;
    }
  }
  let joined =
    overlap >= 0
      ? [...base.rows.slice(0, baseIndex.get(found[overlap].id)), ...found.slice(0, overlap + 1).reverse()]
      : found.reverse();
  let truncated = overlap >= 0 ? Boolean(base.truncated) : false;
  if (joined.length > maxRows) {
    joined = joined.slice(-maxRows);
    truncated = true;
  }
  const cursor = overlap >= 0 ? base.cursor : null;
  const stored = store(cache, sessionId, { rows: joined, cursor, at: base.at, truncated });
  return { rows: stored.rows, complete: !cursor, truncated };
}

async function coldRead(cache, sessionId, fetchPage, { stopAfter, now, maxRows }) {
  const result = await readOlder(fetchPage, {
    limit: stopAfter ? Math.min(stopAfter, PAGE_ROWS) : PAGE_ROWS,
    until: stopAfter ? (rows) => rows.length >= stopAfter : null,
    maxRows,
  });
  const found = result.truncated ? result.found.slice(0, maxRows) : result.found;
  const stored = store(cache, sessionId, {
    rows: found.reverse(),
    cursor: result.next,
    at: now,
    truncated: result.truncated,
  });
  return { rows: stored.rows, complete: !result.next, truncated: result.truncated };
}

// Reads the rows older than the cached ones when an earlier read stopped early.
export async function completeRows(cache, sessionId, fetchPage, { maxRows = MAX_ROWS } = {}) {
  const entry = cache.get(sessionId);
  if (!entry) return readRows(cache, sessionId, fetchPage);
  if (!entry.cursor) return { rows: entry.rows, complete: true, truncated: Boolean(entry.truncated) };
  const room = maxRows - entry.rows.length;
  let older = [];
  let truncated = room <= 0;
  if (room > 0) {
    const result = await readOlder(fetchPage, { cursor: entry.cursor, limit: PAGE_ROWS, maxRows: room });
    older = result.found.slice(0, room);
    truncated = result.truncated;
  }
  // Add to the entry as it is now: a refresh may have stored newer rows while this waited. If the entry was
  // replaced by a fresh read or dropped, its cursor differs and these older rows no longer fit it.
  const current = cache.get(sessionId);
  if (!current || current.cursor !== entry.cursor) {
    return current
      ? { rows: current.rows, complete: !current.cursor, truncated: Boolean(current.truncated) }
      : { rows: [], complete: false, truncated: false };
  }
  const known = new Set(current.rows.map((row) => row.id));
  const olderRows = older.filter((row) => !known.has(row.id)).reverse();
  const stored = store(cache, sessionId, {
    rows: [...olderRows, ...current.rows],
    cursor: null,
    at: current.at,
    truncated,
  });
  return { rows: stored.rows, complete: true, truncated };
}
