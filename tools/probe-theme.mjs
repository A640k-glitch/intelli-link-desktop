import { chromium } from 'playwright';

const token = process.argv[2] || '';
const theme = process.argv[3] || 'pitch-black';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(([t, th]) => {
  localStorage.setItem('il-token', t);
  localStorage.setItem('il-theme', th);
  localStorage.setItem('il-permissions-seen', '1');
  localStorage.setItem('il-onboarded', '1');
}, [token, theme]);
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
const info = await page.evaluate(() => {
  const bg = sel => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { background: cs.backgroundColor, backgroundImage: cs.backgroundImage, color: cs.color };
  };
  return {
    dataTheme: document.documentElement.getAttribute('data-theme'),
    bodyClass: document.body.className,
    storedTheme: localStorage.getItem('il-theme'),
    token: localStorage.getItem('il-token')?.slice(0, 8),
    status: document.querySelector('#tb-status-text')?.textContent,
    home: bg('.home-connectivity'),
    quick: bg('#view-home .quick'),
    card: bg('#view-home .card'),
    userMsg: bg('.msg.user .msg-body'),
    navActive: bg('.nav-item.active'),
    sessActive: bg('.sess-row.active'),
  };
});
console.log(JSON.stringify(info, null, 2));
await browser.close();
