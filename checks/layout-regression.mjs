import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import jpeg from 'jpeg-js';

// Local preview layout gate. `--update` reviews a new baseline; normal runs
// compare compact visual fingerprints and save screenshots on failure.
// `--inject-defect` proves that a collapsed dock pane fails the same gate.
const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const update = process.argv.includes('--update');
const injectDefect = process.argv.includes('--inject-defect');
const baselines = new URL('./layout-baselines/', import.meta.url);
const results = new URL('./layout-results/', import.meta.url);
const companion = 'http://127.0.0.1:4174';
const token = 'layout-fixture-token';
const pages = ['home', 'chat', 'runs', 'sessions', 'agents', 'tools', 'voice', 'feedback', 'guide', 'profile', 'settings'];
const sizes = [[1440, 900], [1100, 760], [900, 700], [620, 580]];
const paneKinds = ['sessions', 'runs', 'tools', 'voice'];
const scenarios = [];
for (const [width, height] of sizes) for (const count of [0, 1, 2, 3, 4]) {
  for (const orientation of ['side', 'stacked']) for (const browserOpen of [false, true]) {
    for (const sidebarCollapsed of [false, true]) scenarios.push({
      name: `${width}-p${count}-${orientation}-b${Number(browserOpen)}-s${Number(sidebarCollapsed)}`,
      width, height, panes: paneKinds.slice(0, count), orientation, browserOpen, sidebarCollapsed,
    });
  }
}
const selectedScenarios = injectDefect
  ? scenarios.filter(item => item.width === 1440 && item.panes.length === 2 && item.orientation === 'side' && !item.browserOpen && !item.sidebarCollapsed)
  : scenarios.filter(item => !process.env.INTELLI_LINK_LAYOUT_ONLY || item.name === process.env.INTELLI_LINK_LAYOUT_ONLY);

function fingerprint(buffer) {
  const source = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true });
  const width = 160;
  const height = 100;
  const sample = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const fromX = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / width));
    const fromY = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / height));
    const from = (fromY * source.width + fromX) * 4;
    const to = (y * width + x) * 4;
    sample.data.set(source.data.subarray(from, from + 4), to);
  }
  return sample;
}

async function compare(name, fullScreenshot) {
  const actual = fingerprint(fullScreenshot);
  const path = new URL(`${name}.png`, baselines);
  if (update) {
    await writeFile(path, PNG.sync.write(actual));
    return null;
  }
  let expected;
  try { expected = PNG.sync.read(await readFile(path)); }
  catch { return `${name}: missing reviewed baseline (run --update, inspect images, then commit)`; }
  const diff = new PNG({ width: actual.width, height: actual.height });
  const changed = pixelmatch(expected.data, actual.data, diff.data, actual.width, actual.height, { threshold: 0.08 });
  const ratio = changed / (actual.width * actual.height);
  if (ratio <= 0.01) return null;
  await writeFile(new URL(`${name}-actual.jpg`, results), fullScreenshot);
  await writeFile(new URL(`${name}-diff.png`, results), PNG.sync.write(diff));
  return `${name}: visual layout differs by ${(ratio * 100).toFixed(1)}% (limit 1%)`;
}

function inspectLayout(pageName) {
  const split = document.querySelector('#main-split');
  const main = split?.querySelector('.view-stack');
  const view = document.querySelector(`#view-${pageName}`);
  const panes = [...(split?.querySelectorAll('.dock-pane') || [])];
  const width = element => Math.round(element?.getBoundingClientRect().width || 0);
  return {
    viewVisible: !!view && getComputedStyle(view).display !== 'none' && !view.hidden,
    mainWidth: width(main), paneWidths: panes.map(width),
    squeeze: split?.dataset.fit === 'squeeze',
    scrollWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth,
  };
}

await mkdir(baselines, { recursive: true });
await mkdir(results, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const failures = [];
const start = performance.now();
let captured = 0;
let nextScenario = 0;
async function worker() {
  while (nextScenario < selectedScenarios.length) {
    const scenario = selectedScenarios[nextScenario++];
    let context;
    try {
    context = await browser.newContext({ viewport: { width: scenario.width, height: scenario.height }, deviceScaleFactor: 0.5, reducedMotion: 'reduce' });
    await context.addInitScript(({ panes, orientation, token, sidebarCollapsed }) => {
      localStorage.clear();
      localStorage.setItem('il-onboarded', '1');
      localStorage.setItem('il-theme', 'obsidian');
      localStorage.setItem('il-density', 'comfortable');
      localStorage.setItem('il-last-page', 'home');
      localStorage.setItem('il-sidebar', sidebarCollapsed ? 'collapsed' : 'expanded');
      localStorage.setItem('il-pane-layout', JSON.stringify({ orientation, panes: panes.map(kind => ({ kind, width: 400 })), focused: panes[0] || '' }));
      sessionStorage.setItem('factory-token', token);
    }, { panes: scenario.panes, orientation: scenario.orientation, sidebarCollapsed: scenario.sidebarCollapsed, token });
    const page = await context.newPage();
    page.on('pageerror', error => failures.push(`${scenario.name}: ${error.message}`));
    await page.route(`${companion}/**`, route => {
      const url = new URL(route.request().url());
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const data = url.pathname === '/health' ? { ok: true, service: 'intelli-link-companion' }
        : url.pathname === '/pair-token' ? { token, service: 'intelli-link-companion' }
          : url.pathname === '/threads' ? { data: [] }
            : url.pathname === '/runs' ? { runs: [] }
              : { data: [] };
      return route.fulfill({ json: data, headers });
    });
    await page.route(new URL('/preview/start', base).href, route => route.fulfill({ json: { ready: true } }));
    await page.goto(new URL('#home', base).href, { waitUntil: 'domcontentloaded' });
    await page.locator('#splash').waitFor({ state: 'detached', timeout: 15_000 });
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
    if (injectDefect) {
      await page.addStyleTag({ content: '#window .pane-dock>.dock-pane{width:0!important;min-width:0!important;flex:0 0 0!important}' });
    }
    for (const pageName of injectDefect ? ['chat'] : pages) {
      const pageStart = performance.now();
      await page.evaluate(name => { location.hash = `#${name}`; }, pageName);
      await page.locator(`#view-${pageName}`).waitFor({ state: 'visible', timeout: 10_000 });
      const navigated = performance.now();
      const browserVisible = await page.locator('#window').evaluate(el => el.classList.contains('browser-open'));
      if (browserVisible !== scenario.browserOpen) await page.locator('#tb-browser-btn').click();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const name = `${scenario.name}-${pageName}`;
      const layout = await page.evaluate(inspectLayout, pageName);
      const sidebar = await page.locator('#window').evaluate(el => ({ visible: !el.classList.contains('side-hidden') && !el.classList.contains('side-narrow'), narrow: el.classList.contains('side-narrow') }));
      const browserOpen = await page.locator('#window').evaluate(el => el.classList.contains('browser-open'));
      if (!layout.viewVisible || layout.paneWidths.length !== scenario.panes.length ||
          (!sidebar.narrow && sidebar.visible === scenario.sidebarCollapsed) || browserOpen !== scenario.browserOpen ||
          (scenario.panes.length && !layout.squeeze && pageName !== 'settings' && (layout.mainWidth < 360 || layout.paneWidths.some(width => width < 360))) ||
          layout.paneWidths.some(width => width < 1) || layout.scrollWidth > layout.viewportWidth + 4) {
        failures.push(`${name}: ${JSON.stringify(layout)}`);
      }
      const screenshot = await page.screenshot({ type: 'jpeg', quality: 75, animations: 'disabled', caret: 'hide' });
      const capturedAt = performance.now();
      const mismatch = await compare(name, screenshot);
      if (process.env.INTELLI_LINK_LAYOUT_PROFILE) console.log(`${name}: nav ${(navigated-pageStart).toFixed(0)}ms screenshot ${(capturedAt-navigated).toFixed(0)}ms compare ${(performance.now()-capturedAt).toFixed(0)}ms`);
      if (mismatch) failures.push(mismatch);
      captured++;
    }
    } catch (error) {
      failures.push(`${scenario.name}: ${error.message.split('\n')[0]}`);
    } finally {
      await context?.close();
    }
  }
}
try {
  await Promise.all(Array.from({ length: 8 }, worker));
} finally {
  await browser.close();
}
const seconds = (performance.now() - start) / 1000;
console.log(`Layout screenshots: ${captured} states in ${seconds.toFixed(1)}s`);
for (const failure of failures.slice(0, 30)) console.error(failure);
if (failures.length > 30) console.error(`... ${failures.length - 30} more failures`);
assert(seconds < 300, `layout suite took ${seconds.toFixed(1)}s (limit 300s)`);
assert.equal(failures.length, 0, `${failures.length} layout regression(s)`);
