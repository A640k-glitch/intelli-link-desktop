import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inside } from './skill-library.mjs';

const real = (path) => realpath(path).catch(() => resolve(path));

// True when `realPath` (already resolved) is in the library folder but not in its tools folder. The two folders
// are resolved too: comparing a resolved path with an unresolved folder let a junction or 8.3 name get past it.
export async function isLibrarySecret(realPath, libraryDir, toolsDir) {
  const [library, tools] = await Promise.all([real(libraryDir), real(toolsDir)]);
  return inside(realPath, library) && !inside(realPath, tools);
}
