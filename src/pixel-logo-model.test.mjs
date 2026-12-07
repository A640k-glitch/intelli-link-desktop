import test from 'node:test';
import assert from 'node:assert/strict';
import { themeFromAttr, gridForSize, frameColors, poseAt, LOOP } from './pixel-logo-model.js';

const SILVER_LIME = '#bfee2c';
const SILVER_EYE = '#1c1b19';
// 16×16 sprite: left eye occupies columns 5–6 on rows 6 (upper) and 7 (lower).
const at = (frame, r, c) => frame[r][c];

test('glass is the theme when the root has no data-theme', () => {
  assert.equal(themeFromAttr(null), 'glass');
  assert.equal(themeFromAttr('white'), 'white');
  assert.equal(themeFromAttr('pitch-black'), 'pitch-black');
  assert.equal(themeFromAttr('something-new'), 'glass');
});

test('small avatars use the 11×11 sprite, larger ones the 16×16', () => {
  assert.equal(gridForSize(18), 11);
  assert.equal(gridForSize(22), 11);
  assert.equal(gridForSize(32), 16);
  assert.equal(gridForSize(96), 16);
});

test('eyes are open at rest and the lid closes during the blink', () => {
  const open = frameColors('white', 16, 0, false);
  assert.equal(at(open, 6, 5), SILVER_EYE);
  assert.equal(at(open, 7, 5), SILVER_EYE);
  const shut = frameColors('white', 16, 4.02, false);
  assert.equal(at(shut, 6, 5), SILVER_LIME);
  assert.equal(at(shut, 7, 5), SILVER_EYE);
});

test('the still frame never blinks', () => {
  const still = frameColors('white', 16, 4.02, true);
  assert.equal(at(still, 6, 5), SILVER_EYE);
});

test('empty sprite cells are transparent', () => {
  assert.equal(at(frameColors('glass', 16, 0, true), 0, 0), null);
});

test('only the 16×16 sprite moves, and never when motion is off', () => {
  const t = LOOP / 4; // peak of the bob / sway
  assert.deepEqual(poseAt('white', 16, t, false), { y: 1, rotY: 0 });
  assert.deepEqual(poseAt('white', 11, t, false), { y: 0, rotY: 0 });
  assert.deepEqual(poseAt('white', 16, t, true), { y: 0, rotY: 0 });
  assert.ok(poseAt('glass', 16, t, false).rotY > 0.2);
  assert.deepEqual(poseAt('pitch-black', 16, t, false), { y: 0, rotY: 0 });
});
