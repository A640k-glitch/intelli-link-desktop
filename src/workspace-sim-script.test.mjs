import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FRAMES, firstFrameOf, nextFrame, patchOf, SIM_FILES, STEPS } from './workspace-sim-script.js';

test('the frames walk the steps in order and every step has a frame', () => {
  const order = FRAMES.map((frame) => STEPS.findIndex((step) => step.id === frame.step));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  );
  for (const step of STEPS)
    assert.ok(
      FRAMES.some((frame) => frame.step === step.id),
      step.id,
    );
});

test('files only ever appear, never vanish, until the loop starts again', () => {
  for (let i = 1; i < FRAMES.length; i++) assert.ok(FRAMES[i].files >= FRAMES[i - 1].files);
  assert.equal(FRAMES.at(-1).files, SIM_FILES.length);
});

test('a step chip jumps to that step’s first frame, and the last frame loops to the first', () => {
  assert.equal(FRAMES[firstFrameOf('edit')].step, 'edit');
  assert.equal(FRAMES[firstFrameOf('edit') - 1].step, 'plan');
  assert.equal(firstFrameOf('missing'), 0);
  assert.equal(nextFrame(0), 1);
  assert.equal(nextFrame(FRAMES.length - 1), 0);
});

test('each file’s mock diff is a unified patch the change dots can read', () => {
  const patch = patchOf(SIM_FILES[0]);
  assert.match(patch, /^@@ -1,\d+ \+1,\d+ @@\n/);
  assert.ok(patch.split('\n').some((line) => line.startsWith('+')));
});
