import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Every workspace page must remain usable with two docked panes, beside it or
// under it. Uses the running preview and companion; no data is changed.
const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const pages = ['home', 'chat', 'runs', 'sessions', 'agents', 'tools', 'voice', 'feedback', 'guide', 'profile', 'settings'];
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const failures = [];

for (const orientation of ['side', 'stacked']) for (const scenario of [
  { width: 1440, height: 900, zoom: 100 },
  { width: 900, height: 700, zoom: 100 },
  { width: 620, height: 580, zoom: 100 },
  { width: 1440, height: 900, zoom: 125 },
]) {
  const label = `${orientation}/${scenario.width}x${scenario.height}@${scenario.zoom}`;
  const context = await browser.newContext({ viewport: { width: scenario.width, height: scenario.height } });
  await context.addInitScript(({ mode, zoom }) => {
    if (sessionStorage.getItem('split-pages-check')) return;
    sessionStorage.setItem('split-pages-check', '1');
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-theme', 'glass');
    localStorage.setItem('il-zoom', String(zoom));
    localStorage.setItem('il-pane-layout', JSON.stringify({
      orientation: mode,
      panes: [{ kind: 'terminal', width: 400 }, { kind: 'runs', width: 400 }],
      focused: 'runs',
    }));
  }, { mode: orientation, zoom: scenario.zoom });
  const page = await context.newPage();
  page.on('pageerror', error => failures.push(`${label}: ${error.message}`));
  await page.goto(new URL('#profile', base).href);
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 30000 });
  for (const name of pages) {
    // Runs is docked in this fixture; check it after reopening with other panes.
    if (name === 'runs') continue;
    await page.evaluate(hash => { location.hash = hash; }, `#${name}`);
    await page.locator(`#view-${name}`).waitFor({ state: 'visible', timeout: 10000 });
    const state = await page.evaluate(name => {
      const split = document.querySelector('#main-split');
      const stack = split.querySelector('.view-stack');
      const view = document.querySelector(`#view-${name}`);
      const box = view.getBoundingClientRect();
      const zoom = parseFloat(document.body.style.zoom) || 1;
      const panes = [...split.querySelectorAll('.dock-pane')].map(pane => Math.round(pane.getBoundingClientRect().width / zoom));
      const main = document.querySelector('.app-body > .main');
      const profileGrid = view.querySelector('.profile-grid');
      return {
        paneCount: split.querySelectorAll('.dock-pane').length,
        overflow: Math.max(0, Math.round(stack.scrollWidth - stack.clientWidth)),
        width: Math.round(box.width / zoom),
        panes,
        workspaceWidth: split.scrollWidth,
        scrollPortWidth: main.clientWidth,
        scrollRange: main.scrollWidth - main.clientWidth,
        gridColumns: profileGrid && getComputedStyle(profileGrid).gridTemplateColumns.split(' ').length,
      };
    }, name);
    if (state.paneCount !== 2 || state.width < 360 || state.panes.some(width => width < 360) ||
        (state.workspaceWidth > state.scrollPortWidth + 4 && state.scrollRange < state.workspaceWidth - state.scrollPortWidth - 4) ||
        state.overflow > 4 ||
        (name === 'profile' && orientation === 'side' && state.gridColumns !== 1)) {
      failures.push(`${label}/${name}: ${JSON.stringify(state)}`);
    }
  }
  if (orientation === 'side' && scenario.width === 1440 && scenario.zoom === 100) {
    await page.evaluate(() => { location.hash = '#chat'; });
    await page.locator('#view-chat').waitFor({ state: 'visible' });
    await page.click('#tb-browser-btn');
    await page.waitForTimeout(150);
    const chatWithBrowser = await page.evaluate(() => {
      const view = document.querySelector('#view-chat');
      const transcript = document.querySelector('#direct-chat');
      const drawer = document.querySelector('#browser-sidebar');
      const body = document.querySelector('#window > .app-body');
      return {
        chatWidth: Math.round(view.getBoundingClientRect().width),
        transcriptWidth: Math.round(transcript.getBoundingClientRect().width),
        compactHistory: document.querySelector('#chat-split').classList.contains('history-compact'),
        drawerHeight: Math.round(drawer.getBoundingClientRect().height),
        bodyHeight: Math.round(body.getBoundingClientRect().height),
      };
    });
    if (!chatWithBrowser.compactHistory || chatWithBrowser.transcriptWidth < 300 ||
        Math.abs(chatWithBrowser.drawerHeight - chatWithBrowser.bodyHeight) > 4) {
      failures.push(`${label}/chat+browser: ${JSON.stringify(chatWithBrowser)}`);
    }
    await page.click('#tb-browser-btn');
  }
  await page.evaluate(mode => {
    localStorage.setItem('il-pane-layout', JSON.stringify({
      orientation: mode,
      panes: [{ kind: 'terminal', width: 400 }, { kind: 'chat:new', width: 400 }],
      focused: 'chat:new',
    }));
  }, orientation);
  await page.goto(new URL('#runs', base).href);
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 30000 });
  const runsState = await page.evaluate(() => ({
    shown: !document.querySelector('#view-runs').hidden,
    paneCount: document.querySelectorAll('#pane-dock .dock-pane').length,
    overflow: Math.max(0, document.querySelector('.view-stack').scrollWidth - document.querySelector('.view-stack').clientWidth),
  }));
  if (!runsState.shown || runsState.paneCount !== 2 || runsState.overflow > 4) {
    failures.push(`${label}/runs: ${JSON.stringify(runsState)}`);
  }
  if (orientation === 'stacked' && scenario.width === 1440 && scenario.zoom === 100) for (const count of [3, 4]) {
    const gridContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await gridContext.addInitScript(n => {
      const kinds = ['terminal', 'runs', 'sessions', 'tools'].slice(0, n);
      localStorage.setItem('il-onboarded', '1');
      localStorage.setItem('il-theme', 'glass');
      localStorage.setItem('il-pane-layout', JSON.stringify({ orientation: 'stacked', panes: kinds.map(kind => ({ kind, width: 400 })), focused: kinds[0] }));
    }, count);
    const gridPage = await gridContext.newPage();
    await gridPage.goto(new URL('#profile', base).href);
    await gridPage.locator('#splash').waitFor({ state: 'detached', timeout: 30000 });
    const cells = await gridPage.evaluate(() => [...document.querySelectorAll('#main-split > .view-stack, #pane-dock > .dock-pane')].map(el => {
      const box = el.getBoundingClientRect();
      return { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) };
    }));
    const correct = count === 3
      ? cells.length === 4 && cells[0].y === cells[1].y && cells[0].x < cells[1].x && cells[2].y > cells[0].y && cells[2].x < cells[3].x
      : cells.length === 5 && cells[0].w > cells[1].w && cells[1].y === cells[2].y && cells[3].y === cells[4].y && cells[3].y > cells[1].y;
    if (!correct) failures.push(`stacked/${count + 1} views: ${JSON.stringify(cells)}`);
    await gridContext.close();
  }
  await context.close();
}
await browser.close();
assert.deepEqual(failures, []);
console.log('split page layouts passed in side and stacked modes');
