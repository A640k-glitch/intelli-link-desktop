// Library routes: /sources (read, save the extra skill, plugin and tool folders), /capabilities and /skills. Kept
// apart from handleRoute so they can be tested with fakes.

import { isAbsolute } from 'node:path';

// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createLibraryRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, searchParams, bodyText) {
    const d = deps();
    const {
      EXTRA_ROOT_LIMITS,
      activeRoots,
      parseBody,
      safeDir,
      scanCapabilities,
      sourceSummary,
      syncSkillsRoots,
      unsafeExtraRoot,
      writeSources,
    } = d;
    if (method === 'GET' && pathname === '/sources') return { status: 200, data: await sourceSummary() };

    if (method === 'POST' && pathname === '/sources') {
      const input = parseBody(bodyText);
      const extra = input.extra || input;
      for (const type of ['skills', 'plugins', 'tools']) {
        const path = String(extra[type] || '').trim();
        if (path && (!isAbsolute(path) || !(await safeDir(path)))) {
          return { status: 400, data: { error: `Choose an existing absolute ${type} folder.` } };
        }
        const refusal = path && unsafeExtraRoot(path, EXTRA_ROOT_LIMITS);
        if (refusal) return { status: 400, data: { error: refusal } };
      }
      const clean = await writeSources(extra);
      d.resetCapabilityCache();
      await syncSkillsRoots();
      return { status: 200, data: { saved: true, extra: clean, ...(await sourceSummary()) } };
    }

    if (method === 'GET' && pathname === '/capabilities') {
      const items = await scanCapabilities(true);
      return { status: 200, data: { data: items, roots: await activeRoots(), scannedAt: new Date().toISOString() } };
    }

    if (method === 'GET' && pathname === '/skills') {
      const cwd = searchParams.get('cwd');
      const items = (await scanCapabilities(true, cwd)).filter((item) => item.type === 'skill');
      return {
        status: 200,
        data: { skills: items, roots: await activeRoots(cwd), scannedAt: new Date().toISOString() },
      };
    }

    return null;
  }

  return { handle };
}
