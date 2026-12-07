import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fitUiScale, MAX_COMBINED_SCALE } from '../src/ui-scale.js';

const ZOOMS = [90, 100, 105, 115, 125];
const FONTS = [75, 80, 90, 100, 110, 120, 130, 140];
const big = { width: 1920, height: 1080 };

test('values inside the limits pass through unchanged', () => {
  assert.deepEqual(fitUiScale({ zoom: 100, font: 120, ...big, zooms: ZOOMS, fonts: FONTS }), { zoom: 100, font: 120, limited: false });
});

test('text size is lowered so zoom × text never passes the combined cap', () => {
  const out = fitUiScale({ zoom: 125, font: 140, ...big, zooms: ZOOMS, fonts: FONTS });
  assert.equal(out.zoom, 125);
  assert.ok((out.zoom / 100) * (out.font / 100) <= MAX_COMBINED_SCALE);
  assert.equal(out.font, 110);
  assert.equal(out.limited, true);
});

test('zoom is lowered when the window would be too small to lay out the app', () => {
  const out = fitUiScale({ zoom: 125, font: 100, width: 1180, height: 760, zooms: ZOOMS, fonts: FONTS });
  assert.equal(out.zoom, 105);
  assert.equal(out.limited, true);
});

test('100% and below are always allowed, even in a small window', () => {
  assert.deepEqual(fitUiScale({ zoom: 125, font: 140, width: 1024, height: 700, zooms: ZOOMS, fonts: FONTS }), { zoom: 100, font: 140, limited: true });
  assert.deepEqual(fitUiScale({ zoom: 90, font: 100, width: 600, height: 400, zooms: ZOOMS, fonts: FONTS }), { zoom: 90, font: 100, limited: false });
});

test('Ctrl+wheel and pinch zoom stop at the largest preset and keep 5% steps', () => {
  assert.equal(fitUiScale({ zoom: 160, font: 100, ...big, zooms: ZOOMS, fonts: FONTS }).zoom, 125);
  assert.equal(fitUiScale({ zoom: 95, font: 100, ...big, zooms: ZOOMS, fonts: FONTS }).zoom, 95);
  assert.equal(fitUiScale({ zoom: 60, font: 100, ...big, zooms: ZOOMS, fonts: FONTS }).zoom, 90);
});
