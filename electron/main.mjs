import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  protocol,
  session,
  shell,
  Tray,
  utilityProcess,
  WebContentsView,
} from 'electron';
import { createBrowserViewManager } from './browser-view.mjs';
import { createCompanionHost } from './companion-host.mjs';
import { buildEnvironmentProbe, findClaude, findCodex, findStateDatabase, versionOf } from './environment.mjs';
import { createCommandRouter } from './ipc-router.mjs';
import { resolveAppPaths } from './paths.mjs';
import { createTrayController } from './tray.mjs';
import { clampZoomFactor, stripWindowsVerbatimPrefix, validateExternalUrl } from './validators.mjs';
import { computeNextWindowState, DEFAULT_WINDOW_BOUNDS, loadWindowState, saveWindowState } from './window-state.mjs';

const appPaths = resolveAppPaths({
  isPackaged: app.isPackaged,
  appPath: app.getAppPath(),
  resourcesPath: process.resourcesPath,
});

const APP_SCHEME = 'app';
const APP_HOST = 'intelli-link';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const APP_URL = `${APP_ORIGIN}/index.html`;
const APP_USER_MODEL_ID = 'com.intellilink.desktop';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pfb': 'application/octet-stream',
  '.bcmap': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  'frame-src blob: https: http://localhost:* http://127.0.0.1:*',
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const CHAT_FILE_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'rtf',
  'odt',
  'zip',
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'jsonl',
  'yaml',
  'yml',
  'toml',
  'ini',
  'xml',
  'html',
  'htm',
  'css',
  'scss',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'cs',
  'php',
  'sh',
  'ps1',
  'bat',
  'sql',
  'log',
];

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

let mainWindow = null;
let trayController = null;

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    focusMainWindow();
  });
}

function emitToRenderer(eventName, payload) {
  if (eventName === 'companion-event' && payload?.event === 'status') {
    trayController?.setCompanionStatus({
      running: typeof payload?.data?.running === 'boolean' ? payload.data.running : null,
      error: payload?.data?.error ?? null,
    });
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send(`intelli-link:event:${eventName}`, payload);
  } catch {
    // Renderer may be tearing down.
  }
}

const findCodexBound = () => findCodex({ resourcesPath: process.resourcesPath, appRoot: appPaths.unpackedRoot });

const companionHost = createCompanionHost({
  companionDir: appPaths.companionDir,
  companionScript: appPaths.companionScript,
  workerScript: appPaths.workerScript,
  workspaceDir: app.isPackaged ? null : process.cwd(),
  mattSkillsDir: appPaths.mattSkillsDir,
  nodePath: process.execPath,
  findCodex: findCodexBound,
  findClaude,
  emit: emitToRenderer,
  fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
});

const browserViews = createBrowserViewManager({
  getMainWindow: () => mainWindow,
  createView: (options) => new WebContentsView(options),
  emit: emitToRenderer,
});

function windowStatePath() {
  return join(app.getPath('userData'), 'window-state.json');
}

function persistMainWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const filePath = windowStatePath();
  const previous = loadWindowState(filePath);
  const next = computeNextWindowState({
    isMinimized: mainWindow.isMinimized(),
    isMaximized: mainWindow.isMaximized(),
    bounds: mainWindow.getBounds(),
    previous,
  });
  saveWindowState(filePath, next);
}

function registerAppProtocol() {
  const normalizedRoot = normalize(appPaths.srcRoot);
  const sep = process.platform === 'win32' ? '\\' : '/';
  const rootPrefix =
    normalizedRoot.endsWith('\\') || normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}${sep}`;

  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== APP_HOST) {
        return new Response('Forbidden', { status: 403 });
      }
      let pathname = decodeURIComponent(url.pathname || '/');
      if (pathname === '/' || pathname === '') {
        pathname = '/index.html';
      }
      const relativePath = pathname.replace(/^\/+/, '');
      const targetPath = normalize(join(normalizedRoot, relativePath));
      if (targetPath !== normalizedRoot && !targetPath.startsWith(rootPrefix)) {
        return new Response('Forbidden', { status: 403 });
      }
      const data = await readFile(targetPath);
      const mime = MIME_TYPES[extname(targetPath).toLowerCase()] || 'application/octet-stream';
      const headers = {
        'content-type': mime,
        'cache-control': 'no-store',
      };
      if (mime.startsWith('text/html')) {
        headers['content-security-policy'] = CSP_HEADER;
      }
      return new Response(data, { status: 200, headers });
    } catch {
      return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
  });
}

function configurePermissions() {
  const defaultSession = session.defaultSession;
  defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (requestingOrigin?.startsWith(APP_ORIGIN)) {
      return permission === 'media' || permission === 'clipboard-sanitized-write';
    }
    return false;
  });
  defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const origin = details?.requestingUrl || '';
    if (origin.startsWith(APP_ORIGIN) && (permission === 'media' || permission === 'clipboard-sanitized-write')) {
      callback(true);
      return;
    }
    callback(false);
  });
}

const dispatchCommand = createCommandRouter({
  companion_call: (args) => companionHost.companion_call(args),
  companion_status_command: () => companionHost.companion_status_command(),
  async start_companion() {
    const result = await companionHost.start_companion();
    trayController?.setCompanionStatus({ running: true });
    return result;
  },
  async restart_companion() {
    trayController?.setCompanionStatus({ running: null });
    const result = await companionHost.restart_companion();
    trayController?.setCompanionStatus({ running: true });
    return result;
  },

  async probe_environment() {
    const [codexPath, claudePath, companionStatus] = await Promise.all([
      findCodexBound(),
      findClaude(),
      companionHost.companion_status_command(),
    ]);
    const [codexVersion, claudeVersion] = await Promise.all([versionOf(codexPath), versionOf(claudePath)]);
    const stateDb = findStateDatabase();
    return buildEnvironmentProbe({
      platform: process.platform,
      nodeVersion: process.versions.node,
      nodePath: process.execPath,
      codexPath,
      codexVersion,
      claudePath,
      claudeVersion,
      stateDb,
      companionStatus,
    });
  },

  async open_mic_privacy_settings() {
    if (process.platform === 'win32') {
      try {
        await shell.openExternal('ms-settings:privacy-microphone');
        return;
      } catch {
        const child = spawn('cmd.exe', ['/C', 'start', '', 'ms-settings:privacy-microphone'], {
          windowsHide: true,
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
        return;
      }
    }
    throw new Error('Windows microphone settings are only available on Windows.');
  },

  async open_external({ url }) {
    const safeUrl = validateExternalUrl(url);
    try {
      await shell.openExternal(safeUrl);
    } catch (error) {
      throw new Error(`Could not open the browser: ${error?.message || String(error)}`);
    }
  },

  async open_companion_folder() {
    const folder = companionHost.getFolder();
    const openError = await shell.openPath(folder);
    if (openError) {
      throw new Error(`Could not open the runtime folder: ${openError}`);
    }
    return folder;
  },

  async reveal_in_explorer({ path: targetPath }) {
    if (typeof targetPath !== 'string' || !targetPath || !isAbsolute(targetPath)) {
      throw new Error('Choose an absolute file path.');
    }
    let canonical;
    try {
      canonical = await realpath(targetPath);
    } catch {
      throw new Error('That file is no longer available.');
    }
    const explorerPath = stripWindowsVerbatimPrefix(canonical);
    let info;
    try {
      info = await stat(canonical);
    } catch {
      throw new Error('That file is no longer available.');
    }
    if (info.isDirectory()) {
      const openError = await shell.openPath(explorerPath);
      if (openError) {
        throw new Error(`Could not open File Explorer: ${openError}`);
      }
      return;
    }
    if (info.isFile()) {
      shell.showItemInFolder(explorerPath);
      return;
    }
    throw new Error('That path is not a file or folder.');
  },

  async pick_folder({ title, start } = {}) {
    const options = {
      properties: ['openDirectory'],
    };
    if (typeof title === 'string' && title.length > 0) {
      options.title = title;
    }
    if (typeof start === 'string' && start.length > 0 && existsSync(start)) {
      options.defaultPath = start;
    }
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths.length) {
      return null;
    }
    return result.filePaths[0];
  },

  async pick_chat_files() {
    const options = {
      title: 'Attach files',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Images, documents and code',
          extensions: CHAT_FILE_EXTENSIONS,
        },
      ],
    };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
    if (result.canceled) {
      return [];
    }
    return result.filePaths;
  },

  return_from_sign_in() {
    focusMainWindow();
  },

  win_minimize() {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.minimize();
    }
  },

  win_toggle_maximize() {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const maximized = mainWindow.isMaximized();
    if (maximized) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    return !maximized;
  },

  win_is_maximized() {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    return mainWindow.isMaximized();
  },

  win_close() {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  },

  set_ui_zoom({ factor } = {}) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.setZoomFactor(clampZoomFactor(factor));
  },

  browser_view_open: (args) => browserViews.browser_view_open(args),
  browser_view_place: (args) => browserViews.browser_view_place(args),
  browser_view_set_visible: (args) => browserViews.browser_view_set_visible(args),
  browser_view_navigate: (args) => browserViews.browser_view_navigate(args),
  browser_view_reload: (args) => browserViews.browser_view_reload(args),
  browser_view_go: (args) => browserViews.browser_view_go(args),
  browser_view_close: (args) => browserViews.browser_view_close(args),
});

function createMainWindow() {
  const saved = loadWindowState(windowStatePath());
  const windowOptions = {
    title: 'Intelli-Link',
    width: saved?.width ?? DEFAULT_WINDOW_BOUNDS.width,
    height: saved?.height ?? DEFAULT_WINDOW_BOUNDS.height,
    minWidth: DEFAULT_WINDOW_BOUNDS.minWidth,
    minHeight: DEFAULT_WINDOW_BOUNDS.minHeight,
    center: !(saved && saved.x !== null && saved.y !== null),
    resizable: true,
    fullscreen: false,
    frame: false,
    transparent: false,
    backgroundColor: '#090a0c',
    show: false,
    maximizable: true,
    minimizable: true,
    closable: true,
    icon: appPaths.windowIcon,
    webPreferences: {
      preload: appPaths.preloadScript,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      devTools: true,
    },
  };
  if (saved && saved.x !== null && saved.y !== null) {
    windowOptions.x = saved.x;
    windowOptions.y = saved.y;
  }

  mainWindow = new BrowserWindow(windowOptions);
  mainWindow.setMenuBarVisibility(false);

  if (saved?.maximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const safe = validateExternalUrl(url);
      void shell.openExternal(safe).catch(() => {});
    } catch {
      // Ignore non-http(s) popups from the main shell.
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${APP_ORIGIN}/`)) {
      event.preventDefault();
    }
  });

  mainWindow.on('resize', persistMainWindowState);
  mainWindow.on('move', persistMainWindowState);
  mainWindow.on('maximize', persistMainWindowState);
  mainWindow.on('unmaximize', persistMainWindowState);
  mainWindow.on('close', () => {
    persistMainWindowState();
    browserViews.closeAll();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(APP_URL);
}

function setupTray() {
  trayController = createTrayController({
    iconPath: appPaths.trayIcon,
    createImage: (iconPath) => nativeImage.createFromPath(iconPath),
    createTray: (image) => new Tray(image),
    buildMenu: (template) => Menu.buildFromTemplate(template),
    onOpen: () => focusMainWindow(),
    onRestart: () => {
      trayController?.setCompanionStatus({ running: null });
      void companionHost
        .restart_companion()
        .then(() => {
          emitToRenderer('companion-event', {
            event: 'status',
            data: { running: true },
          });
        })
        .catch((error) => {
          const message = error?.message || String(error);
          companionHost.setError(message);
          companionHost.note(message);
          emitToRenderer('companion-event', {
            event: 'status',
            data: { running: false, error: message },
          });
        });
    },
    onQuit: () => app.quit(),
  });
}

function autoStartCompanion() {
  void companionHost
    .start_companion()
    .then(() => {
      emitToRenderer('companion-event', {
        event: 'status',
        data: { running: true },
      });
    })
    .catch((error) => {
      const message = error?.message || String(error);
      companionHost.setError(message);
      companionHost.note(message);
      emitToRenderer('companion-event', {
        event: 'status',
        data: { running: false, error: message },
      });
    });
}

function teardownApp() {
  trayController?.destroy();
  browserViews.closeAll();
  companionHost.shutdown();
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    registerAppProtocol();
    configurePermissions();
    ipcMain.handle('intelli-link:invoke', (_event, command, args) => dispatchCommand(command, args));
    setupTray();
    createMainWindow();
    autoStartCompanion();
  });

  app.on('before-quit', teardownApp);
  app.on('will-quit', teardownApp);

  app.on('window-all-closed', () => {
    teardownApp();
    app.quit();
  });
}
