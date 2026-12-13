// Drive the actual popovers and custom Settings dropdowns. No requests reach a user account.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const browser = await chromium.launch({ channel: 'msedge' });
const modes = { codex: 'ask', claude: 'acceptEdits', opencode: 'ask' };
const models = { codex: 'gpt-fixture', claude: 'claude-future-1', opencode: 'opencode/test/provider' };
try {
  for (const [provider, next, original, selector] of [
    ['codex', 'auto', 'ask', 'codex-permission-mode'],
    ['claude', 'plan', 'acceptEdits', 'claude-permission'],
    ['opencode', 'auto', 'ask', 'opencode-permission-mode'],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.accept());
    const threadId = '11111111-1111-4111-8111-111111111111';
    const model = models[provider];
    const chat = {
      threadId,
      provider,
      model,
      cwd: 'C:\\fixture',
      state: 'working',
      executionId: 'turn-1',
      observedPermission: original,
      messages: [{ id: 'm1', role: 'user', text: 'Test', at: new Date().toISOString() }],
    };
    await page.addInitScript(
      ({ threadId, model }) => {
        localStorage.setItem('il-onboarded', '1');
        localStorage.setItem('il-selected-model', model);
        localStorage.setItem('il-last-page', 'chat');
        localStorage.setItem('il-selected', threadId);
      },
      { threadId, model },
    );
    let fail = false;
    const writes = [];
    await page.route('**/*', (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === new URL(base).origin) return route.continue();
      const path = url.pathname;
      let json = {};
      if (path === '/health' || path === '/pair-token')
        json = { ok: true, service: 'intelli-link-companion', token: 'fixture' };
      if (path === '/threads') json = { data: [{ ...chat, id: threadId, title: 'Fixture' }] };
      if (path === '/providers')
        json = {
          providers: Object.keys(models).map((id) => ({
            id,
            connected: true,
            chatReady: true,
            permissionMode: modes[id],
            models: [{ id: models[id], displayName: models[id], provider: id }],
          })),
        };
      if (path === '/chat' || path === '/chat/select' || path === '/chat/open') json = chat;
      const config = /^\/(codex|claude|opencode)\/config$/.exec(path);
      if (config) {
        const id = config[1];
        if (req.method() === 'POST') {
          writes.push([id, req.postDataJSON().permissionMode]);
          if (fail) return route.fulfill({ status: 500, json: { error: 'Save failed' } });
          modes[id] = req.postDataJSON().permissionMode;
        }
        json = { permissionMode: modes[id], saved: true };
      }
      return route.fulfill({ json });
    });
    await page.goto(new URL('/#chat', base).href);
    await page.locator('#splash').waitFor({ state: 'detached', timeout: 12000 });
    const chip = page.locator('#chat-permission-select');
    await page.waitForFunction(
      () => document.querySelector('#chat-permission-name').textContent.includes('live'),
      null,
      { timeout: 6000 },
    );
    const menu = page.locator('#chat-permission-menu');
    const option = (value) => menu.locator('[data-level="' + value + '"]');
    const setting = page.locator('#' + selector);
    const save = () =>
      page.waitForResponse(
        (response) => response.url().endsWith('/' + provider + '/config') && response.request().method() === 'POST',
      );
    const pick = async (value) => {
      await chip.click();
      const saved = save();
      await option(value).click();
      await saved;
      await page.waitForFunction(() => !document.querySelector('#chat-permission-menu').matches(':popover-open'));
    };
    await pick(next);
    assert.equal(modes[provider], next);
    await chip.click();
    const labels = await menu.locator('.permission-option').allTextContents();
    await menu.locator('.permission-settings').click();
    const settingsButton = page.locator('.cselect').filter({ has: setting }).locator('.cselect-btn');
    await settingsButton.waitFor();
    assert.equal(await setting.inputValue(), next);
    assert.deepEqual(await setting.locator('option').allTextContents(), labels);
    assert.equal(await settingsButton.innerText(), await setting.locator('option:checked').innerText());
    await settingsButton.click();
    const saved = save();
    await page.locator('.cselect-menu:visible [data-val="' + original + '"]').click();
    await saved;
    await page.goto(new URL('/#chat', base).href);
    await page.reload();
    await page.locator('#splash').waitFor({ state: 'detached', timeout: 12000 });
    await chip.click();
    assert.equal(await option(original).getAttribute('aria-checked'), 'true');
    await chip.click();
    fail = true;
    await pick(next);
    await page.waitForFunction(
      ({ selector, original }) => document.getElementById(selector).value === original,
      { selector, original },
      { timeout: 3000 },
    );
    assert.equal(await option(original).getAttribute('aria-checked'), 'true');
    assert.deepEqual(writes, [
      [provider, next],
      [provider, original],
      [provider, next],
    ]);
    assert.deepEqual(errors, []);
    console.log('ok', provider, 'popover to Settings, Settings to popover, reload, failed-save rollback');
    await page.close();
  }
} finally {
  await browser.close();
}
