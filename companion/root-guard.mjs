import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { inside } from './skill-library.mjs';

// The real location of a folder (junctions, subst drives, \\?\ and short names resolved) when it exists.
const real = (path) => {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return resolve(path);
  }
};

const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

// Why a folder may not be added as an extra skills, plugins or tools folder, or '' when it may. Files under these
// folders can be opened and saved from the app, so a folder that contains the Codex home (auth.json, config) or
// the user's whole profile would hand those files over, and the private library folder must stay closed.
export function unsafeExtraRoot(path, { home, codexHome, libraryDir, toolsDir }) {
  const root = real(path);
  home = real(home);
  codexHome = real(codexHome);
  libraryDir = real(libraryDir);
  toolsDir = real(toolsDir);
  const covers = (target) => same(root, target) || inside(target, root);
  if (dirname(root) === root) return 'That is a whole drive. Choose a folder for skills, plugins or tools.';
  if (covers(home)) return 'That folder contains your whole user profile. Choose a narrower folder.';
  if (covers(codexHome))
    return 'That folder contains the Codex home, which holds sign-in data. Choose a narrower folder.';
  const inLibrary = same(root, libraryDir) || inside(root, libraryDir);
  const inTools = same(root, toolsDir) || inside(root, toolsDir);
  if (inLibrary && !inTools) return 'That folder is private to Intelli-Link.';
  return '';
}
