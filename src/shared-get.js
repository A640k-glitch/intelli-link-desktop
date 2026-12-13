// GETs that several callers make at the same moment (boot asks for /threads and /capabilities twice) share one
// request. Only the listed paths: any other GET can follow a write and must not join a read that started before
// it. Optional ttlByPath caches fresh GET results briefly so rapid view switches do not re-fetch; callers always
// get an isolated clone on cache hit or shared join, and invalidate() drops cached entries on any write.
export function createSharedGets(paths, request, { ttlByPath = null, now = () => Date.now() } = {}) {
  const shared = new Set(paths);
  const inflight = new Map();
  const cache = new Map();
  const ttlFor = (path) => {
    if (!ttlByPath || typeof ttlByPath !== 'object') return 0;
    const ms = Number(ttlByPath[path] || 0);
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  };
  const cloneIfObject = (data) => (data && typeof data === 'object' ? structuredClone(data) : data);
  return {
    get(key, path) {
      if (!shared.has(path)) return request(path);
      const id = `${key}|${path}`;
      const ttl = ttlFor(path);
      if (ttl > 0) {
        const cached = cache.get(id);
        if (cached && now() < cached.expiresAt) {
          return Promise.resolve(cloneIfObject(cached.data));
        }
        if (cached) cache.delete(id);
      }
      let entry = inflight.get(id);
      if (entry) entry.joined = true;
      else {
        entry = { joined: false };
        entry.promise = Promise.resolve(request(path))
          .then((data) => {
            if (ttl > 0) {
              cache.set(id, { data: cloneIfObject(data), expiresAt: now() + ttl });
            }
            return data;
          })
          .finally(() => inflight.delete(id));
        inflight.set(id, entry);
      }
      const current = entry;
      return current.promise.then((data) => (current.joined || ttl > 0 ? cloneIfObject(data) : data));
    },
    invalidate(pathPrefix = '') {
      if (!pathPrefix) {
        cache.clear();
        return;
      }
      const needle = `|${pathPrefix}`;
      for (const id of cache.keys()) {
        if (id.includes(needle)) cache.delete(id);
      }
    },
  };
}
