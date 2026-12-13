import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// A docked chat whose agent is working keeps its layout, follows streamed
// updates while the reader is at the bottom, holds the position once they
// scroll up, and follows again when they return to the bottom.
// Requires `npm run preview` (http://127.0.0.1:8899, or set INTELLI_LINK_BASE).
// Companion calls are stubbed; the docked chat polls while it is working.

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const COMPANION = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const NOW = new Date().toISOString();
const FOLDER = 'C:UsersUSERprojectsshop';
const MAIN = '11111111-1111-4111-8111-111111111111';
const SIDE = '22222222-2222-4222-8222-222222222222';
const POLL = 1600; // longer than the docked chat's follow interval
const threads = [
  {
    id: MAIN,
    provider: 'codex',
    name: 'Main chat',
    cwd: FOLDER,
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    model: 'gpt-5.5',
  },
  {
    id: SIDE,
    provider: 'codex',
    name: 'Docked chat',
    cwd: FOLDER,
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    model: 'gpt-5.5',
  },
];
const providers = {
  providers: [
    {
      id: 'codex',
      name: 'ChatGPT / Codex',
      installed: true,
      accountKnown: true,
      connected: true,
      chatReady: true,
      models: [
        {
          id: 'gpt-5.5',
          displayName: 'GPT-5.5',
          supportedReasoningEfforts: ['low'],
          defaultReasoningEffort: 'low',
          contextWindow: 400000,
        },
      ],
    },
  ],
  codexAccount: { type: 'chatgpt', plan: 'plus' },
};
const chat = (threadId, messages, state) => ({
  provider: 'codex',
  threadId,
  model: 'gpt-5.5',
  state,
  cwd: FOLDER,
  createdAt: NOW,
  updatedAt: NOW,
  usage: null,
  messages,
});
const mainMessages = [
  { id: 'm1', role: 'user', text: 'Main question', at: NOW },
  { id: 'm2', role: 'assistant', text: 'Main answer', at: NOW },
];
const sideMessages = Array.from({ length: 30 }, (_, i) => ({
  id: `s${i}`,
  role: i % 2 ? 'assistant' : 'user',
  text: `Docked message ${i + 1}\n\nA second paragraph to make rows taller.`,
  at: NOW,
}));
let update = 0;
const stream = () =>
  sideMessages.push({
    id: `u${++update}`,
    role: 'assistant',
    text: `Streamed update ${update}\n\nMore output.`,
    at: NOW,
  });

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
page.on('pageerror', (error) => console.error('pageerror:', error.message));
await page.addInitScript(
  ({ SIDE }) => {
    localStorage.clear();
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-theme', 'glass');
    localStorage.setItem('il-last-page', 'chat');
    localStorage.setItem('il-selected-model', 'gpt-5.5');
    localStorage.setItem(
      'il-pane-layout',
      JSON.stringify({ panes: [{ kind: `chat:${SIDE}`, width: 520 }], focused: `chat:${SIDE}` }),
    );
  },
  { SIDE },
);
await page.route(`${COMPANION}/**`, (route) => route.fulfill({ json: {} }));
await page.route(`${COMPANION}/health`, (route) =>
  route.fulfill({ json: { ok: true, service: 'intelli-link-companion' } }),
);
await page.route(`${COMPANION}/pair-token`, (route) =>
  route.fulfill({ json: { ok: true, token: 'check-token', service: 'intelli-link-companion' } }),
);
await page.route(`${COMPANION}/threads`, (route) => route.fulfill({ json: { data: threads } }));
await page.route(`${COMPANION}/capabilities`, (route) => route.fulfill({ json: { data: [] } }));
await page.route(`${COMPANION}/accounts`, (route) => route.fulfill({ json: { accounts: [] } }));
await page.route(`${COMPANION}/providers*`, (route) => route.fulfill({ json: providers }));
await page.route(`${COMPANION}/chat/select`, (route) => route.fulfill({ json: chat(MAIN, mainMessages, 'idle') }));
await page.route(`${COMPANION}/chat/open`, (route) => route.fulfill({ json: chat(SIDE, sideMessages, 'working') }));
await page.route(`${COMPANION}/chat?*`, (route) => {
  const threadId = new URL(route.request().url()).searchParams.get('threadId');
  return route.fulfill({
    json: threadId === SIDE ? chat(SIDE, sideMessages, 'working') : chat(MAIN, mainMessages, 'idle'),
  });
});
await page.route(`${COMPANION}/chat`, (route) => route.fulfill({ json: chat(MAIN, mainMessages, 'idle') }));

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  const pane = page.locator('.dock-pane.is-chat');
  await pane.locator('.chat-msg.agent').first().waitFor({ timeout: 15000 });
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 15000 });
  await page.waitForTimeout(400);
  const scroller = pane.locator('.dock-chat-messages');
  const measure = () =>
    scroller.evaluate((el) => ({
      top: el.scrollTop,
      gap: el.scrollHeight - el.scrollTop - el.clientHeight,
      rows: el.querySelectorAll('.chat-msg').length,
    }));
  const paneWidth = await pane.locator('.dock-chat').evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(paneWidth > 300, `a working docked chat keeps its width (${paneWidth})`);
  assert.ok((await measure()).gap <= 24, 'the docked chat opens at the bottom');

  for (let i = 0; i < 3; i++) {
    stream();
    await page.waitForTimeout(POLL);
    const now = await measure();
    assert.equal(now.rows, sideMessages.length, `update ${update} arrived`);
    assert.ok(now.gap <= 24, `the docked chat follows update ${update}`);
  }
  console.log('ok - a working docked chat follows streamed updates at the bottom');

  await scroller.evaluate((el) => {
    el.scrollTop = Math.round(el.scrollTop / 2);
    el.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(200);
  const held = (await measure()).top;
  for (let i = 0; i < 3; i++) {
    stream();
    await page.waitForTimeout(POLL);
    const now = await measure();
    assert.equal(now.rows, sideMessages.length, `update ${update} still arrives`);
    assert.ok(Math.abs(now.top - held) < 30, `the reader's position holds for update ${update} (${held} → ${now.top})`);
  }
  console.log('ok - scrolling up holds the position while updates keep arriving');

  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  await page.waitForTimeout(200);
  stream();
  await page.waitForTimeout(POLL);
  assert.ok((await measure()).gap <= 24, 'returning to the bottom follows the newest update again');
  console.log('ok - returning to the bottom follows again');
  for (const messages of [mainMessages, sideMessages]) {
    messages.push(...sideMessages.slice(0, 24).map((message, index) => ({ ...message, id: 'p' + index })));
    for (let i = 0; i < 12; i++)
      messages.push({
        id: 'run-' + i,
        role: 'tool',
        outputType: 'tool',
        text: 'npm test',
        command: 'npm test',
        output: 'local result',
        status: 'running',
        at: NOW,
      });
  }
  await page.reload();
  await page.locator('#splash').waitFor({ state: 'detached' });
  for (const area of [page.locator('#chat-messages'), scroller]) {
    const group = area.locator('details.turn-activity').last();
    const heading = group.locator(':scope > summary');
    await heading.waitFor({ timeout: 6000 });
    assert.equal(await group.evaluate((node) => node.open), false);
    await heading.click();
    const tool = group.locator('details.turn-action').first();
    await tool.locator('summary').click();
    await page.waitForTimeout(POLL);
    assert.equal(await group.evaluate((node) => node.open), true, 'manual expansion survives visible updates');
    await area.evaluate((node) => {
      node.scrollTop = 0;
    });
    await page.waitForTimeout(300);
    assert.equal(await group.evaluate((node) => node.open), false, 'off-screen run group closes');
    assert.equal(await tool.evaluate((node) => node.open), false, 'off-screen command closes');
    await area.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await page.waitForTimeout(POLL);
    assert.equal(await group.evaluate((node) => node.open), false, 'updates never reopen the group');
  }
  console.log('ok - main and docked command groups close out of view and stay closed');
} finally {
  await browser.close();
}
