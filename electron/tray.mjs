export function formatTrayTooltip({ running = null } = {}) {
  if (running === true) return 'Intelli-Link · Service online';
  if (running === false) return 'Intelli-Link · Service offline';
  return 'Intelli-Link · Starting service…';
}

export function buildTrayMenuTemplate({ onOpen, onRestart, onQuit }) {
  return [
    {
      label: 'Open Intelli-Link',
      click: () => onOpen?.(),
    },
    {
      label: 'Restart Background Service',
      click: () => onRestart?.(),
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => onQuit?.(),
    },
  ];
}

export function createTrayController({ iconPath, createImage, createTray, buildMenu, onOpen, onRestart, onQuit }) {
  let tray = null;

  if (iconPath) {
    try {
      const image = createImage(iconPath);
      if (image && !image.isEmpty?.()) {
        tray = createTray(image);
        tray.setToolTip(formatTrayTooltip({ running: null }));
        tray.setContextMenu(buildMenu(buildTrayMenuTemplate({ onOpen, onRestart, onQuit })));
        tray.on('click', () => onOpen?.());
        tray.on('double-click', () => onOpen?.());
      }
    } catch {
      tray = null;
    }
  }

  return {
    setCompanionStatus(status) {
      if (!tray || tray.isDestroyed?.()) return;
      try {
        tray.setToolTip(formatTrayTooltip(status));
      } catch {
        // Tray may be tearing down.
      }
    },

    destroy() {
      if (!tray) return;
      const active = tray;
      tray = null;
      if (!active.isDestroyed?.()) {
        try {
          active.destroy();
        } catch {
          // Ignore teardown errors on quit.
        }
      }
    },
  };
}
