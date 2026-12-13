import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_WINDOW_BOUNDS = Object.freeze({
  width: 1360,
  height: 880,
  minWidth: 560,
  minHeight: 460,
});

const OFF_SCREEN_SENTINEL = -10000;

export function loadWindowState(filePath) {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const width = Number(parsed.width);
    const height = Number(parsed.height);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    if (width < DEFAULT_WINDOW_BOUNDS.minWidth || height < DEFAULT_WINDOW_BOUNDS.minHeight) {
      return null;
    }
    const x =
      typeof parsed.x === 'number' && Number.isFinite(parsed.x) && parsed.x > OFF_SCREEN_SENTINEL
        ? Math.round(parsed.x)
        : null;
    const y =
      typeof parsed.y === 'number' && Number.isFinite(parsed.y) && parsed.y > OFF_SCREEN_SENTINEL
        ? Math.round(parsed.y)
        : null;
    return {
      width: Math.round(width),
      height: Math.round(height),
      x,
      y,
      maximized: Boolean(parsed.maximized),
    };
  } catch {
    return null;
  }
}

export function computeNextWindowState({ isMinimized, isMaximized, bounds, previous }) {
  if (isMinimized) return null;
  if (isMaximized) {
    return {
      width: previous?.width ?? DEFAULT_WINDOW_BOUNDS.width,
      height: previous?.height ?? DEFAULT_WINDOW_BOUNDS.height,
      x: previous?.x ?? null,
      y: previous?.y ?? null,
      maximized: true,
    };
  }
  if (!bounds) return null;
  const width = Math.round(Number(bounds.width));
  const height = Math.round(Number(bounds.height));
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width < DEFAULT_WINDOW_BOUNDS.minWidth || height < DEFAULT_WINDOW_BOUNDS.minHeight) {
    return null;
  }
  const x =
    Number.isFinite(Number(bounds.x)) && Number(bounds.x) > OFF_SCREEN_SENTINEL ? Math.round(Number(bounds.x)) : null;
  const y =
    Number.isFinite(Number(bounds.y)) && Number(bounds.y) > OFF_SCREEN_SENTINEL ? Math.round(Number(bounds.y)) : null;
  return {
    width,
    height,
    x,
    y,
    maximized: false,
  };
}

export function saveWindowState(filePath, state) {
  if (!state) return;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(state), 'utf8');
  } catch {
    // Persistence failure must never disrupt window lifecycle.
  }
}
