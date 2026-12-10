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
    const { found, next, truncated } = await readOlder(fetchPage, {
      limit: stopAfter ? Math.min(stopAfter, PAGE_ROWS) : PAGE_ROWS,
      until: stopAfter ? (rows) => rows.length >= stopAfter : null,
      maxRows,
    });
    const stored = store(cache, sessionId, { rows: found.reverse(), cursor: next, at: now, truncated });
    return { rows: stored.rows, complete: !next, truncated };
  }
  const known = new Map(entry.rows.map((row, index) => [row.id, index]));
  let overlap = -1;
  const { found } = await readOlder(fetchPage, {
    limit: REFRESH_ROWS,
    until: (rows) => rows.length >= REFRESH_ROWS && known.has(rows.at(-1).id),
  });
  // The oldest fetched row that the cache also holds: everything older than it is already cached.
  for (let index = found.length - 1; index >= 0; index -= 1) {
    if (known.has(found[index].id)) {
      overlap = index;
      break;
    }
  }
  const joined =
    overlap >= 0
      ? [...entry.rows.slice(0, known.get(found[overlap].id)), ...found.slice(0, overlap + 1).reverse()]
      : found.reverse();
  const cursor = overlap >= 0 ? entry.cursor : null;
  const stored = store(cache, sessionId, { rows: joined, cursor, at: entry.at, truncated: entry.truncated });
  return { rows: stored.rows, complete: !cursor, truncated: Boolean(entry.truncated) };
}

// Reads the rows older than the cached ones when an earlier read stopped early.
export async function completeRows(cache, sessionId, fetchPage) {
  const entry = cache.get(sessionId);
  if (!entry) return readRows(cache, sessionId, fetchPage);
  if (!entry.cursor) return { rows: entry.rows, complete: true, truncated: Boolean(entry.truncated) };
  const { found, truncated } = await readOlder(fetchPage, {
    cursor: entry.cursor,
    limit: PAGE_ROWS,
    maxRows: Math.max(0, MAX_ROWS - entry.rows.length),
  });
  const known = new Set(entry.rows.map((row) => row.id));
  const older = found.filter((row) => !known.has(row.id)).reverse();
  const stored = store(cache, sessionId, { rows: [...older, ...entry.rows], cursor: null, at: entry.at, truncated });
  return { rows: stored.rows, complete: true, truncated };
}
