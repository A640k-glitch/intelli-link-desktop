import { chromium } from 'playwright';

const token = process.argv[2] || '';
const theme = process.argv[3] || 'pitch-black';
const view = process.argv[4] || 'home';

const browser = await chromium.launch({ headless: true, channel: 'msedge' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(([t, th]) => {
  localStorage.setItem('il-token', t);
  localStorage.setItem('il-theme', th);
  localStorage.setItem('il-permissions-seen', '1');
  localStorage.setItem('il-onboarded', '1');
}, [token, theme]);
await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle' });
await page.waitForTimeout(2600);
await page.evaluate(v => {
  const nav = document.querySelector(`.nav [data-view="${v}"]`) || document.querySelector(`[data-view="${v}"]`);
  nav?.click();
}, view);
await page.waitForTimeout(1200);
const list = await page.evaluate(() => {
  const out = [];
  const isGreen = s => /rgba?\(\s*(19[0-9]|2[0-4][0-9])\s*,\s*(2[0-4][0-9]|25[0-5])\s*,\s*(1[0-6][0-9]|1[0-9][0-9])\b/.test(s) || /rgba\(198,\s*244,\s*124/.test(s) || /rgba\(185,\s*233,\s*135/.test(s) || /rgba\(103,\s*151,\s*89/.test(s);
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width * r.height < 8000) continue;
    const cs = getComputedStyle(el);
    const bg = cs.backgroundColor;
    const img = cs.backgroundImage;
    const greenBg = isGreen(bg) && bg !== 'rgba(0, 0, 0, 0)';
    const greenImg = isGreen(img);
    if (!greenBg && !greenImg) continue;
    const cls = (el.className && typeof el.className === 'string') ? el.className.split(/\s+/).slice(0,4).join('.') : '';
    out.push({
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      cls,
      w: Math.round(r.width),
      h: Math.round(r.height),
      bg,
      img: img === 'none' ? '' : img.slice(0, 180),
    });
  }
  const seen = new Set();
  return out.filter(o => {
    const k = o.tag + '#' + o.id + '.' + o.cls + o.w + 'x' + o.h;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 60);
});
console.log(JSON.stringify(list, null, 2));
await browser.close();
