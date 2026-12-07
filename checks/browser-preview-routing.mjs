import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
try {
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('il-onboarded', '1'));
  await page.goto('http://127.0.0.1:8899/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.openInAppBrowser === 'function');
  await page.evaluate(() => {
    const link = document.createElement('a');
    link.href = 'http://127.0.0.1:8899/preview-check';
    link.textContent = 'Preview check';
    document.body.append(link);
  });
  await page.getByText('Preview check').dispatchEvent('click');
  assert.equal(await page.locator('#browser-sidebar').getAttribute('hidden'), null);
  assert.equal(await page.locator('#browser-frame').getAttribute('src'), 'http://127.0.0.1:8899/preview-check');
  const desktop = await browser.newPage();
  await desktop.addInitScript(() => {
    localStorage.setItem('il-onboarded', '1');
    window.__TAURI__ = { core: { invoke: async command => { window.__externalOpens ??= []; if (command === 'open_external') window.__externalOpens.push(command); return {}; } } };
  });
  await desktop.goto('http://127.0.0.1:8899/', { waitUntil: 'domcontentloaded' });
  await desktop.waitForFunction(() => typeof window.openInAppBrowser === 'function');
  const result = await desktop.evaluate(() => {
    const link = document.createElement('a');
    link.href = 'https://example.com/preview';
    document.body.append(link);
    link.click();
    return { src: document.querySelector('#browser-frame')?.getAttribute('src'), external: window.__externalOpens?.length || 0 };
  });
  assert.equal(result.src, 'https://example.com/preview');
  assert.equal(result.external, 0);
  console.log('Preview links opened in-app in browser and desktop modes.');
} finally {
  await browser.close();
}
