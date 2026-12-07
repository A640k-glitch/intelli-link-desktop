import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

// UI check for split view (Figma v2 "Split menu"): the Layout choices, the
// pane toggles, the Terminal pane against the real companion, stacked mode
// and Close split. Requires a preview with its companion running, e.g.
// `npm run preview` (http://127.0.0.1:8899, or set INTELLI_LINK_BASE).
// INTELLI_LINK_SHOTS=<folder> saves screenshots; INTELLI_LINK_CHROME=<exe>
// picks the browser binary (default: installed Chrome).

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const SHOTS = process.env.INTELLI_LINK_SHOTS || '';
const THEME = process.env.INTELLI_LINK_THEME || 'white';
const launch = process.env.INTELLI_LINK_CHROME ? { executablePath: process.env.INTELLI_LINK_CHROME } : { channel: 'chrome' };
const browser = await chromium.launch({ headless: true, ...launch });
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(theme => {
  if (!sessionStorage.getItem('split-check')) {
    localStorage.removeItem('il-pane-layout');
    sessionStorage.setItem('split-check', '1');
  }
  localStorage.setItem('il-theme', theme);
}, THEME);
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const shot = async name => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${THEME}-${name}.png` }); };

await page.goto(new URL('#chat', BASE).href);
await page.waitForFunction(() => /online/i.test(document.querySelector('#tb-status')?.textContent || ''), null, { timeout: 30000 });

async function openMenu() {
  if (await page.locator('#split-menu').isHidden()) await page.click('#tb-split-btn');
  await page.locator('#split-menu').waitFor({ state: 'visible' });
}
const toggle = kind => page.locator(`#split-menu [data-split-toggle="${kind}"]`);
const layoutChoice = value => page.locator(`#split-menu [data-split-layout="${value}"]`);

// The menu shows Layout and Panes as in Figma, side by side chosen.
await openMenu();
const captions = await page.locator('#split-menu .popmenu-caption').allTextContents();
assert.deepEqual(captions.slice(0, 4), ['Layout', 'Panes', 'Pages', 'Chats']);
assert.equal(await layoutChoice('side').getAttribute('aria-checked'), 'true');
assert.equal(await toggle('terminal').getAttribute('aria-checked'), 'false');
await shot('split-menu');

// Terminal toggle docks a terminal; the menu stays open and shows it on.
await toggle('terminal').click();
assert.equal(await toggle('terminal').getAttribute('aria-checked'), 'true');
await toggle('runs').click();
assert.equal(await toggle('runs').getAttribute('aria-checked'), 'true');
await page.keyboard.press('Escape');
const terminal = page.locator('.dock-pane.is-terminal');
await terminal.waitFor();
await page.waitForFunction(() => document.querySelector('.dock-pane.is-terminal .term-prompt')?.textContent.includes('›'));

// A command runs in the chat folder and its output appears.
const input = terminal.locator('.term-input input');
await input.fill('echo split-check-ok');
await input.press('Enter');
await page.waitForFunction(() => [...document.querySelectorAll('.dock-pane.is-terminal .term-entry[data-state="done"] .term-output')].some(pre => pre.textContent.includes('split-check-ok')), null, { timeout: 20000 });
const firstCommand = terminal.locator('.term-entry[data-state="done"]').first();
assert.equal(await firstCommand.getAttribute('open'), null, 'completed commands start collapsed');
assert.equal(await firstCommand.locator('summary').evaluate(el => getComputedStyle(el).position), 'sticky', 'the command header stays in view');
await firstCommand.locator('summary').click();
assert.notEqual(await firstCommand.getAttribute('open'), null, 'the command output can be expanded');
await firstCommand.locator('summary').click();

// A failing command shows its exit code; Up recalls history.
await input.fill('exit 3');
await input.press('Enter');
await terminal.locator('.term-entry[data-state="failed"] .term-state', { hasText: 'Exit code 3' }).waitFor({ timeout: 20000 });
await input.press('ArrowUp');
assert.equal(await input.inputValue(), 'exit 3');
await input.fill('');

// cd changes the prompt folder; a missing folder is refused.
const before = await terminal.locator('.term-prompt').getAttribute('title');
await input.fill('cd ..');
await input.press('Enter');
await page.waitForFunction(prev => document.querySelector('.dock-pane.is-terminal .term-prompt')?.title !== prev, before);
await input.fill('cd no-such-folder-here');
await input.press('Enter');
await page.waitForFunction(() => [...document.querySelectorAll('.dock-pane.is-terminal .term-output')].some(pre => pre.textContent.includes('No such folder')));

// A long command can be stopped with Ctrl C.
await input.fill(process.platform === 'win32' ? 'Start-Sleep 30' : 'sleep 30');
await input.press('Enter');
await terminal.locator('.term-entry[data-state="running"]').waitFor();
assert.equal(await terminal.locator('[data-term-stop]').isVisible(), true);
await input.press('Control+c');
await terminal.locator('.term-entry[data-state="stopped"]').waitFor({ timeout: 15000 });
await shot('split-side-terminal');

// Side by side: panes sit to the right of the main view.
const mainBox = await page.locator('#main-split > .view-stack').boundingBox();
const termBox = await terminal.boundingBox();
assert.ok(termBox.x >= mainBox.x + mainBox.width, 'side panes are right of the main view');

// Three total views: the main view stays full-height on the left; the two
// companion panes share the height on its right.
await openMenu();
await layoutChoice('stacked').click();
assert.equal(await layoutChoice('stacked').getAttribute('aria-checked'), 'true');
await page.keyboard.press('Escape');
const stackedMain = await page.locator('#main-split > .view-stack').boundingBox();
const stackedTerm = await terminal.boundingBox();
const stackedRuns = await page.locator('.dock-pane[data-pane-kind="runs"]').boundingBox();
assert.ok(stackedTerm.x >= stackedMain.x + stackedMain.width - 2, 'stacked panes are right of the main view');
assert.ok(stackedRuns.y >= stackedTerm.y + stackedTerm.height - 2, 'the right panes are stacked');
assert.ok(Math.abs(stackedTerm.width - stackedRuns.width) < 2, 'the right panes share one width');
// Its output survived the layout change.
assert.ok((await terminal.locator('.term-log').textContent()).includes('split-check-ok'));

// Dragging the lower right pane's top edge makes it taller.
const handle = page.locator('.dock-pane[data-pane-kind="runs"] .dock-resize');
const hb = await handle.boundingBox();
const dockBefore = (await page.locator('.dock-pane[data-pane-kind="runs"]').boundingBox()).height;
await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
await page.mouse.down();
await page.mouse.move(hb.x + hb.width / 2, hb.y - 80, { steps: 5 });
await page.mouse.up();
const dockAfter = (await page.locator('.dock-pane[data-pane-kind="runs"]').boundingBox()).height;
assert.ok(dockAfter > dockBefore + 60, `lower stacked pane grows when dragged (${dockBefore} → ${dockAfter})`);
await shot('split-stacked');

// The layout and orientation survive a reload.
await page.reload();
await page.waitForFunction(() => /online/i.test(document.querySelector('#tb-status')?.textContent || ''), null, { timeout: 30000 });
await page.locator('#main-split.is-stacked .dock-pane.is-terminal').waitFor();

// Close split closes every pane and keeps the orientation for next time.
await page.keyboard.press('Control+Shift+Backslash');
await page.waitForFunction(() => document.querySelector('#pane-dock')?.hidden);
await openMenu();
assert.equal(await layoutChoice('stacked').getAttribute('aria-checked'), 'true');
assert.equal(await page.locator('#split-menu [data-split-close-all]').getAttribute('aria-disabled'), 'true');
await layoutChoice('side').click();
await page.keyboard.press('Escape');

assert.deepEqual(errors, [], 'no page errors');
await browser.close();
console.log('split-view check passed');
