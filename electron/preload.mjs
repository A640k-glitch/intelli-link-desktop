import { contextBridge, ipcRenderer } from 'electron';

const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;
const electronMajor =
  typeof process?.versions?.electron === 'string' ? process.versions.electron.split('.')[0].replace(/\D/g, '') : '';
const chromeMajor =
  typeof process?.versions?.chrome === 'string' ? process.versions.chrome.split('.')[0].replace(/\D/g, '') : '';
const label =
  electronMajor && chromeMajor ? `Electron ${electronMajor} · Chromium ${chromeMajor}` : 'Electron · Chromium';

contextBridge.exposeInMainWorld(
  'intelliLink',
  Object.freeze({
    runtime: 'electron',
    label,
    async invoke(command, args) {
      try {
        return await ipcRenderer.invoke('intelli-link:invoke', command, args);
      } catch (error) {
        const cleanMessage =
          typeof error?.message === 'string' ? error.message.replace(REMOTE_ERROR_PREFIX, '') : String(error);
        throw new Error(cleanMessage);
      }
    },
    listen(eventName, handler) {
      if (typeof eventName !== 'string' || typeof handler !== 'function') {
        return () => {};
      }
      const channel = `intelli-link:event:${eventName}`;
      const listener = (_event, payload) => {
        handler({ payload });
      };
      ipcRenderer.on(channel, listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        ipcRenderer.removeListener(channel, listener);
      };
    },
  }),
);
