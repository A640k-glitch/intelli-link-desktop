import assert from 'node:assert/strict';
import test from 'node:test';
import { capabilityFile, definitionText, normalizeCapabilities } from './capabilities.js';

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

test('a capability with no file says so instead of opening an empty editor', () => {
  assert.deepEqual(capabilityFile({ type: 'tool', path: '' }), {
    path: '',
    format: '',
    error: 'This capability has no definition file to open.',
  });
  assert.deepEqual(capabilityFile({ type: 'skill', raw: { path: 'C:\\lib\\review\\SKILL.md' } }), {
    path: 'C:\\lib\\review\\SKILL.md',
    format: 'MD',
    error: '',
  });
  assert.deepEqual(capabilityFile({ type: 'tool', path: 'C:\\lib\\tool' }), {
    path: 'C:\\lib\\tool',
    format: 'TEXT',
    error: '',
  });
});

test('a definition reply without text is refused, not shown as an empty file', () => {
  assert.equal(definitionText({ content: 'a\r\nb' }), 'a\r\nb');
  assert.equal(definitionText({ content: '' }), '');
  for (const reply of [{}, { data: [] }, { content: 42 }, null]) {
    assert.throws(() => definitionText(reply), /did not send this file/);
  }
});
