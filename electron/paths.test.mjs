import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { formatRuntimeLabel, resolveAppPaths, toUnpackedPath } from './paths.mjs';

describe('toUnpackedPath', () => {
  it('converts app.asar segments to app.asar.unpacked on Windows and POSIX paths', () => {
    assert.equal(
      toUnpackedPath('C:\\Program Files\\Intelli-Link\\resources\\app.asar'),
      'C:\\Program Files\\Intelli-Link\\resources\\app.asar.unpacked',
    );
    assert.equal(
      toUnpackedPath('C:\\Program Files\\Intelli-Link\\resources\\app.asar\\companion\\companion.mjs'),
      'C:\\Program Files\\Intelli-Link\\resources\\app.asar.unpacked\\companion\\companion.mjs',
    );
    assert.equal(
      toUnpackedPath('/opt/intelli-link/resources/app.asar/companion'),
      '/opt/intelli-link/resources/app.asar.unpacked/companion',
    );
  });

  it('leaves non-asar paths untouched', () => {
    assert.equal(toUnpackedPath('C:\\repo\\intelli-link-desktop'), 'C:\\repo\\intelli-link-desktop');
    assert.equal(
      toUnpackedPath('C:\\Program Files\\Intelli-Link\\resources\\app.asar.unpacked\\companion'),
      'C:\\Program Files\\Intelli-Link\\resources\\app.asar.unpacked\\companion',
    );
  });
});

describe('resolveAppPaths', () => {
  it('resolves repo-relative paths when running unpackaged in development', () => {
    const root = 'C:\\repo\\intelli-link-desktop';
    const paths = resolveAppPaths({
      isPackaged: false,
      appPath: root,
      resourcesPath: join(root, 'node_modules', 'electron', 'dist', 'resources'),
      exists: (p) => p.endsWith('icon.ico') || p.endsWith('tray-icon.png') || p.endsWith('.agents\\skills'),
    });

    assert.equal(paths.appRoot, root);
    assert.equal(paths.unpackedRoot, root);
    assert.equal(paths.srcRoot, join(root, 'src'));
    assert.equal(paths.preloadScript, join(root, 'electron', 'preload.mjs'));
    assert.equal(paths.companionDir, join(root, 'companion'));
    assert.equal(paths.companionScript, join(root, 'companion', 'companion.mjs'));
    assert.equal(paths.workerScript, join(root, 'electron', 'companion-worker.mjs'));
    assert.equal(paths.windowIcon, join(root, 'build', 'icon.ico'));
    assert.equal(paths.trayIcon, join(root, 'build', 'tray-icon.png'));
    assert.equal(paths.mattSkillsDir, join(root, '.agents', 'skills'));
  });

  it('resolves src/preload inside app.asar and companion/worker/build icons from app.asar.unpacked when packaged', () => {
    const resources = 'C:\\dist-electron\\win-unpacked\\resources';
    const asar = join(resources, 'app.asar');
    const unpacked = join(resources, 'app.asar.unpacked');

    const paths = resolveAppPaths({
      isPackaged: true,
      appPath: asar,
      resourcesPath: resources,
      exists: (p) => p.startsWith(unpacked) && (p.endsWith('icon.ico') || p.endsWith('tray-icon.png')),
    });

    assert.equal(paths.appRoot, asar);
    assert.equal(paths.unpackedRoot, unpacked);
    assert.equal(paths.srcRoot, join(asar, 'src'));
    assert.equal(paths.preloadScript, join(asar, 'electron', 'preload.mjs'));
    assert.equal(paths.companionDir, join(unpacked, 'companion'));
    assert.equal(paths.companionScript, join(unpacked, 'companion', 'companion.mjs'));
    assert.equal(paths.workerScript, join(unpacked, 'electron', 'companion-worker.mjs'));
    assert.equal(paths.windowIcon, join(unpacked, 'build', 'icon.ico'));
    assert.equal(paths.trayIcon, join(unpacked, 'build', 'tray-icon.png'));
    assert.equal(paths.companionDir.includes('app.asar.unpacked'), true);
    assert.equal(paths.workerScript.includes('app.asar.unpacked'), true);
  });

  it('never falls back to src-tauri/icons', () => {
    const root = 'C:\\repo\\intelli-link-desktop';
    const paths = resolveAppPaths({
      isPackaged: false,
      appPath: root,
      resourcesPath: null,
      exists: (p) => p.endsWith('\\icon.png') || p.endsWith('/icon.png'),
    });
    assert.equal(paths.windowIcon, join(root, 'build', 'icon.png'));
    assert.equal(paths.trayIcon, join(root, 'build', 'icon.png'));
    assert.equal(paths.windowIcon.includes('src-tauri'), false);
    assert.equal(paths.trayIcon.includes('src-tauri'), false);
  });
});

describe('formatRuntimeLabel', () => {
  it('formats concise major versions like Tauri 2 · WebView2', () => {
    assert.equal(formatRuntimeLabel({ electron: '45.7.0', chrome: '156.0.8078.129' }), 'Electron 45 · Chromium 156');
    assert.equal(formatRuntimeLabel({ electron: '46.0.0-beta.1', chrome: '158.1.2.3' }), 'Electron 46 · Chromium 158');
  });

  it('falls back cleanly when versions are missing', () => {
    assert.equal(formatRuntimeLabel({}), 'Electron · Chromium');
    assert.equal(formatRuntimeLabel(null), 'Electron · Chromium');
  });
});
