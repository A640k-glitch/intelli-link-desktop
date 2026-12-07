import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  let signedIn = false;
  let accountKnown = false;
  let cancelledId;
  await page.addInitScript(() => {
    localStorage.setItem('il-onboarded', '1');
    sessionStorage.setItem('factory-token', 'test');
    window.focus = () => { window.focusRequests = (window.focusRequests || 0) + 1; };
  });
  await page.route('**/verify-device', route => route.fulfill({ body: 'Test sign-in' }));
  await page.route('http://127.0.0.1:4174/**', route => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/codex-login/cancel') cancelledId = route.request().postDataJSON().loginId;
    const fixtures = {
      '/codex-login': { loginId: 'test-login', verificationUrl: base + 'verify-device', userCode: 'TEST' },
      '/codex-login/status': { loginId: 'test-login', status: signedIn ? 'success' : 'pending' },
      '/codex-account': { type: signedIn ? 'chatgpt' : null },
      '/providers': { providers: [{ id: 'codex', name: 'ChatGPT / Codex', installed: true, accountKnown, connected: signedIn, chatReady: signedIn }], codexAccount: { type: signedIn ? 'chatgpt' : null } },
      '/threads': { data: [] },
    };
    return route.fulfill({ json: fixtures[pathname] || {} });
  });
  await page.goto(base + '#guide');
  await page.getByText('Account status unavailable', { exact: true }).first().waitFor();
  assert.equal(await page.locator('#guide-provider-list button').count(), 0);
  accountKnown = true;
  await page.reload();
  await page.locator('#guide-provider-list button').click();
  await page.locator('#codex-dialog-close').click();
  await page.locator('a.nav-item[data-view="home"]').click();
  await page.reload();
  signedIn = true;
  await page.waitForFunction(() => location.hash === '#guide' && window.focusRequests === 1, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('#guide-provider-list').innerText.includes('ready for chat') &&
    document.querySelector('#view-guide [data-check="codex"] .check-detail').textContent.includes('Signed in'));
  assert.equal(await page.locator('#codex-login-dialog').evaluate(dialog => dialog.open), false);
  console.log('ok - verified link returns to the initiating guide after navigation and reload, with consistent readiness');
  signedIn = false;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.locator('#guide-provider-list button').click();
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/codex-login/cancel')),
    page.locator('#codex-dialog-cancel').click(),
  ]);
  assert.equal(cancelledId, 'test-login');
  signedIn = true;
  await page.goto(base + '#home');
  await page.reload();
  await page.locator('#home-account-status').getByText(/chatgpt/i).waitFor();
  assert.equal(new URL(page.url()).hash, '#home');
  assert.equal(await page.evaluate(() => window.focusRequests || 0), 0);
  console.log('ok - cancel applies only to its sign-in and leaves later navigation in place');
} finally { await browser.close(); }
