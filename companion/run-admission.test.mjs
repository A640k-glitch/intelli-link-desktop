import assert from 'node:assert/strict';
import test from 'node:test';

import { createRunAdmission } from './run-admission.mjs';

test('competing launches share one active-run ceiling', async () => {
  const admission = createRunAdmission(8);
  const full = admission.reserve(7);
  for (let index = 0; index < 7; index += 1) full.take().activate(`active-${index}`);

  const attempts = await Promise.allSettled([
    Promise.resolve().then(() => admission.reserve(1)),
    Promise.resolve().then(() => admission.reserve(1)),
  ]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter(result => result.status === 'rejected').length, 1);
});

test('a team reserves its complete worker plan or receives no slots', () => {
  const admission = createRunAdmission(8);
  const full = admission.reserve(7);
  for (let index = 0; index < 7; index += 1) full.take().activate(`active-${index}`);
  assert.throws(() => admission.reserve(2), /Eight agents/);
  assert.equal(admission.snapshot().pending, 0);
  assert.equal(admission.snapshot().active, 7);
});

test('unused reservations release and active slots release exactly once', () => {
  const admission = createRunAdmission(2);
  const group = admission.reserve(2);
  const run = group.take();
  run.activate('run-1');
  group.release();
  assert.deepEqual(admission.snapshot(), { limit: 2, active: 1, pending: 0 });
  admission.finish('run-1');
  admission.finish('run-1');
  assert.deepEqual(admission.snapshot(), { limit: 2, active: 0, pending: 0 });
});
