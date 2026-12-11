import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

// UI checks for the sidebar's Recent list, the chat history pane, Sessions
// and Agent runs. Requires `npm run preview` (http://127.0.0.1:8899, or set
// INTELLI_LINK_BASE). Companion lists are stubbed; set
// INTELLI_LINK_SHOTS=<folder> to save screenshots at three window widths.

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const COMPANION = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const SHOTS = process.env.INTELLI_LINK_SHOTS || '';
const FOLDER = 'C:\\Users\\USER\\projects\\shop';
const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
// Times relative to local midnight, so the date groups don't depend on when the check runs.
const midnight = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
const beforeMidnight = (hours) => new Date(midnight - hours * 3_600_000).toISOString();
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const threads = [
  {
    id: id(1),
    title: '@"C:\\Users\\USER\\clips\\intro cut.mp3" trim the silence',
    cwd: FOLDER,
    provider: 'claude',
    lastActivityAt: hoursAgo(0.01),
  },
  {
    id: id(2),
    title: '<pasted_content id="4d62"> Review the checkout flow',
    cwd: FOLDER,
    provider: 'codex',
    lastActivityAt: hoursAgo(0.02),
  },
  ...Array.from({ length: 5 }, (_, i) => ({
    id: id(10 + i),
    title: `Older shop chat ${i + 1}`,
    cwd: FOLDER,
    provider: 'codex',
    lastActivityAt: beforeMidnight(2 + i),
  })),
  {
    id: id(20),
    title: 'https://www.figma.com/design/abc/Site?node-id=1 recreate this',
    cwd: 'C:\\Users\\USER\\projects\\site',
    provider: 'codex',
    lastActivityAt: beforeMidnight(24 * 20),
  },
  {
    id: id(30),
    title: 'Agent team: Audit the API',
    cwd: FOLDER,
    provider: 'codex',
    workType: 'team',
    lastActivityAt: beforeMidnight(24 * 4),
    teamMembers: [{ name: 'Scout', state: 'completed', agentThreadId: id(31) }],
  },
  {
    id: id(31),
    title: 'Scout task',
    cwd: FOLDER,
    provider: 'codex',
    parentThreadId: id(30),
    agentRole: 'Scout',
    lastActivityAt: beforeMidnight(24 * 4),
  },
];

const runs = [
  {
    id: 'run-1',
    title: 'Fix the flaky test',
    state: 'failed',
    model: 'gpt-5-codex',
    cwd: 'C:\\Users\\USER\\projects\\shop-agent-1a2b3c4d',
    startedAt: hoursAgo(2),
    commands: [],
    provider: 'codex',
  },
  {
    id: 'run-2',
    title: 'Update the README',
    state: 'completed',
    model: 'gpt-5-codex',
    cwd: FOLDER,
    startedAt: hoursAgo(3),
    commands: [],
    provider: 'codex',
    answer: 'Done.',
  },
];

const browser = await chromium.launch({
  headless: true,
  ...(process.env.INTELLI_LINK_CHROME ? { executablePath: process.env.INTELLI_LINK_CHROME } : { channel: 'chrome' }),
});

async function appPage(width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error('pageerror:', error.message));
  await page.addInitScript(() => {
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-theme', 'glass');
    localStorage.setItem('il-last-page', 'home');
    localStorage.removeItem('il-session');
    localStorage.removeItem('il-chat-history-collapsed');
    localStorage.removeItem('il-sidebar');
  });
  await page.route(`${COMPANION}/threads*`, (route) => route.fulfill({ json: { data: threads } }));
  await page.route(`${COMPANION}/runs`, (route) => route.fulfill({ json: { runs } }));
  await page.route(`${COMPANION}/capabilities`, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(`${COMPANION}/approvals*`, (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#side-sessions .recent-project').length > 0, null, {
    timeout: 15000,
  });
  await page.waitForSelector('#splash', { state: 'hidden', timeout: 15000 }).catch(() => {});
  return { context, page };
}

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function chatHistoryCheck() {
  const { context, page } = await appPage();
  await page.locator('.nav-item[data-view="chat"]').click();
  await page.waitForTimeout(500);
  const groups = await page.locator('#chat-history-list .chat-history-group-label').allTextContents();
  assert.deepEqual(
    groups,
    ['Today', 'Yesterday', 'Previous 7 days', 'Previous 30 days'],
    'chat history is grouped by date',
  );
  const titles = await page.locator('#chat-history-list .chat-history-item strong').allTextContents();
  assert.equal(titles[0], 'intro cut.mp3 trim the silence', 'file mentions show as file names');
  assert.equal(titles[1], 'Review the checkout flow', 'pasted-content wrappers are hidden');
  assert.ok(titles.includes('figma.com recreate this'), 'links show as site names');
  assert.equal(
    await page.locator('#chat-history-list .chat-history-item .provider-badge').count(),
    titles.length,
    'every chat shows its provider mark',
  );
  await page.locator('#chat-history-list .chat-history-item').first().click();
  await page.waitForTimeout(400);
  assert.equal(
    await page.locator('#view-chat .chat-title-group h1').textContent(),
    'intro cut.mp3 trim the silence',
    'the chat heading uses the cleaned title',
  );
  await shot(page, 'chat-1280');
  await context.close();
}

async function recentSeeAllCheck() {
  const { context, page } = await appPage();
  await page.locator('#side-sessions .recent-project-head', { hasText: /^shop$/ }).click();
  const scrolls = await page.evaluate(() => ({
    sidebar: getComputedStyle(document.querySelector('#side-sessions')).overflowY,
    navStays:
      document.querySelector('#sidebar .side-scroll').scrollHeight <=
      document.querySelector('#sidebar .side-scroll').clientHeight,
  }));
  assert.equal(scrolls.sidebar, 'auto', 'Recent scrolls on its own');
  assert.ok(scrolls.navStays, 'the navigation does not scroll away with Recent');
  const more = page.locator('#side-sessions [data-recent-project-all]');
  assert.equal(await more.textContent(), 'See all 8 chats', 'a project with more than five chats offers the rest');
  await more.click();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => location.hash), '#chat');
  assert.equal(await page.locator('#chat-history-search').inputValue(), FOLDER);
  assert.equal(
    await page.locator('#chat-history-list .chat-history-item').count(),
    8,
    'the chat list shows only that project (subagents stay hidden)',
  );
  await context.close();
}

async function sessionsCheck() {
  const { context, page } = await appPage();
  await page.locator('.nav-item[data-view="sessions"]').click();
  await page.waitForTimeout(500);
  assert.match(
    await page.locator('#sessions-sub').textContent(),
    /^9 sessions from Claude Code, Codex and OpenCode/,
    'a team and its subagent count as one session',
  );
  assert.equal(
    await page.locator('#session-list .session-monitor-group > .session-task-entry > .sess-table-row').count(),
    9,
    'each session has one row; subagents sit under their team',
  );
  assert.deepEqual(
    await page.locator('#session-list .sess-table-head span').allTextContents(),
    ['', 'Title', 'Agent', 'Folder', '', 'Updated'],
    'the table has the Figma columns',
  );
  assert.equal(
    await page.locator('#session-list .sess-table-row').first().locator('.sess-agent').textContent(),
    'Claude Code',
    'the agent column names the agent',
  );
  await page.locator('#session-filter [data-session-provider="claude"]').click();
  assert.equal(
    await page.locator('#session-list .session-monitor-group > .session-task-entry > .sess-table-row').count(),
    1,
    'the provider filter keeps only that agent',
  );
  await page.locator('#session-filter [data-session-provider="all"]').click();
  await page.locator('#session-list .sess-row').first().click();
  await page.waitForSelector('#session-focus:not([hidden])');
  await page.locator('#detail-close').click();
  assert.equal(await page.locator('#session-focus').isHidden(), true, 'the task details close from their own button');
  await page.locator('#session-list .sess-row').first().click();
  await page.waitForSelector('#session-focus:not([hidden])');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#session-focus').isHidden(), true, 'Escape closes the task details');
  await shot(page, 'sessions-1280');
  await context.close();
}

async function runsCheck() {
  const { context, page } = await appPage();
  await page.locator('.nav-item[data-view="runs"]').click();
  await page.waitForSelector('#run-list .run-row');
  const order = await page.evaluate(() => {
    const runsTop = document.querySelector('#runs-section').getBoundingClientRect().top;
    const scheduledTop = document.querySelector('.scheduled-runs').getBoundingClientRect().top;
    return runsTop < scheduledTop;
  });
  assert.ok(order, 'your runs come before schedules');
  const first = page.locator('#run-list .run-row').first();
  assert.equal(await first.locator('.run-state').getAttribute('data-group'), 'failed');
  assert.match(
    await first.locator('.run-summary-copy small').textContent(),
    / · shop$/,
    'a run row shows its agent and repo',
  );
  await first.click();
  assert.match(
    await page.locator('#runs-section .run-list-col .run-detail .run-meta').textContent(),
    /gpt-5-codex/,
    'the selected run shows its model',
  );
  await shot(page, 'runs-1280');
  await context.close();
}

// After runs have been seen once, a reload keeps the compact layout and the
// list's space while /runs is still loading, so nothing jumps when it lands.
async function runsNoJumpCheck() {
  const { context, page } = await appPage();
  await page.locator('.nav-item[data-view="runs"]').click();
  await page.waitForSelector('#run-list .run-row');
  await page.unroute(`${COMPANION}/runs`);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route(`${COMPANION}/runs`, async (route) => {
    await gate;
    await route.fulfill({ json: { runs } });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#splash', { state: 'hidden', timeout: 15000 }).catch(() => {});
  await page.evaluate(() => {
    location.hash = '#runs';
  });
  await page.waitForTimeout(600);
  const before = await page.evaluate(() => ({
    compact: document.querySelector('#view-runs .runs-page').classList.contains('has-runs'),
    scheduledTop: Math.round(document.querySelector('.scheduled-runs').getBoundingClientRect().top),
  }));
  release();
  await page.waitForSelector('#run-list .run-row');
  await page.waitForTimeout(300);
  const scheduledAfter = await page.evaluate(() =>
    Math.round(document.querySelector('.scheduled-runs').getBoundingClientRect().top),
  );
  assert.ok(before.compact, 'the compact runs layout is applied before the list loads');
  assert.ok(
    Math.abs(scheduledAfter - before.scheduledTop) <= 12,
    `Scheduled stays put when runs load (moved ${scheduledAfter - before.scheduledTop}px)`,
  );
  await context.close();
}

// The context popover opens on hover and closes promptly once the pointer
// leaves, including after a click (focus used to keep it open).
async function usagePopoverCheck() {
  const { context, page } = await appPage();
  await page.locator('.nav-item[data-view="chat"]').click();
  await page.waitForTimeout(400);
  const visible = () =>
    page.evaluate(() => {
      const pop = document.querySelector('#usage-pop');
      const style = getComputedStyle(pop);
      return style.visibility === 'visible' && Number(style.opacity) > 0.5;
    });
  const button = page.locator('#usage-btn');
  await button.hover();
  await page.waitForTimeout(350);
  assert.ok(await visible(), 'hovering the context meter shows the popover');
  await page.mouse.move(400, 300);
  await page.waitForTimeout(450);
  assert.ok(!(await visible()), 'the popover closes soon after the pointer leaves');
  await button.click();
  await page.waitForTimeout(200);
  await page.mouse.click(400, 300);
  await page.mouse.move(420, 320);
  await page.waitForTimeout(450);
  assert.ok(!(await visible()), 'after a click elsewhere the popover is closed, not held open by focus');
  await context.close();
}

// Collapsing hides the whole sidebar (no icon rail). Hovering the left edge
// shows it over the page; the collapse button docks it again.
async function sidebarHideCheck() {
  const { context, page } = await appPage();
  const layout = () =>
    page.evaluate(() => {
      const side = document.querySelector('#sidebar').getBoundingClientRect();
      const main = document.querySelector('#window .app-body > .main').getBoundingClientRect();
      const style = getComputedStyle(document.querySelector('#sidebar'));
      return {
        mainLeft: Math.round(main.left),
        sideRight: Math.round(side.right),
        shown: style.visibility !== 'hidden' && Number(style.opacity) > 0.5 && side.right > 20,
      };
    });
  await page.locator('#sidebar-toggle').click();
  await page.mouse.move(640, 400);
  await page.waitForTimeout(300);
  const hidden = await layout();
  assert.ok(!hidden.shown, 'a collapsed sidebar is hidden, not an icon rail');
  assert.ok(
    hidden.mainLeft <= 2,
    `the page uses the full width when the sidebar is collapsed (left ${hidden.mainLeft}px)`,
  );
  // The left page edge no longer opens it (moving through the chat list kept
  // popping it up); hovering the sidebar toggle does.
  await page.mouse.move(2, 400);
  await page.waitForTimeout(250);
  assert.ok(!(await layout()).shown, 'the left page edge does not open the hidden sidebar');
  await page.locator('#sidebar-toggle').hover();
  await page.waitForTimeout(250);
  const peek = await layout();
  assert.ok(peek.shown, 'hovering the sidebar toggle shows the sidebar');
  assert.ok(peek.mainLeft <= 2, 'the hover sidebar floats over the page instead of pushing it');
  await page.mouse.move(700, 400);
  await page.waitForTimeout(450);
  assert.ok(!(await layout()).shown, 'the hover sidebar hides after the pointer leaves');
  await page.locator('#sidebar-toggle').click();
  await page.waitForTimeout(200);
  const docked = await layout();
  assert.ok(docked.shown && docked.mainLeft >= docked.sideRight - 1, 'the collapse button docks the sidebar again');
  await context.close();
}

async function widthsCheck() {
  for (const width of [900, 700]) {
    const { context, page } = await appPage(width);
    await page.evaluate(() => {
      location.hash = '#chat';
    });
    await page.waitForTimeout(500);
    await shot(page, `chat-${width}`);
    await context.close();
  }
}

try {
  await chatHistoryCheck();
  await recentSeeAllCheck();
  await sessionsCheck();
  await runsCheck();
  await runsNoJumpCheck();
  await usagePopoverCheck();
  await sidebarHideCheck();
  await widthsCheck();
  console.log('harness list checks passed');
} finally {
  await browser.close();
}
