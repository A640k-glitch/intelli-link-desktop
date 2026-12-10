import assert from 'node:assert/strict';
import test from 'node:test';

import { streamCompanionEvents } from './companion-events.js';

test('the browser event stream authenticates and delivers split SSE frames', async () => {
  const frames = [];
  const encoder = new TextEncoder();
  const chunks = [
    'event: snapshot-required\ndata: {"eventCursor":4}\n\n',
    'id: 5\nevent: run.updated\ndata: {"event":"run.updated","data":{"ids":["run-1"]}}\n',
    '\n: keepalive\n\n',
  ];
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  let requested;
  await streamCompanionEvents({
    url: 'http://127.0.0.1:4174/events', token: 'secret',
    fetchImpl: async (url, options) => { requested = { url, options }; return response; },
    onEvent: event => frames.push(event),
  });
  assert.equal(requested.options.headers['X-Factory-Token'], 'secret');
  assert.deepEqual(frames, [
    { event: 'snapshot-required', data: { eventCursor: 4 } },
    { event: 'run.updated', data: { ids: ['run-1'] } },
  ]);
});
