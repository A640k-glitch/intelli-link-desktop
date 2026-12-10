import assert from 'node:assert/strict';
import test from 'node:test';
import { createSharedGets } from './shared-get.js';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
};

test('two callers of a shared path make one request and get separate copies', async () => {
  let calls = 0;
  const gate = deferred();
  const shared = createSharedGets(['/threads'], () => {
    calls += 1;
    return gate.promise;
  });
  const first = shared.get('k', '/threads');
  const second = shared.get('k', '/threads');
  gate.resolve({ list: [1] });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.deepEqual(a, { list: [1] });
  assert.notEqual(a, b);
  a.list.push(2);
  assert.deepEqual(b, { list: [1] });
});

test('a request nobody joined is handed over as it is', async () => {
  const value = { x: 1 };
  const shared = createSharedGets(['/threads'], async () => value);
  assert.equal(await shared.get('k', '/threads'), value);
});

test('paths that are not shared always make their own request', async () => {
  let calls = 0;
  const gate = deferred();
  const shared = createSharedGets(['/threads'], () => {
    calls += 1;
    return gate.promise;
  });
  const first = shared.get('k', '/terminal?since=1');
  const second = shared.get('k', '/terminal?since=1');
  gate.resolve({});
  await Promise.all([first, second]);
  assert.equal(calls, 2);
});

test('a finished request is not reused, and a failure is not kept', async () => {
  let calls = 0;
  const shared = createSharedGets(['/threads'], async () => {
    calls += 1;
    if (calls === 1) throw new Error('down');
    return { ok: true };
  });
  await assert.rejects(shared.get('k', '/threads'), /down/);
  assert.deepEqual(await shared.get('k', '/threads'), { ok: true });
  await shared.get('k', '/threads');
  assert.equal(calls, 3);
});

test('different keys (another server or token) never share', async () => {
  let calls = 0;
  const gate = deferred();
  const shared = createSharedGets(['/threads'], () => {
    calls += 1;
    return gate.promise;
  });
  const first = shared.get('a', '/threads');
  const second = shared.get('b', '/threads');
  gate.resolve({});
  await Promise.all([first, second]);
  assert.equal(calls, 2);
});
