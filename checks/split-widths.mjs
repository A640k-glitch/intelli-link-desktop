import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Split panes open equal, but a width the user drags afterwards is kept and
// comes back as it was after a refresh or restart.
// Requires `npm run preview` (http://127.0.0.1:8899, or set INTELLI_LINK_BASE).
// Companion calls are stubbed.

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const COMPANION = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1900, height: 900 } });
const page = await context.newPage();
page.on('pageerror', error => console.error('pageerror:', error.message));
await page.addInitScript(() => {
  if (sessionStorage.getItem('split-widths-check')) return;
  sessionStorage.setItem('split-widths-check', '1');
  localStorage.clear();
  localStorage.setItem('il-onboarded', '1');
  localStorage.setItem('il-last-page', 'home');
  localStorage.setItem('il-pane-layout', JSON.stringify({ orientation: 'side', panes: [{ kind: 'sessions', width: 400 }, { kind: 'runs', width: 520 }], focused: 'runs' }));
});
await page.route(`${COMPANION}/**`, route => route.fulfill({ json: { data: [] } }));
await page.route(`${COMPANION}/health`, route => route.fulfill({ json: { ok: true, service: 'intelli-link-companion' } }));
await page.route(`${COMPANION}/pair-token`, route => route.fulfill({ json: { ok: true, token: 'check-token', service: 'intelli-link-companion' } }));

const widths = () => page.evaluate(() => [...document.querySelectorAll('#pane-dock .dock-pane')].map(pane => Math.round(pane.getBoundingClientRect().width)));
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('il-pane-layout')).panes.map(pane => pane.width));
async function load() {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.locator('#pane-dock .dock-pane').nth(1).waitFor({ timeout: 15000 });
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 15000 });
  await page.waitForTimeout(300);
}
try {
  await load();
  assert.deepEqual(await widths(), [400, 520], 'saved widths are restored, not shared out again');

  // Drag the first divider 60px left: the first pane grows, the second keeps its width.
  const handle = page.locator('#pane-dock .dock-pane').first().locator('.dock-resize');
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 2, y, { steps: 1 });
  await page.mouse.move(x - 60, y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const dragged = await widths();
  assert.ok(dragged[0] > 440 && dragged[0] <= 470, `the first pane grew (${dragged[0]})`);
  assert.equal(dragged[1], 520, 'the second pane keeps its width');
  assert.deepEqual(await saved(), dragged, 'the dragged widths are saved');

  await load();
  assert.deepEqual(await widths(), dragged, 'dragged widths survive a reload');
  console.log('ok - split widths the user dragged survive a reload');
} finally {
  await browser.close();
}
