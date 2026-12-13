import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { permissionLevels } from './permission-levels.js';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const routes = readFileSync(new URL('../companion/claude-routes.mjs', import.meta.url), 'utf8');

function optionValues(id) {
  const select = html.match(new RegExp(`<select[^>]*id="${id}"[^>]*data-permission-provider="([^"]+)"`));
  assert.ok(select, `${id} is wired to the shared permission choices`);
  assert.equal(select[1], 'claude');
  return permissionLevels(select[1]).map((level) => level.value);
}

test('every Claude permission option is a mode the companion accepts', () => {
  const accepted = routes
    .match(/PERMISSION_MODES = \[([^\]]+)\]/)[1]
    .match(/'([^']+)'/g)
    .map((v) => v.slice(1, -1));
  const options = optionValues('claude-permission');
  assert.deepEqual([...options].sort(), [...accepted].sort());
  for (const value of options) assert.ok(accepted.includes(value), `${value} is accepted`);
});

test('the three provider permission levels live in Settings > Permissions', () => {
  const pane = html.slice(html.indexOf('id="pane-permissions"'));
  for (const id of ['codex-permission-mode', 'claude-permission', 'opencode-permission-mode']) {
    assert.ok(pane.slice(0, pane.indexOf('id="pane-', 20)).includes(`id="${id}"`), `${id} is in the pane`);
  }
});

test('a closed permission menu stays hidden: no rule gives it a display without :popover-open', () => {
  const css = readFileSync(new URL('./permission-chip.css', import.meta.url), 'utf8');
  assert.match(css, /\.permission-menu:not\(:popover-open\)\s*\{\s*display:\s*none\s*!important/);
  for (const rule of css.matchAll(/(^|\})\s*([^{}]*\.permission-menu[^{}]*)\{([^}]*)\}/g)) {
    const [, , selector, body] = rule;
    if (/display\s*:\s*(?!none)/.test(body) && !/permission-option/.test(selector))
      assert.match(selector, /:popover-open/, `${selector.trim()} must only apply while open`);
  }
});
