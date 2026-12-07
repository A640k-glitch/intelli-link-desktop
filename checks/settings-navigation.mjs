import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Exercises the visible settings surface in an isolated browser profile.
const browser = await chromium.launch({ headless: true, ...(process.env.INTELLI_LINK_CHROME ? { executablePath: process.env.INTELLI_LINK_CHROME } : { channel: 'chrome' }) });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto((process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/') + '#settings/appearance');
  await page.locator('#settings-heading').waitFor({ state: 'visible' });
  const settings = page.locator('#view-settings');
  const measure = () => page.locator('#view-settings .settings-layout > .page').evaluate(el => ({
    scroll: el.scrollTop,
    top: el.getBoundingClientRect().top,
    heading: el.querySelector('#settings-heading').getBoundingClientRect().top,
  }));
  await page.waitForFunction(() => { const s = document.getElementById('splash'); return !s || s.hidden || getComputedStyle(s).display === 'none' || getComputedStyle(s).pointerEvents === 'none'; }, null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const clickVisible = async selector => {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box, `${selector} must be visible`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await clickVisible('[data-density-val="compact"]');
  await page.waitForTimeout(300);
  const compact = await measure();
  assert.ok(compact.heading >= compact.top, 'switching density must not hide the Settings heading');
  assert.equal(await settings.evaluate(el => getComputedStyle(el).animationName), 'none', 'Settings must not replay a page entrance animation');
  assert.equal(await page.locator('#pane-appearance').evaluate(el => getComputedStyle(el).animationName), 'none', 'Appearance must not replay an entry animation after changing density');
  await page.locator('#settings-tabs [data-tab="agents"]').click();
  await page.locator('#settings-tabs [data-tab="appearance"]').click();
  await page.waitForTimeout(300);
  const densityNow = () => page.evaluate(() => document.documentElement.dataset.density || 'comfortable');
  assert.equal(await densityNow(), 'compact', 'changing Settings section must not undo the chosen density');
  for (const tab of ['general', 'voice', 'appearance']) {
    await page.locator(`#settings-tabs [data-tab="${tab}"]`).click();
    await page.waitForTimeout(150);
  }
  await page.evaluate(() => { location.hash = '#agents'; });
  await page.waitForTimeout(200);
  await page.evaluate(() => { location.hash = '#settings/appearance'; });
  await page.waitForTimeout(300);
  assert.equal(await densityNow(), 'compact', 'leaving and reopening Settings must not undo the chosen density');
  const afterNavigation = await measure();
  assert.ok(afterNavigation.heading >= afterNavigation.top, 'returning to Appearance must keep its heading visible');
  await clickVisible('[data-density-val="comfortable"]');
  await page.waitForTimeout(300);
  const comfortable = await measure();
  assert.ok(comfortable.heading >= comfortable.top, 'switching back must not hide the Settings heading');
  console.log('Settings navigation and density stay stable.');
} finally {
  await browser.close();
}
