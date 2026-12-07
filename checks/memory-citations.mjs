// A Codex reply's <oai-mem-citation> block renders as a "From memory" line,
// never as raw tags or rollout ids. Run with the preview server up.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.PREVIEW_URL || 'http://127.0.0.1:8899/';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => localStorage.setItem('il-onboarded', '1'));
  await page.route('**/app.js?*', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()) + '\nwindow.__renderMessageForCheck = renderMessage;' });
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.__renderMessageForCheck === 'function');
  const result = await page.evaluate(() => {
    const bubble = document.createElement('div');
    bubble.className = 'message-prose';
    const outputs = document.createElement('div');
    document.body.append(bubble, outputs);
    window.__renderMessageForCheck(bubble, outputs, [
      "I'd verify the current behavior first.",
      '',
      '<oai-mem-citation>',
      '<citation_entries>',
      'MEMORY.md:33-38|note=[prior Sessions lifecycle context]',
      '</citation_entries>',
      '<rollout_ids>',
      '01a23651-11a6-79f3-a1f1-fbc219c6012e',
      '</rollout_ids>',
      '</oai-mem-citation>',
    ].join('\n'), true);
    return { text: bubble.textContent, sources: bubble.querySelector('.memory-sources')?.textContent };
  });
  assert.ok(!result.text.includes('01a23651'), 'rollout id leaked into the reply');
  assert.ok(!result.text.includes('|note='), 'raw citation entry leaked into the reply');
  assert.equal(result.sources, 'From memoryMEMORY.md · lines 33–38prior Sessions lifecycle context');
  console.log('Memory citations render as a From memory line.');
} finally {
  await browser.close();
}
