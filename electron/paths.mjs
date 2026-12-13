import { existsSync } from 'node:fs';
import { join } from 'node:path';

export function toUnpackedPath(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath) return targetPath;
  if (targetPath.includes('app.asar.unpacked')) return targetPath;
  return targetPath.replace(/(^|[\\/])app\.asar($|[\\/])/, '$1app.asar.unpacked$2');
}

function firstExisting(candidates, exists) {
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate;
  }
  return undefined;
}

export function resolveAppPaths({ isPackaged = false, appPath, resourcesPath = null, exists = existsSync }) {
  const appRoot = appPath;
  const unpackedRoot = isPackaged
    ? toUnpackedPath(appRoot) !== appRoot
      ? toUnpackedPath(appRoot)
      : resourcesPath
        ? join(resourcesPath, 'app.asar.unpacked')
        : appRoot
    : appRoot;

  const srcRoot = join(appRoot, 'src');
  const preloadScript = join(appRoot, 'electron', 'preload.mjs');
  const companionDir = join(unpackedRoot, 'companion');
  const companionScript = join(companionDir, 'companion.mjs');
  const workerScript = join(unpackedRoot, 'electron', 'companion-worker.mjs');

  const windowIcon = firstExisting(
    [join(unpackedRoot, 'build', 'icon.ico'), join(unpackedRoot, 'build', 'icon.png'), join(srcRoot, 'app-icon.png')],
    exists,
  );

  const trayIcon = firstExisting(
    [
      join(unpackedRoot, 'build', 'tray-icon.png'),
      join(unpackedRoot, 'build', 'icon.ico'),
      join(unpackedRoot, 'build', 'icon.png'),
      join(srcRoot, 'app-icon.png'),
    ],
    exists,
  );

  const mattSkillsDir =
    firstExisting(
      [
        resourcesPath ? join(resourcesPath, 'runtime', 'matt-skills') : null,
        join(unpackedRoot, '.agents', 'skills'),
        join(appRoot, '.agents', 'skills'),
      ],
      exists,
    ) ?? null;

  return {
    appRoot,
    unpackedRoot,
    srcRoot,
    preloadScript,
    companionDir,
    companionScript,
    workerScript,
    windowIcon,
    trayIcon,
    mattSkillsDir,
  };
}

export function formatRuntimeLabel(versions) {
  const electronMajor =
    typeof versions?.electron === 'string' ? versions.electron.split('.')[0].replace(/\D/g, '') : '';
  const chromeMajor = typeof versions?.chrome === 'string' ? versions.chrome.split('.')[0].replace(/\D/g, '') : '';
  if (electronMajor && chromeMajor) {
    return `Electron ${electronMajor} · Chromium ${chromeMajor}`;
  }
  return 'Electron · Chromium';
}
