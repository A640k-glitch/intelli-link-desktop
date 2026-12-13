import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

// A chat docked in the split view works like the main chat: the same composer,
// its own model, effort and context meter, and messages drawn like the main
// transcript. Changing its model must not change the main chat's.
// Requires `npm run preview` (http://127.0.0.1:8899, or set INTELLI_LINK_BASE).
// Companion calls for chats, threads and providers are stubbed. Set
// INTELLI_LINK_SHOTS=<folder> to save screenshots.

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const COMPANION = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const SHOTS = process.env.INTELLI_LINK_SHOTS || '';
const FOLDER = 'C:\\Users\\USER\\projects\\shop';
const NOW = new Date().toISOString();
const MAIN = '11111111-1111-4111-8111-111111111111';
const SIDE = '22222222-2222-4222-8222-222222222222';
const FRESH = '33333333-3333-4333-8333-333333333333';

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
          supportedReasoningEfforts: ['low', 'medium', 'high'],
          defaultReasoningEffort: 'medium',
          contextWindow: 400000,
        },
        {
          id: 'gpt-5.5-mini',
          displayName: 'GPT-5.5 mini',
          supportedReasoningEfforts: ['low', 'medium'],
          defaultReasoningEffort: 'low',
          contextWindow: 400000,
        },
      ],
    },
  ],
  codexAccount: { type: 'chatgpt', plan: 'plus' },
};
const chat = (threadId, messages, extra = {}) => ({
  provider: 'codex',
  threadId,
  model: 'gpt-5.5',
  state: 'idle',
  cwd: FOLDER,
  createdAt: NOW,
  updatedAt: NOW,
  usage: null,
  messages,
  ...extra,
});
const mainChat = chat(MAIN, [
  { id: 'm1', role: 'user', text: 'Main question', at: NOW },
  { id: 'm2', role: 'assistant', text: 'Main answer', at: NOW },
]);
const sideMessages = [
  { id: 's1', role: 'user', text: 'Docked question', at: NOW },
  {
    id: 's2',
    role: 'tool',
    text: 'npm test',
    command: 'npm test',
    output: 'ok',
    status: 'Completed',
    exitCode: 0,
    at: NOW,
  },
  { id: 's3', role: 'assistant', text: 'Docked **answer**', at: NOW },
];
const sideUsage = {
  total_token_usage: { input_tokens: 40000, output_tokens: 2000, total_tokens: 42000 },
  last_token_usage: { input_tokens: 40000 },
  model_context_window: 400000,
};
const sideChat = chat(SIDE, sideMessages, { usage: sideUsage });
const freshChat = chat(FRESH, [{ id: 'f1', role: 'user', text: 'Try the small model', at: NOW }], {
  model: 'gpt-5.5-mini',
});

const posts = [];
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
page.on('pageerror', (error) => console.error('pageerror:', error.message));
await page.addInitScript(
  ({ SIDE }) => {
    if (sessionStorage.getItem('chat-pane-check')) return;
    sessionStorage.setItem('chat-pane-check', '1');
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
// Nothing reaches a real companion: routes not stubbed below answer empty.
// (Later routes win, so this one is registered first.)
await page.route(`${COMPANION}/**`, (route) => route.fulfill({ json: {} }));
await page.route(`${COMPANION}/health`, (route) =>
  route.fulfill({ json: { ok: true, service: 'intelli-link-companion' } }),
);
await page.route(`${COMPANION}/pair-token`, (route) =>
  route.fulfill({ json: { ok: true, token: 'check-token', service: 'intelli-link-companion' } }),
);
await page.route(`${COMPANION}/threads`, (route) => route.fulfill({ json: { data: threads } }));
await page.route(`${COMPANION}/capabilities`, (route) => route.fulfill({ json: { data: [] } }));
await page.route(`${COMPANION}/approvals*`, (route) => route.fulfill({ json: { data: [] } }));
await page.route(`${COMPANION}/accounts`, (route) => route.fulfill({ json: { accounts: [] } }));
await page.route(`${COMPANION}/providers*`, (route) => route.fulfill({ json: providers }));
await page.route(`${COMPANION}/codex/config`, (route) => route.fulfill({ json: {} }));
await page.route(`${COMPANION}/chat/select`, (route) => route.fulfill({ json: mainChat }));
await page.route(`${COMPANION}/chat/open`, (route) => {
  const { threadId } = route.request().postDataJSON();
  return route.fulfill({ json: threadId === SIDE ? sideChat : mainChat });
});
await page.route(`${COMPANION}/chat?*`, (route) => {
  const threadId = new URL(route.request().url()).searchParams.get('threadId');
  return route.fulfill({ json: threadId === SIDE ? sideChat : threadId === FRESH ? freshChat : mainChat });
});
await page.route(`${COMPANION}/chat`, (route) => {
  if (route.request().method() !== 'POST') return route.fulfill({ json: mainChat });
  const body = route.request().postDataJSON();
  posts.push(body);
  return route.fulfill({
    json: { accepted: true, threadId: body.newChat ? FRESH : body.threadId || MAIN, provider: 'codex', cwd: FOLDER },
  });
});

const shot = (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  const pane = page.locator('.dock-pane.is-chat');
  await pane.locator('.chat-msg.agent').first().waitFor({ timeout: 15000 });
  await page
    .locator('#chat-transcript .chat-msg', { hasText: 'Main answer' })
    .waitFor({ timeout: 15000 })
    .catch(() => {});

  // The same composer and meter as the main chat.
  for (const name of ['chat-plus', 'chat-mic', 'chat-send', 'chat-model-select', 'chat-input']) {
    assert.equal(
      await pane.locator(`.compose-card [data-ref="${name}"], .compose-meta [data-ref="${name}"]`).count(),
      1,
      `the docked composer has ${name}`,
    );
  }
  assert.equal(await pane.locator('.chat-compose .compose-card').count(), 1);
  assert.equal(await page.locator('[id="chat-input"]').count(), 1, 'ids stay unique');
  // Messages are drawn like the main transcript: rows, meta with copy, tool rows.
  assert.equal(await pane.locator('.chat-inner > .chat-msg.me').count(), 1);
  assert.equal(await pane.locator('.chat-inner > .turn-activity-wrap details.turn-action').count(), 1);
  assert.equal(await pane.locator('.chat-msg.agent .chat-meta [data-copy-chat]').count(), 1);
  assert.match(await pane.locator('.chat-msg.agent .chat-bubble strong').innerText(), /answer/);
  // Its composer wears the main composer's styles.
  const radius = (selector) => page.locator(selector).evaluate((el) => getComputedStyle(el).borderRadius);
  assert.equal(
    await radius('.dock-pane [data-ref="chat-send"]'),
    await radius('#chat-send'),
    'send button styled like the main one',
  );
  console.log('ok - a docked chat has the main composer and transcript rows');

  // Its own context meter.
  const ring = pane.locator('[data-ref="chat-context-indicator"]');
  assert.match(await ring.innerText(), /Context 10%/);
  assert.doesNotMatch(
    await page.locator('#chat-context-indicator').innerText(),
    /10%/,
    'the main header ring keeps the main chat',
  );
  assert.doesNotMatch(await page.locator('#sb-context').innerText(), /10%/, 'the status bar meter keeps the main chat');
  await ring.hover();
  await pane.locator('[data-ref="usage-pop"]').waitFor({ state: 'visible' });
  assert.match(await pane.locator('[data-ref="usage-context-pct"]').innerText(), /10%/);
  assert.match(await pane.locator('[data-ref="chat-active-cwd"]').innerText(), /shop/);
  await shot('chat-pane-usage');
  await page.mouse.move(10, 400);
  console.log('ok - a docked chat shows its own context use');

  const mainModel = await page.locator('#chat-model-name').innerText();
  const mainEffort = await page.locator('#chat-model-effort').innerText();

  // Effort for this pane's thread only.
  await pane.locator('[data-ref="chat-model-select"]').click();
  const menu = page.locator('.dock-pane [data-ref="chat-model-menu"]');
  await menu.waitFor({ state: 'visible' });
  await shot('chat-pane-menu');
  await menu.locator('.effort-chip', { hasText: 'High' }).click();
  await page.keyboard.press('Escape');
  assert.equal(await pane.locator('[data-ref="chat-model-effort"]').innerText(), 'High');
  await pane.locator('[data-ref="chat-input"]').fill('Run the tests again');
  await pane.locator('[data-ref="chat-input"]').press('Enter');
  await page.waitForTimeout(400);
  assert.deepEqual(posts.at(-1), { threadId: SIDE, message: 'Run the tests again', model: 'gpt-5.5', effort: 'high' });
  console.log('ok - a docked chat sends with its own effort');

  // Another model in the pane: the main chat keeps its model.
  await pane.locator('[data-ref="chat-model-select"]').click();
  await menu.locator('[data-pick="gpt-5.5-mini"]').click();
  assert.equal(await pane.locator('[data-ref="chat-model-name"]').innerText(), 'GPT-5.5 mini');
  assert.equal(await page.locator('#chat-model-name').innerText(), mainModel, 'the main chat keeps its model');
  assert.equal(await page.locator('#chat-model-effort').innerText(), mainEffort, 'the main chat keeps its effort');
  assert.equal(
    await page.evaluate(() => localStorage.getItem('il-selected-model')),
    'gpt-5.5',
    'the model for new main chats is unchanged',
  );
  console.log('ok - changing a docked chat model leaves the main chat model alone');

  // A conversation keeps its model, so sending starts a new chat in the pane.
  await pane.locator('[data-ref="chat-input"]').fill('Try the small model');
  await pane.locator('[data-ref="chat-input"]').press('Enter');
  await page.locator('#chat-provider-switch-confirm').click();
  await page
    .locator(`.dock-pane[data-pane-kind="chat:${FRESH}"] .chat-msg.me`, { hasText: 'Try the small model' })
    .waitFor({ timeout: 8000 });
  const started = posts.at(-1);
  assert.equal(started.newChat, true);
  assert.equal(started.model, 'gpt-5.5-mini');
  assert.equal(started.cwd, FOLDER);
  assert.ok(!posts.some((body) => !body.threadId && !body.newChat), 'nothing was sent to the main chat');
  assert.match(await page.locator('#chat-transcript').innerText(), /Main answer/, 'the main transcript is unchanged');
  assert.equal(await page.locator('#chat-model-name').innerText(), mainModel);
  const layout = JSON.parse(await page.evaluate(() => localStorage.getItem('il-pane-layout')));
  assert.deepEqual(
    layout.panes.map((entry) => entry.kind),
    [`chat:${FRESH}`],
  );
  await shot('chat-pane');
  console.log('ok - another model starts a new chat in the pane, not in the main view');
} finally {
  await browser.close();
}
