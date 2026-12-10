// GETs that several callers make at the same moment (boot asks for /threads and /capabilities twice) share one
// request. Only the listed paths: any other GET can follow a write and must not join a read that started before
// it. A shared result is copied per caller so neither can change the other's; a request nobody joined is handed
// over as it is.
export function createSharedGets(paths, request) {
  const shared = new Set(paths);
  const inflight = new Map();
  return {
    get(key, path) {
      if (!shared.has(path)) return request(path);
      const id = `${key}|${path}`;
      let entry = inflight.get(id);
      if (entry) entry.joined = true;
      else {
        entry = { joined: false };
        entry.promise = Promise.resolve(request(path)).finally(() => inflight.delete(id));
        inflight.set(id, entry);
      }
      const current = entry;
      return current.promise.then((data) =>
        current.joined && data && typeof data === 'object' ? structuredClone(data) : data,
      );
    },
  };
}
