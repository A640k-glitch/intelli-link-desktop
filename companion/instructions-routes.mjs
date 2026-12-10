// Agent instructions routes: GET and PUT /agent-instructions (the Main Brain text every agent starts from).
// Kept apart from handleRoute so they can be tested with a temporary folder.

import { randomBytes } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';

// `deps()` returns the companion's helpers and live state; it is read on every request so nothing is captured early.
export function createInstructionsRoutes(deps) {
  // Returns { status, data }, or null when the path is not one of these routes.
  async function handle(method, pathname, bodyText) {
    const d = deps();
    const { INSTRUCTIONS_FILE, LIBRARY_DIR, MAIN_BRAIN, parseBody, readAgentInstructions } = d;
    if (pathname === '/agent-instructions' && method === 'GET') {
      return { status: 200, data: { content: await readAgentInstructions(), defaults: MAIN_BRAIN } };
    }

    if (pathname === '/agent-instructions' && method === 'PUT') {
      const input = parseBody(bodyText);
      if (typeof input.content !== 'string' || Buffer.byteLength(input.content, 'utf8') > 50000) {
        return { status: 400, data: { error: 'Instructions must be text under 50 KB.' } };
      }
      await mkdir(LIBRARY_DIR, { recursive: true });
      const temp = `${INSTRUCTIONS_FILE}.${randomBytes(8).toString('hex')}.tmp`;
      await writeFile(temp, input.content, 'utf8');
      await rename(temp, INSTRUCTIONS_FILE);
      return { status: 200, data: { saved: true } };
    }

    return null;
  }

  return { handle };
}
