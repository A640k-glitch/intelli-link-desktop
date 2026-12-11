import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { inside } from './skill-library.mjs';

// A missing folder resolves to its plain path. Any other failure (a junction that cannot be read, access denied)
// must not fall back to the plain path: that would compare an alias with a real path and let the file through.
const real = (path, resolveReal) =>
  resolveReal(path).catch((error) => {
    if (error?.code === 'ENOENT') return resolve(path);
    throw error;
  });

// True when `realPath` (already resolved) is in the library folder but not in its tools folder. The two folders
// are resolved too: comparing a resolved path with an unresolved folder let a junction or 8.3 name get past it.
// If the folders cannot be resolved at all, the file is treated as secret.
export async function isLibrarySecret(realPath, libraryDir, toolsDir, resolveReal = realpath) {
  let library;
  let tools;
  try {
    [library, tools] = await Promise.all([real(libraryDir, resolveReal), real(toolsDir, resolveReal)]);
  } catch {
    return true;
  }
  return inside(realPath, library) && !inside(realPath, tools);
}
