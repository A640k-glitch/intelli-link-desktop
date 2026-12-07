import { chromium } from 'playwright';

const token = process.argv[2] || '';
const theme = process.argv[3] || 'pitch-black';
const view = process.argv[4] || 'sessions';
const out = process.argv[5] || 'shot.png';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await page.addInitScript(([t, th]) => {
  localStorage.setItem('il-token', t);
  localStorage.setItem('il-theme', th);
  localStorage.setItem('il-permissions-seen', '1');
  localStorage.setItem('il-onboarded', '1');
}, [token, theme]);
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(2200);
await page.evaluate(v => {
  const nav = document.querySelector(`.nav [data-view="${v}"]`) || document.querySelector(`[data-view="${v}"]`);
  nav?.click();
}, view);
await page.waitForTimeout(1200);
await page.screenshot({ path: out, fullPage: false });
await browser.close();
console.log(out);
