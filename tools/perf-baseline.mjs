import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Preview-only baseline. No provider process or installer is started.
// Run: npm run preview (serves src/ on 127.0.0.1:8899), then
//   npm run perf:baseline -- --soak-minutes=0   (quick, ~20 s)
//   npm run perf:baseline                       (default 60-minute JS heap soak)
// Needs Google Chrome; companion calls are stubbed in-page, so the real
// service on 4174 is never hit. Results land in checks/perf-results/ (ignored).
const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const companion = new URL('http://127.0.0.1:4174/');
const soakMinutes = Number(process.argv.find((arg) => arg.startsWith('--soak-minutes='))?.split('=')[1] ?? 60);
assert(Number.isFinite(soakMinutes) && soakMinutes >= 0, 'soak minutes must be non-negative');
const now = new Date().toISOString();
const threadId = '11111111-1111-4111-8111-111111111111';
const chatMessages = Array.from({ length: 2000 }, (_, index) => ({
  id: `perf-${index}`,
  role: index % 2 ? 'assistant' : 'user',
  text: `Fixture message ${index + 1}. A short paragraph for repeatable rendering.`,
  at: '2026-01-01T00:00:00.000Z',
}));
const runStarted = new Date(Date.now() - 60_000).toISOString();
const runs = Array.from({ length: 8 }, (_, index) => ({
  id: `perf-run-${index + 1}`,
  title: `Fixture agent ${index + 1}`,
  state: 'working',
  provider: 'codex',
  model: 'fixture-model',
  cwd: 'C:\\perf-fixture',
  startedAt: runStarted,
  commands: [],
  output: '',
}));
let runPolls = 0;

function percentile(values, percentage) {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * percentage) - 1] * 100) / 100;
}

function summary(values) {
  assert(values.length, 'metric has no samples');
  return { samples: values.length, medianMs: percentile(values, 0.5), p95Ms: percentile(values, 0.95) };
}

async function fixturePage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.__perfTrace = [];
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-theme', 'glass');
    localStorage.setItem('il-density', 'comfortable');
    localStorage.setItem('il-last-page', 'home');
    localStorage.setItem('il-session', '11111111-1111-4111-8111-111111111111');
    sessionStorage.setItem('factory-token', 'perf-fixture-token');
  });
  await page.route(`${companion.origin}/**`, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    let payload = {};
    if (url.pathname === '/health') payload = { ok: true };
    else if (url.pathname === '/pair-token') payload = { token: 'perf-fixture-token' };
    else if (url.pathname === '/threads')
      payload = { data: [{ id: threadId, provider: 'codex', name: 'Performance fixture' }] };
    else if (url.pathname === '/chat') {
      const end = Math.min(
        chatMessages.length,
        Math.max(0, Number(url.searchParams.get('before')) || chatMessages.length),
      );
      const start = Math.max(0, end - 160);
      payload = {
        threadId,
        provider: 'codex',
        model: 'fixture',
        state: 'idle',
        messages: chatMessages.slice(start, end),
        messageCount: chatMessages.length,
        messageStart: start,
        messageEnd: end,
        hasEarlierMessages: start > 0,
      };
    } else if (url.pathname === '/capabilities') payload = { data: [] };
    else if (url.pathname === '/providers') payload = { data: [] };
    else if (url.pathname === '/runs') {
      runPolls++;
      payload = {
        runs: runs.map((run) => ({
          ...run,
          output: `Update ${runPolls}`,
          steps: [{ title: `Step ${runPolls}`, state: 'running' }],
        })),
      };
    } else if (url.pathname === '/schedules') payload = { schedules: [] };
    return route.fulfill({ json: payload, headers });
  });
  return { context, page, errors };
}

async function navigate(page) {
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#window').waitFor({ state: 'visible', timeout: 15_000 });
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 15_000 });
}

async function clickAndPaint(page, selector) {
  return page.evaluate(async (target) => {
    const button = document.querySelector(target);
    if (!button) throw Error(`Missing ${target}`);
    const start = performance.now();
    button.click();
    document.querySelector('#window').getBoundingClientRect();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now() - start;
  }, selector);
}

async function heapBytes(cdp) {
  const heap = await cdp.send('Runtime.getHeapUsage');
  return { used: heap.usedSize, total: heap.totalSize };
}

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
let context;
try {
  const cold = [];
  for (let i = 0; i < 3; i++) {
    const fixture = await fixturePage(browser);
    await fixture.page.goto(base, { waitUntil: 'domcontentloaded' });
    await fixture.page.locator('#window').waitFor({ state: 'visible', timeout: 15_000 });
    cold.push(await fixture.page.evaluate(() => performance.now()));
    assert.deepEqual(fixture.errors, [], 'cold start page errors');
    await fixture.context.close();
  }

  const fixture = await fixturePage(browser);
  ({ context } = fixture);
  const { page, errors } = fixture;
  await navigate(page);
  await page.locator('button.nav-item[data-view="settings"]').click();
  await page.locator('a[data-tab="appearance"]').click();
  const theme = [],
    density = [];
  for (let i = 0; i < 10; i++) {
    theme.push(await clickAndPaint(page, `.theme-card[data-theme-val="${i % 2 ? 'glass' : 'white'}"]`));
    density.push(await clickAndPaint(page, `[data-density-val="${i % 2 ? 'comfortable' : 'compact'}"]`));
  }

  const transcriptStart = await page.evaluate(() => performance.now());
  await page.locator('a.nav-item[data-view="chat"]').evaluate((button) => button.click());
  await page.locator('#chat-history-older').waitFor({ timeout: 15_000 });
  const transcript = await page.evaluate(
    (start) => ({
      openedMs: performance.now() - start,
      visibleRows: document.querySelectorAll('#chat-transcript .chat-msg').length,
      firstMessage: document.querySelector('#chat-transcript .chat-msg')?.textContent || '',
      trace: window.__perfTrace.slice(-8),
    }),
    transcriptStart,
  );
  assert.equal(transcript.visibleRows, 160, 'transcript must keep a bounded visible page');
  assert.match(transcript.firstMessage, /Fixture message 1841/);
  console.log(`transcript open ${Math.round(transcript.openedMs)} ms, ${transcript.visibleRows} rows`);

  await page.locator('a.nav-item[data-view="runs"]').evaluate((button) => button.click());
  await page.locator('#run-list .run-row').first().waitFor({ timeout: 10_000 });
  assert.equal(await page.locator('#run-list .run-row').count(), 8, 'eight run cards required');
  const pollsBefore = runPolls;
  const frames = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const samples = [];
        let previous = 0;
        const end = performance.now() + 12_000;
        function sample(time) {
          if (previous) samples.push(time - previous);
          previous = time;
          if (time < end) requestAnimationFrame(sample);
          else resolve(samples);
        }
        requestAnimationFrame(sample);
      }),
  );
  // Step 6 replaced short polling with pushed events, so the poll count is recorded, not required.

  const cdp = await context.newCDPSession(page);
  const memoryStart = await heapBytes(cdp);
  const soakMs = soakMinutes * 60_000;
  const soakStarted = Date.now();
  const memorySamples = [{ minute: 0, ...memoryStart }];
  while (Date.now() - soakStarted < soakMs) {
    await page.waitForTimeout(Math.min(60_000, soakMs - (Date.now() - soakStarted)));
    memorySamples.push({
      minute: Math.round(((Date.now() - soakStarted) / 60_000) * 100) / 100,
      ...(await heapBytes(cdp)),
    });
    console.log(
      `soak ${memorySamples.at(-1).minute}/${soakMinutes} min; JS heap ${(memorySamples.at(-1).used / 1048576).toFixed(1)} MiB`,
    );
  }
  assert.deepEqual(errors, [], 'performance fixture page errors');
  const result = {
    measuredAt: now,
    base,
    viewport: '1440x900',
    browser: browser.version(),
    scope: 'Chromium browser preview with stubbed companion; no native process or real agents',
    coldStartToVisible: summary(cold),
    themeClickToTwoFrames: summary(theme),
    densityClickToTwoFrames: summary(density),
    transcript2000: transcript,
    eightChangingRunCards: { ...summary(frames), polls: runPolls - pollsBefore },
    jsHeap: { durationMinutes: soakMinutes, samples: memorySamples },
  };
  await mkdir('checks/perf-results', { recursive: true });
  const path = `checks/perf-results/baseline-${now.replace(/[:.]/g, '-')}.json`;
  await writeFile(path, `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify({ path, ...result }, null, 2));
} finally {
  await context?.close();
  await browser.close();
}
