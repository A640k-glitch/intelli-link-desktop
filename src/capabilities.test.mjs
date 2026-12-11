import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCapabilities } from './capabilities.js';

test('companion capability status preserves disabled and enabled records', () => {
  const records = normalizeCapabilities({
    capabilities: [
      { name: 'Inactive MCP server', type: 'tool', active: false },
      { name: 'Inactive plugin', type: 'plugin', active: false },
      { name: 'Available skill', type: 'skill', active: true },
    ],
  });
  assert.deepEqual(
    records.map(({ active }) => active),
    [false, false, true],
  );
});

test('legacy capability status formats remain supported', () => {
  const records = normalizeCapabilities([
    { name: 'Disabled', enabled: false },
    { name: 'Ready', status: 'ready' },
    { name: 'Disconnected', status: 'disconnected' },
    { name: 'Unspecified' },
  ]);
  assert.deepEqual(
    records.map(({ active }) => active),
    [false, true, false, true],
  );
});
