import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('il-onboarded', '1');
    window.__openedFiles = [];
    window.__TAURI__ = { core: { invoke: async (command, args) => {
      if (command === 'reveal_in_explorer') window.__openedFiles.push(args.path);
      return {};
    } } };
  });
  await page.route('**/app.js?*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()) + '\nwindow.__renderMessageForCheck = renderMessage;' });
  });
  await page.goto('http://127.0.0.1:8899/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.__renderMessageForCheck === 'function');
  const path = 'C:/Users/USER/My Report.msi';
  await page.evaluate(path => {
    const bubble = document.createElement('div');
    const outputs = document.createElement('div');
    document.body.append(bubble, outputs);
    window.__renderMessageForCheck(bubble, outputs, `[Download the MSI](<${path}>)`, true);
    window.__fileOutputForCheck = outputs;
  }, path);
  assert.equal(await page.locator('.message-output[data-local-path]').count(), 1);
  await page.locator('.message-output[data-local-path]').dispatchEvent('click');
  assert.deepEqual(await page.evaluate(() => window.__openedFiles), [path]);
  console.log('Local file output revealed through the desktop command.');
} finally {
  await browser.close();
}
