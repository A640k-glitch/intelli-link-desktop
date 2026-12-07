import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Dragging a split-view divider moves it with the pointer at every UI zoom
// (100%, 125%, 90%): the pane edge ends near the cursor, not scaled by zoom.
// Requires `npm run preview` (http://127.0.0.1:8899, or set INTELLI_LINK_BASE).
// Companion calls are stubbed.

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const COMPANION = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const FOLDER = 'C:\\Users\\USER\\projects\\shop';
const NOW = new Date().toISOString();
const MAIN = '11111111-1111-4111-8111-111111111111';
const SIDE = '22222222-2222-4222-8222-222222222222';

const threads = [
  { id: MAIN, provider: 'codex', name: 'Main chat', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, lastActivityAt: NOW, model: 'gpt-5.5' },
  { id: SIDE, provider: 'codex', name: 'Docked chat', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, lastActivityAt: NOW, model: 'gpt-5.5' },
];
const providers = {
  providers: [
    { id: 'codex', name: 'ChatGPT / Codex', installed: true, accountKnown: true, connected: true, chatReady: true, models: [
      { id: 'gpt-5.5', displayName: 'GPT-5.5', supportedReasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium', contextWindow: 400000 },
      { id: 'gpt-5.5-mini', displayName: 'GPT-5.5 mini', supportedReasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'low', contextWindow: 400000 },
    ] },
  ],
  codexAccount: { type: 'chatgpt', plan: 'plus' },
};
const chat = (threadId, messages, extra = {}) => ({
  provider: 'codex', threadId, model: 'gpt-5.5', state: 'idle', cwd: FOLDER, createdAt: NOW, updatedAt: NOW, usage: null, messages, ...extra,
});
const mainChat = chat(MAIN, [
  { id: 'm1', role: 'user', text: 'Main question', at: NOW },
  { id: 'm2', role: 'assistant', text: 'Main answer', at: NOW },
]);
const sideMessages = [
  { id: 's1', role: 'user', text: 'Docked question', at: NOW },
  { id: 's2', role: 'tool', text: 'npm test', command: 'npm test', output: 'ok', status: 'Completed', exitCode: 0, at: NOW },
  { id: 's3', role: 'assistant', text: 'Docked **answer**', at: NOW },
];
const sideUsage = { total_token_usage: { input_tokens: 40000, output_tokens: 2000, total_tokens: 42000 }, last_token_usage: { input_tokens: 40000 }, model_context_window: 400000 };
const sideChat = chat(SIDE, sideMessages, { usage: sideUsage });

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
  for (const zoom of [100, 125, 90]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', error => console.error('pageerror:', error.message));
    await page.addInitScript(({ SIDE, zoom }) => {
      if (sessionStorage.getItem('split-drag-check')) return;
      sessionStorage.setItem('split-drag-check', '1');
      localStorage.clear();
      localStorage.setItem('il-onboarded', '1');
      localStorage.setItem('il-theme', 'glass');
      localStorage.setItem('il-zoom', String(zoom));
      localStorage.setItem('il-last-page', 'chat');
      localStorage.setItem('il-selected-model', 'gpt-5.5');
      localStorage.setItem('il-pane-layout', JSON.stringify({ panes: [{ kind: `chat:${SIDE}`, width: 400 }], focused: `chat:${SIDE}` })); // saved widths are kept at startup, so leave room to drag at 125% zoom
    }, { SIDE, zoom });
    // Nothing reaches a real companion: routes not stubbed below answer empty.
    // (Later routes win, so this one is registered first.)
    await page.route(`${COMPANION}/**`, route => route.fulfill({ json: {} }));
    await page.route(`${COMPANION}/health`, route => route.fulfill({ json: { ok: true, service: 'intelli-link-companion' } }));
    await page.route(`${COMPANION}/pair-token`, route => route.fulfill({ json: { ok: true, token: 'check-token', service: 'intelli-link-companion' } }));
    await page.route(`${COMPANION}/threads`, route => route.fulfill({ json: { data: threads } }));
    await page.route(`${COMPANION}/capabilities`, route => route.fulfill({ json: { data: [] } }));
    await page.route(`${COMPANION}/approvals*`, route => route.fulfill({ json: { data: [] } }));
    await page.route(`${COMPANION}/accounts`, route => route.fulfill({ json: { accounts: [] } }));
    await page.route(`${COMPANION}/providers*`, route => route.fulfill({ json: providers }));
    await page.route(`${COMPANION}/codex/config`, route => route.fulfill({ json: {} }));
    await page.route(`${COMPANION}/chat/select`, route => route.fulfill({ json: mainChat }));
    await page.route(`${COMPANION}/chat/open`, route => {
      const { threadId } = route.request().postDataJSON();
      return route.fulfill({ json: threadId === SIDE ? sideChat : mainChat });
    });
    await page.route(`${COMPANION}/chat?*`, route => {
      const threadId = new URL(route.request().url()).searchParams.get('threadId');
      return route.fulfill({ json: threadId === SIDE ? sideChat : mainChat });
    });

    await page.goto(BASE, { waitUntil: 'domcontentloaded' });
    await page.locator('.dock-pane.is-chat .chat-msg.agent').first().waitFor({ timeout: 15000 });
    await page.locator('#splash').waitFor({ state: 'detached', timeout: 15000 });
    const info = () => page.evaluate(() => {
      const handle = document.querySelector('.dock-pane .dock-resize').getBoundingClientRect();
      const pane = document.querySelector('.dock-pane').getBoundingClientRect();
      return { handleX: Math.round(handle.left + handle.width / 2), paneLeft: Math.round(pane.left) };
    });
    const y = 450;
    const start = await info();
    await page.mouse.move(start.handleX, y);
    await page.mouse.down();
    await page.mouse.move(start.handleX - 2, y, { steps: 1 });
    const nudged = await info();
    await page.mouse.move(start.handleX - 120, y, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    const end = await info();
    assert.ok(Math.abs(nudged.paneLeft - start.paneLeft) <= 8, `${zoom}%: a small movement stays close to the cursor`);
    assert.ok(Math.abs(end.paneLeft - (start.paneLeft - 120)) < 24, `${zoom}%: the divider ends near the pointer (${start.paneLeft} → ${end.paneLeft})`);
    console.log(`split drag passed at ${zoom}% zoom`);
    await context.close();
  }
} finally { await browser.close(); }
