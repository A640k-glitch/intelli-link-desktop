import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { buildTrayMenuTemplate, createTrayController, formatTrayTooltip } from './tray.mjs';

function makeFakeTray(image) {
  const tray = new EventEmitter();
  let destroyed = false;
  tray.image = image;
  tray.tooltip = '';
  tray.menu = null;
  tray.setToolTip = (text) => {
    tray.tooltip = text;
  };
  tray.setContextMenu = (menu) => {
    tray.menu = menu;
  };
  tray.isDestroyed = () => destroyed;
  tray.destroy = () => {
    destroyed = true;
  };
  return tray;
}

describe('formatTrayTooltip', () => {
  it('reflects starting, online, and offline companion status', () => {
    assert.equal(formatTrayTooltip({ running: true }), 'Intelli-Link · Service online');
    assert.equal(formatTrayTooltip({ running: false }), 'Intelli-Link · Service offline');
    assert.equal(formatTrayTooltip({ running: null }), 'Intelli-Link · Starting service…');
  });
});

describe('buildTrayMenuTemplate', () => {
  it('builds Open Intelli-Link, Restart Background Service, separator, and Quit actions', () => {
    const calls = [];
    const template = buildTrayMenuTemplate({
      onOpen: () => calls.push('open'),
      onRestart: () => calls.push('restart'),
      onQuit: () => calls.push('quit'),
    });

    assert.deepEqual(
      template.map((item) => item.label || item.type),
      ['Open Intelli-Link', 'Restart Background Service', 'separator', 'Quit'],
    );
    template[0].click();
    template[1].click();
    template[3].click();
    assert.deepEqual(calls, ['open', 'restart', 'quit']);
  });
});

describe('createTrayController', () => {
  it('wires icon, tooltip updates, click/double-click focus, context menu, and clean destroy', () => {
    const calls = [];
    let trayInstance = null;

    const controller = createTrayController({
      iconPath: 'C:\\app\\build\\tray-icon.png',
      createImage: (path) => ({ path, isEmpty: () => false }),
      createTray: (img) => {
        trayInstance = makeFakeTray(img);
        return trayInstance;
      },
      buildMenu: (template) => ({ template }),
      onOpen: () => calls.push('open'),
      onRestart: () => calls.push('restart'),
      onQuit: () => calls.push('quit'),
    });

    assert.ok(trayInstance);
    assert.equal(trayInstance.image.path, 'C:\\app\\build\\tray-icon.png');
    assert.equal(trayInstance.tooltip, 'Intelli-Link · Starting service…');
    assert.equal(trayInstance.menu.template.length, 4);

    controller.setCompanionStatus({ running: true });
    assert.equal(trayInstance.tooltip, 'Intelli-Link · Service online');

    controller.setCompanionStatus({ running: false });
    assert.equal(trayInstance.tooltip, 'Intelli-Link · Service offline');

    trayInstance.emit('click');
    trayInstance.emit('double-click');
    assert.deepEqual(calls, ['open', 'open']);

    controller.destroy();
    assert.equal(trayInstance.isDestroyed(), true);
    // Subsequent updates and destroys are safe no-ops
    controller.setCompanionStatus({ running: true });
    controller.destroy();
  });

  it('degrades gracefully to a no-op controller if iconPath is missing', () => {
    const controller = createTrayController({
      iconPath: undefined,
      createImage: () => {
        throw new Error('should not be called');
      },
      createTray: () => {
        throw new Error('should not be called');
      },
      buildMenu: () => ({}),
      onOpen: () => {},
      onRestart: () => {},
      onQuit: () => {},
    });

    controller.setCompanionStatus({ running: true });
    controller.destroy();
  });
});
