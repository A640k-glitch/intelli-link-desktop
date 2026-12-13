import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const companion = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const threadId = '11111111-1111-4111-8111-111111111111';
const otherThreadId = '22222222-2222-4222-8222-222222222222';
const recent = new Date().toISOString();
const older = new Date(Date.now() - 60 * 86_400_000).toISOString();
const messages = Array.from({ length: 2000 }, (_, index) => ({
  id: `message-${index}`,
  role: index % 2 ? 'assistant' : 'user',
  text: `History message ${index + 1}`,
  at: '2026-01-01T00:00:00.000Z',
}));
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({ viewport: { width: 1885, height: 1038 } });
try {
  const page = await context.newPage();
  await page.addInitScript((id) => {
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-last-page', 'chat');
    if (!localStorage.getItem('il-session')) localStorage.setItem('il-session', id);
    localStorage.setItem(
      'il-pane-layout',
      JSON.stringify({ orientation: 'side', panes: [{ kind: 'sessions', width: 700 }], focused: 'sessions' }),
    );
    sessionStorage.setItem('factory-token', 'fixture-token');
  }, threadId);
  await page.route(`${companion}/**`, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname === '/threads')
      return route.fulfill({
        json: {
          data: [
            { id: otherThreadId, provider: 'codex', name: 'Other chat', updatedAt: older },
            { id: threadId, provider: 'codex', name: 'History fixture', updatedAt: recent },
          ],
        },
        headers,
      });
    if (url.pathname === '/chat' || url.pathname === '/chat/select') {
      const selectedId =
        url.pathname === '/chat/select'
          ? request.postDataJSON().threadId
          : url.searchParams.get('threadId') || threadId;
      const source = selectedId === threadId ? messages : [{ id: 'other', role: 'user', text: 'Other conversation' }];
      const end = Math.min(messages.length, Math.max(0, Number(url.searchParams.get('before')) || messages.length));
      const actualEnd = Math.min(end, source.length);
      const start = Math.max(0, actualEnd - 160);
      return route.fulfill({
        json: {
          threadId: selectedId,
          provider: 'codex',
          model: 'fixture',
          state: 'idle',
          messages: source.slice(start, actualEnd),
          messageCount: source.length,
          messageStart: start,
          messageEnd: actualEnd,
          hasEarlierMessages: start > 0,
        },
        headers,
      });
    }
    return route.fulfill({ json: { data: [] }, headers });
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.locator('#window').waitFor({ state: 'visible' });
  await page.locator('a.nav-item[data-view="chat"]').evaluate((button) => button.click());
  await page.locator('#chat-transcript .chat-msg').first().waitFor();
  assert.equal(await page.locator('#chat-transcript .chat-msg').count(), 160);
  assert.match(await page.locator('#chat-transcript .chat-msg').first().textContent(), /History message 1841/);
  const firstMessageShows = (text) =>
    page.waitForFunction(
      (expected) => document.querySelector('#chat-transcript .chat-msg')?.textContent.includes(expected),
      text,
      { timeout: 10_000 },
    );
  await page.locator('#chat-history-older').click();
  await firstMessageShows('History message 1681');
  assert.equal(await page.locator('#chat-transcript .chat-msg').count(), 160);
  await page.locator('#chat-history-newer').click();
  await firstMessageShows('History message 1841');
  await page.locator('#chat-history-older').click();
  await firstMessageShows('History message 1681');
  await page.getByRole('button', { name: 'Jump to latest' }).click({ timeout: 3000 });
  await firstMessageShows('History message 1841');
  await page.waitForFunction(() => document.querySelector('#chat-scroll-bottom').hidden);
  await page.evaluate(() => {
    const view = document.querySelector('#view-chat');
    view.style.width = '700px';
    view.style.maxWidth = '700px';
    window.dispatchEvent(new Event('resize'));
  });
  assert.equal(await page.locator('#chat-split').evaluate((el) => el.classList.contains('history-compact')), false);
  const oldChat = page.locator(`#chat-history-list [data-chat-id="${otherThreadId}"]`);
  assert.equal(await oldChat.count(), 0, 'chat history hides older rows by default');
  await page.locator('#chat-show-older').click();
  await oldChat.evaluate((button) => button.click());
  await page.waitForFunction((id) => localStorage.getItem('il-session') === id, otherThreadId);
  await page.waitForFunction(() =>
    document.querySelector('#chat-transcript .chat-msg')?.textContent.includes('Other conversation'),
  );
  await page.locator(`#chat-history-list [data-chat-id="${threadId}"]`).evaluate((button) => button.click());
  await page.waitForFunction((id) => localStorage.getItem('il-session') === id, threadId);
  assert.equal(
    await page.locator('#chat-split').evaluate((el) => el.classList.contains('history-collapsed')),
    false,
    'full-width chat list stays open while switching chats in split view',
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#chat-transcript .chat-msg').first().waitFor();
  assert.equal(
    await page.evaluate(() => localStorage.getItem('il-session')),
    threadId,
    'refresh retains selected conversation',
  );
  assert.match(await page.locator('#chat-transcript .chat-msg').first().textContent(), /History message 1841/);
  const scrolledTop = await page.evaluate(() => {
    const scroller = document.querySelector('#chat-messages');
    scroller.scrollTop = Math.round((scroller.scrollHeight - scroller.clientHeight) / 2);
    scroller.dispatchEvent(new Event('scroll'));
    return scroller.scrollTop;
  });
  assert(scrolledTop > 100, 'fixture should have a scrollable transcript');
  await page.waitForTimeout(250);
  messages.push({
    id: 'message-2000',
    role: 'assistant',
    text: 'History message 2001',
    at: '2026-01-01T00:00:00.000Z',
  });
  await page.locator('#chat-refresh').evaluate((button) => button.click());
  await page.waitForTimeout(500);
  assert.match(
    await page.locator('#chat-transcript .chat-msg').first().textContent(),
    /History message 1841/,
    'incoming output does not replace the page being read',
  );
  const heldTop = await page.locator('#chat-messages').evaluate((el) => el.scrollTop);
  assert(Math.abs(heldTop - scrolledTop) < 30, 'incoming output leaves the scroll position in place');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#chat-transcript .chat-msg').first().waitFor();
  assert.match(
    await page.locator('#chat-transcript .chat-msg').first().textContent(),
    /History message 1841/,
    'restart restores the history page being read',
  );
  await page.locator('#splash').waitFor({ state: 'detached' });
  await page.waitForTimeout(200);
  const restoredTop = await page.locator('#chat-messages').evaluate((el) => el.scrollTop);
  assert(
    Math.abs(restoredTop - scrolledTop) < 30,
    `restart restores the scroll position (before ${scrolledTop}, after ${restoredTop})`,
  );
  await page.evaluate(() => {
    const scroller = document.querySelector('#chat-messages');
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event('scroll'));
  });
  await firstMessageShows('History message 1842');
  await page
    .waitForFunction(
      () => {
        const el = document.querySelector('#chat-messages');
        return el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
      },
      null,
      { timeout: 5_000 },
    )
    .catch(() => assert.fail('returning to the bottom follows the newest output'));
  const oldSession = page.locator(`#session-list [data-session="${otherThreadId}"]`);
  assert.equal(await oldSession.count(), 0, 'Sessions hides older rows by default');
  await page.locator('#sessions-show-older').click();
  await oldSession.evaluate((button) => button.click());
  await page.locator('#detail-open').evaluate((button) => button.click());
  await page.waitForFunction((id) => localStorage.getItem('il-session') === id, otherThreadId);
  await page.waitForFunction(() =>
    document.querySelector('#chat-transcript .chat-msg')?.textContent.includes('Other conversation'),
  );
  console.log('ok - history paging, selected chat, scroll follow, split sidebar, and docked Sessions Open chat');
} finally {
  await context.close();
  await browser.close();
}
