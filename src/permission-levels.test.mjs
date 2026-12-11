import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentLevel, permissionLevels, permissionMenuMarkup } from './permission-levels.js';

test('each provider offers its own levels, safest first', () => {
  assert.deepEqual(
    permissionLevels('claude').map((l) => l.value),
    ['manual', 'acceptEdits', 'auto', 'bypassPermissions', 'plan'],
  );
  assert.deepEqual(
    permissionLevels('codex').map((l) => l.value),
    ['ask', 'auto', 'full'],
  );
  assert.deepEqual(
    permissionLevels('opencode').map((l) => l.value),
    ['ask', 'auto'],
  );
  assert.deepEqual(permissionLevels('other'), []);
});

test('the current level falls back to the provider default for unknown values', () => {
  assert.equal(currentLevel('claude', 'bypassPermissions').label, 'Full');
  assert.equal(currentLevel('claude', 'default').value, 'acceptEdits');
  assert.equal(currentLevel('codex', undefined).value, 'ask');
  assert.equal(currentLevel('nope', 'ask'), null);
});

test('the menu marks the current level', () => {
  const html = permissionMenuMarkup('codex', 'auto', String);
  assert.match(html, /data-level="auto"[^>]*aria-checked="true"/);
  assert.match(html, /data-level="ask"[^>]*aria-checked="false"/);
});

test('a level set outside the app is shown as it is, not as the default', async () => {
  const { currentLevel } = await import('./permission-levels.js');
  assert.equal(currentLevel('claude', 'dontAsk').label, 'dontAsk');
  assert.equal(currentLevel('claude', undefined).value, 'acceptEdits');
});
