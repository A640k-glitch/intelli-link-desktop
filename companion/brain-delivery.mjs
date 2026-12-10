// Getting the Main Brain to the agents that Codex does not start for us. Codex chats and runs receive it as
// developer instructions (companion.mjs). Claude Code gets it as an appended system prompt file, OpenCode as a
// durable session instruction entry, and the direct API as its system prompt. None of these may break a chat:
// a failed delivery is reported to the caller, which carries on without it.

import { createHash } from 'node:crypto';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FILE_NAME = /^brain-[0-9a-f]{12}\.md$/;
export const OPENCODE_ENTRY_KEY = 'intelli-link-main-brain';

// Writes the instructions where `claude --append-system-prompt-file` can read them and returns the path.
// The name carries a hash of the text, so two chats started with different text never share a file, and
// files for older text are removed.
export async function writeInstructionsFile(dir, text) {
  const name = `brain-${createHash('sha256').update(text).digest('hex').slice(0, 12)}.md`;
  const path = join(dir, name);
  await mkdir(dir, { recursive: true });
  const partial = `${path}.${process.pid}.tmp`;
  await writeFile(partial, text, 'utf8');
  await rename(partial, path);
  for (const entry of await readdir(dir).catch(() => [])) {
    if (FILE_NAME.test(entry) && entry !== name) await rm(join(dir, entry), { force: true }).catch(() => {});
  }
  return path;
}

export const claudeInstructionArgs = (path) => (path ? ['--append-system-prompt-file', path] : []);

// Attaches the instructions to an OpenCode session once per text. `put(key, value)` talks to the service.
// Returns true when the session now holds the text. The key is remembered only after a success.
export async function attachOpenCodeBrain(put, sessionId, text, delivered) {
  if (!text.trim()) return false;
  const hash = createHash('sha256').update(text).digest('hex');
  if (delivered.get(sessionId) === hash) return true;
  await put(OPENCODE_ENTRY_KEY, text);
  delivered.set(sessionId, hash);
  while (delivered.size > 50) delivered.delete(delivered.keys().next().value);
  return true;
}
