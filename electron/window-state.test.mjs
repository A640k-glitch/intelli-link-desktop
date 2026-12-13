import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { computeNextWindowState, DEFAULT_WINDOW_BOUNDS, loadWindowState, saveWindowState } from './window-state.mjs';

describe('window-state persistence', () => {
  it('saves and reloads valid window bounds', () => {
    const dir = mkdtempSync(join(tmpdir(), 'il-win-state-'));
    try {
      const file = join(dir, 'nested', 'window-state.json');
      const state = { width: 1440, height: 900, x: 100, y: 80, maximized: false };
      saveWindowState(file, state);
      assert.deepEqual(loadWindowState(file), state);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null when file is missing, corrupt, or smaller than minimum 560x460', () => {
    const dir = mkdtempSync(join(tmpdir(), 'il-win-state-'));
    try {
      assert.equal(loadWindowState(join(dir, 'missing.json')), null);

      const badJson = join(dir, 'bad.json');
      writeFileSync(badJson, '{not-json', 'utf8');
      assert.equal(loadWindowState(badJson), null);

      const tooSmall = join(dir, 'small.json');
      writeFileSync(tooSmall, JSON.stringify({ width: 400, height: 460, x: 0, y: 0, maximized: false }), 'utf8');
      assert.equal(loadWindowState(tooSmall), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips saving when minimized or below minimum dimensions', () => {
    assert.equal(
      computeNextWindowState({
        isMinimized: true,
        isMaximized: false,
        bounds: { x: 10, y: 10, width: 1200, height: 800 },
        previous: null,
      }),
      null,
    );
    assert.equal(
      computeNextWindowState({
        isMinimized: false,
        isMaximized: false,
        bounds: { x: 10, y: 10, width: 500, height: 800 },
        previous: null,
      }),
      null,
    );
  });

  it('preserves previous unmaximized bounds when window is maximized', () => {
    const previous = { width: 1280, height: 720, x: 50, y: 60, maximized: false };
    assert.deepEqual(
      computeNextWindowState({
        isMinimized: false,
        isMaximized: true,
        bounds: { x: -8, y: -8, width: 1936, height: 1056 },
        previous,
      }),
      { width: 1280, height: 720, x: 50, y: 60, maximized: true },
    );

    assert.deepEqual(
      computeNextWindowState({
        isMinimized: false,
        isMaximized: true,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        previous: null,
      }),
      {
        width: DEFAULT_WINDOW_BOUNDS.width,
        height: DEFAULT_WINDOW_BOUNDS.height,
        x: null,
        y: null,
        maximized: true,
      },
    );
  });

  it('drops off-screen sentinel coordinates (<= -10000)', () => {
    assert.deepEqual(
      computeNextWindowState({
        isMinimized: false,
        isMaximized: false,
        bounds: { x: -32000, y: -32000, width: 1200, height: 800 },
        previous: null,
      }),
      { width: 1200, height: 800, x: null, y: null, maximized: false },
    );
  });
});
