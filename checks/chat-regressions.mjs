import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// UI regression checks for the Chat pane and Appearance settings.
// Requires `npm run preview` (http://127.0.0.1:8899). Companion calls are
// stubbed per test, so the real companion is only used for boot endpoints.

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const COMPANION = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const FOLDER = 'C:\\Users\\USER\\AppData\\Local\\Temp\\opencode\\intelli-link-test-folder';
const OLD_THREAD = '11111111-1111-4111-8111-111111111111';
const NEW_THREAD = '22222222-2222-4222-8222-222222222222';
const NOW = new Date().toISOString();

const browser = await chromium.launch({ headless: true, channel: 'chrome' });

async function appPage({ theme = 'glass', routes = [] } = {}) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', error => console.error('pageerror:', error.message));
  await page.addInitScript(({ theme }) => {
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-theme', theme);
    localStorage.setItem('il-last-page', 'home');
  }, { theme });
  await page.route(`${COMPANION}/threads`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`${COMPANION}/capabilities`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`${COMPANION}/approvals*`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`${COMPANION}/providers*`, route => route.fulfill({ json: { data: [] } }));
  await page.route(`${COMPANION}/codex/config`, route => route.fulfill({ json: { data: {} } }));
  for (const register of routes) await register(page);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3200);
  return { context, page };
}

async function captureToasts(page) {
  await page.evaluate(() => {
    window.__toasts = [];
    const host = document.querySelector('#toasts');
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) window.__toasts.push(node.textContent.trim());
        }
      }
    }).observe(host, { childList: true });
  });
}

async function clearToasts(page) {
  await page.evaluate(() => {
    window.__toasts = [];
    document.querySelector('#toasts')?.replaceChildren();
  });
}

async function themeToastCheck() {
  const { context, page } = await appPage({ theme: 'pitch-black' });
  await captureToasts(page);
  await clearToasts(page);

  await page.locator('button.nav-item[data-view="settings"]').click();
  await page.locator('a[data-tab="appearance"]').click();
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => window.__toasts), [], 'opening Appearance must not announce a theme');

  await page.locator('.theme-card[data-theme-val="pitch-black"]').click();
  await page.waitForTimeout(250);
  assert.deepEqual(await page.evaluate(() => window.__toasts), [], 'clicking the active theme must not announce a theme');

  await page.locator('a[data-tab="agents"]').click();
  await page.waitForTimeout(250);
  await page.locator('a[data-tab="appearance"]').click();
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => window.__toasts), [], 'returning to Appearance must not replay the theme');

  await clearToasts(page);
  await page.locator('.theme-card[data-theme-val="glass"]').click();
  await page.waitForTimeout(250);
  assert.deepEqual(await page.evaluate(() => window.__toasts), ['Graphite theme enabled'], 'a real theme change should announce once');

  await clearToasts(page);
  await page.locator('.theme-card[data-theme-val="glass"]').click();
  await page.waitForTimeout(250);
  assert.deepEqual(await page.evaluate(() => window.__toasts), [], 'clicking the active theme twice must stay quiet');

  await context.close();
  console.log('ok - theme toast only fires on an actual theme change');
}

async function newChatCheck() {
  let draftCwd = null;
  let newChatStarted = false;
  const chatGets = [];
  const chatPosts = [];
  const oldThread = { id: OLD_THREAD, provider: 'codex', name: 'Existing chat', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, model: 'gpt-5' };
  const newThread = { id: NEW_THREAD, provider: 'codex', name: 'New chat', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, model: 'gpt-5' };

  const snapshot = (threadId, messages) => ({
    provider: 'codex', threadId, model: 'gpt-5', state: 'idle', cwd: FOLDER,
    createdAt: NOW, updatedAt: NOW, usage: null, messages,
  });

  const { context, page } = await appPage({
    routes: [
      page => page.route(`${COMPANION}/threads`, route => route.fulfill({
        json: { data: newChatStarted ? [newThread, oldThread] : [oldThread] },
      })),
      page => page.route(`${COMPANION}/chat/select`, async route => {
        const body = route.request().postDataJSON();
        await route.fulfill({ json: snapshot(body.threadId, [
          { id: 'old-1', role: 'user', text: 'Existing chat memory', at: NOW },
          { id: 'old-2', role: 'assistant', text: 'I remember the old chat.', at: NOW },
        ]) });
      }),
      page => page.route(`${COMPANION}/chat?*`, route => {
        const url = new URL(route.request().url());
        const threadId = url.searchParams.get('threadId');
        chatGets.push({ threadId, hasThread: url.searchParams.has('threadId') });
        if (threadId === OLD_THREAD) {
          return route.fulfill({ json: snapshot(OLD_THREAD, [
            { id: 'old-1', role: 'user', text: 'Existing chat memory', at: NOW },
            { id: 'old-2', role: 'assistant', text: 'I remember the old chat.', at: NOW },
          ]) });
        }
        if (threadId === NEW_THREAD) {
          return route.fulfill({ json: snapshot(NEW_THREAD, [
            { id: 'new-1', role: 'user', text: 'Start a second chat', at: NOW },
            { id: 'new-2', role: 'assistant', text: 'New chat reply', at: NOW },
          ]) });
        }
        return route.fulfill({ json: snapshot(null, []) });
      }),
      page => page.route(`${COMPANION}/chat/new`, async route => {
        const body = route.request().postDataJSON();
        draftCwd = body.cwd;
        return route.fulfill({ json: { ok: true, cwd: body.cwd, provider: 'codex', model: body.model || null } });
      }),
      page => page.route(`${COMPANION}/folder/verify`, async route => {
        const body = route.request().postDataJSON();
        return route.fulfill({ json: { verified: true, path: body.path } });
      }),
      page => page.route(`${COMPANION}/pick-folder`, route => route.fulfill({ json: { path: FOLDER } })),
      page => page.route(`${COMPANION}/chat`, async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        const body = route.request().postDataJSON();
        chatPosts.push(body);
        newChatStarted = true;
        return route.fulfill({ json: { threadId: NEW_THREAD, cwd: FOLDER, provider: 'codex', model: 'gpt-5' } });
      }),
    ],
  });

  await page.locator('a.nav-item[data-view="chat"]').click();
  await page.waitForTimeout(400);
  await page.locator(`#chat-history-list [data-chat-id="${OLD_THREAD}"]`).click();
  await page.waitForTimeout(600);
  assert.match(await page.locator('#chat-transcript').innerText(), /Existing chat memory/, 'the existing chat should load first');

  // New chat opens blank in place; the folder is picked from the inline list.
  await page.locator('#chat-new-btn').click();
  const requestCount = chatGets.length;
  await page.locator('#chat-transcript .chat-start-folder', { hasText: 'intelli-link-test-folder' }).click();
  await page.waitForTimeout(700);

  assert.equal(draftCwd, FOLDER, 'the new chat should be created in the chosen folder');
  const afterNew = chatGets.slice(requestCount);
  // An unbound draft lives only in the page until its first message, so it
  // may skip fetching; it must never ask for the previous thread.
  assert.ok(afterNew.every(request => !request.hasThread), 'the new chat must not request the previous thread');
  assert.doesNotMatch(await page.locator('#chat-transcript').innerText(), /Existing chat memory/, 'the previous transcript must not leak into the new chat');
  assert.match(await page.locator('#chat-active-cwd').innerText(), /intelli-link-test-folder/, 'the new chat should keep its working folder');

  // The inventory poll runs every five seconds. It must not re-select the old
  // chat while the new chat is still an unbound draft.
  await page.waitForTimeout(5600);
  assert.doesNotMatch(await page.locator('#chat-transcript').innerText(), /Existing chat memory/, 'the inventory poll must not restore the old chat');
  assert.ok(chatGets.slice(requestCount).every(request => request.threadId !== OLD_THREAD), 'the inventory poll must not request the old thread');

  await page.locator('#chat-input').fill('Start a second chat');
  await page.locator('#chat-send').click();
  await page.waitForTimeout(900);
  assert.equal(chatPosts.length, 1, 'the first message should be sent once');
  assert.equal(chatPosts[0].cwd, FOLDER, 'the first message should keep the new chat folder');
  assert.equal(chatPosts[0].threadId, null, 'the first message should start a fresh thread');
  assert.match(await page.locator('#chat-transcript').innerText(), /New chat reply/, 'the new thread should render its own reply');
  assert.equal(await page.locator('#new-chat-dialog[open]').count(), 0, 'sending must not reopen the folder dialog');

  await context.close();
  console.log('ok - new chats open blank in a used folder and keep their own thread');
}

async function toolTimestampCheck() {
  const thread = { id: OLD_THREAD, provider: 'codex', name: 'Existing chat', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, model: 'gpt-5' };
  const messages = [
    { id: 'm1', role: 'user', text: 'Run the tests', at: NOW },
    { id: 'm2', role: 'tool', outputType: 'tool', command: 'npm test', text: 'npm test', output: 'ok', status: 'completed', exitCode: 0, at: NOW, completedAt: NOW },
    { id: 'm3', role: 'assistant', text: 'Tests pass.', at: NOW },
  ];
  const { context, page } = await appPage({
    routes: [
      page => page.route(`${COMPANION}/threads`, route => route.fulfill({ json: { data: [thread] } })),
      page => page.route(`${COMPANION}/chat/select`, route => route.fulfill({
        json: { provider: 'codex', threadId: OLD_THREAD, model: 'gpt-5', state: 'idle', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, usage: null, messages },
      })),
      page => page.route(`${COMPANION}/chat?*`, route => route.fulfill({
        json: { provider: 'codex', threadId: OLD_THREAD, model: 'gpt-5', state: 'idle', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, usage: null, messages },
      })),
    ],
  });

  await page.locator('a.nav-item[data-view="chat"]').click();
  await page.waitForTimeout(400);
  await page.locator(`#chat-history-list [data-chat-id="${OLD_THREAD}"]`).click();
  await page.waitForTimeout(600);

  assert.equal(await page.locator('.turn-action').count(), 1, 'the tool row should render');
  assert.equal(await page.locator('.turn-action summary time').count(), 0, 'tool rows must not render a clock');
  assert.doesNotMatch(await page.locator('.turn-action summary').innerText(), /\d{1,2}:\d{2}/, 'tool summaries must not contain a clock');
  assert.equal(await page.locator('.chat-msg .chat-time').count(), 2, 'user and agent messages should keep their clocks');

  await context.close();
  console.log('ok - tool rows have no timestamp while messages keep theirs');
}

async function questionCheck() {
  const approval = { id: 'opencode:chat:form', method: 'opencode/form', kind: 'question', params: {
    provider: 'opencode', threadId: OLD_THREAD, title: 'Next capability',
    questions: [{ id: 'next', question: 'Which capability comes next?', isOther: true,
      options: [{ label: 'Scheduled runs', value: 'schedule', description: 'Keep recurring tasks in one place.' }] }],
  } };
  let submitted;
  const { page, context } = await appPage({ routes: [
    page => page.route(COMPANION + '/approvals', route => route.fulfill({ json: { data: submitted ? [] : [approval] } })),
    page => page.route(COMPANION + '/approval', route => { submitted = route.request().postDataJSON(); return route.fulfill({ json: { ok: true } }); }),
  ] });
  const card = page.getByRole('group', { name: 'Next capability' });
  assert.equal(await page.locator('dialog[open]').count(), 0, 'a question must not open a modal dialog');
  await card.waitFor({ timeout: 4000 });
  assert.equal(await card.getByRole('button', { name: 'Submit' }).isDisabled(), true);
  await card.getByLabel('Type your own answer').check();
  await card.getByRole('textbox').fill('Inspect first');
  await card.getByLabel('Scheduled runs', { exact: false }).check();
  await card.press('Control+Enter');
  await card.waitFor({ state: 'hidden' });
  assert.deepEqual(submitted.answers, { next: { answers: ['schedule'] } });
  await context.close();
  console.log('ok - genuine provider question accepts only the selected answer');
}

try {
  await questionCheck();
  await themeToastCheck();
  await newChatCheck();
  await toolTimestampCheck();
  console.log('all chat regressions passed');
} finally {
  await browser.close();
}
