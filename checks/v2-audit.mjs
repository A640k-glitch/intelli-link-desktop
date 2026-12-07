import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

// Redesign v2 audit: opens every page, settings section and overlay in each
// theme and reports what breaks the v2 rules (Figma "Redesign v2"):
//   tint     a green or teal surface or text colour (the old glass palette)
//   contrast text under 3:1 against what is behind it
//   line     a visible border, divider or outline that is not a control
//   bleed    a text field painting its own fill inside a filled field or card
//   wide     an open menu far wider than its longest row
//   overflow something pushed past the window's right edge
// Requires a preview with its companion (INTELLI_LINK_BASE, default :8899).
// INTELLI_LINK_SHOTS=<folder> saves a screenshot per state.
// INTELLI_LINK_ONLY=home,chat limits the states; INTELLI_LINK_THEMES=white.
// Exit code 1 when anything is found.

const BASE = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const SHOTS = process.env.INTELLI_LINK_SHOTS || '';
const THEMES = (process.env.INTELLI_LINK_THEMES || 'white,obsidian,pitch-black').split(',');
const WIDTHS = (process.env.INTELLI_LINK_WIDTHS || '1440').split(',').map(Number);
const ONLY = process.env.INTELLI_LINK_ONLY ? process.env.INTELLI_LINK_ONLY.split(',') : null;
const launch = process.env.INTELLI_LINK_CHROME ? { executablePath: process.env.INTELLI_LINK_CHROME } : { channel: 'chrome' };
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const pages = ['home', 'chat', 'runs', 'sessions', 'agents', 'tools', 'voice', 'feedback', 'guide'];
const settings = ['appearance', 'providers', 'connection', 'instructions', 'library', 'voice', 'permissions', 'data', 'about'];
const states = [
  ...pages.map(name => ({ name, hash: `#${name}` })),
  ...settings.map(name => ({ name: `settings-${name}`, hash: `#settings/${name}` })),
  { name: 'palette', hash: '#home', open: async page => { await page.keyboard.press('Control+k'); } },
  { name: 'split-menu', hash: '#chat', open: async page => { await page.click('#tb-split-btn'); } },
  { name: 'usage', hash: '#chat', open: async page => { await page.click('#usage-btn'); } },
  { name: 'model-menu', hash: '#chat', open: async page => { await page.click('#chat-model-select'); } },
  { name: 'workspace-menu', hash: '#home', open: async page => { await page.click('#workspace-btn'); } },
  { name: 'browser', hash: '#chat', open: async page => { await page.click('#tb-browser-btn'); } },
  { name: 'chat-more', hash: '#chat', open: async page => { await page.click('#chat-more-btn'); } },
  { name: 'startup-select', hash: '#profile', open: async page => { await page.click('#profile-start + .cselect-btn, .cselect:has(#profile-start) .cselect-btn'); } },
  { name: 'home-target', hash: '#home', open: async page => { await page.click('#home-plus'); await page.waitForTimeout(200); await page.click('[data-home-continue]'); } },
  { name: 'home-model', hash: '#home', open: async page => { await page.click('#home-model'); } },
  { name: 'home-folder', hash: '#home', open: async page => { await page.click('#home-folder'); } },
  { name: 'plus-menu', hash: '#chat', open: async page => { await page.click('#chat-plus'); } },
].filter(state => !ONLY || ONLY.includes(state.name));

// Runs in the page: walks what is visible and returns problems.
function audit() {
  const parse = value => {
    const m = String(value).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r, g, b, a };
  };
  const hsl = ({ r, g, b }) => {
    const max = Math.max(r, g, b) / 255; const min = Math.min(r, g, b) / 255; const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min; const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r / 255) h = ((g - b) / 255 / d) % 6; else if (max === g / 255) h = (b - r) / 255 / d + 2; else h = (r - g) / 255 / d + 4;
    return { h: (h * 60 + 360) % 360, s, l };
  };
  const greenish = c => { if (!c || c.a < 0.15) return false; const { h, s, l } = hsl(c); return h >= 75 && h <= 190 && s >= 0.12 && l > 0.04 && l < 0.97; };
  const lum = ({ r, g, b }) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const blend = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const backdrop = el => {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const c = parse(getComputedStyle(node).backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 0.99) break; }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    const rootBg = parse(getComputedStyle(document.body).backgroundColor);
    if (rootBg && rootBg.a > 0.99) base = rootBg;
    return layers.reverse().reduce((acc, layer) => blend(layer, acc), base);
  };
  const name = el => {
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(c => `.${c}`).join('') : '';
    const parent = el.parentElement && el.parentElement !== document.body ? (el.parentElement.id ? `#${el.parentElement.id} > ` : '') : '';
    return `${parent}${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const visible = el => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 && !el.closest('[hidden], .splash');
  };
  const skip = el => el.closest('svg, img, canvas, video, iframe, .provider-badge, .prov-ic, .provider-logo, [class*="brand"], [class*="logo"], .orb-canvas, .split-switch, .term-state, .run-state, [data-state], [data-tone], .agent-card-status, .run-stat, .feedback-recent-status, .account-dot, .pc-status, .dot, .chip.online, .usage-bar, .usage-limit-bar, .usage-meter, .diff-add, .diff-del, .ins, .del, .hljs, code, pre, mark');
  const problems = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || skip(el)) continue;
    const s = getComputedStyle(el);
    const bg = parse(s.backgroundColor);
    if (greenish(bg)) problems.push({ kind: 'tint', at: name(el), detail: `background ${s.backgroundColor}` });
    if (s.backgroundImage && /gradient/.test(s.backgroundImage) && /rgb/.test(s.backgroundImage)) {
      const stops = s.backgroundImage.match(/rgba?\([^)]+\)/g) || [];
      if (stops.some(stop => greenish(parse(stop)))) problems.push({ kind: 'tint', at: name(el), detail: 'green gradient' });
    }
    const ownText = [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim());
    if (ownText) {
      const color = parse(s.color);
      if (greenish(color)) problems.push({ kind: 'tint', at: name(el), detail: `text ${s.color}` });
      if (color && !el.closest('[disabled], [aria-disabled="true"], .is-disabled') && !/placeholder/.test(el.className)) {
        const back = backdrop(el);
        const fore = color.a < 1 ? blend(color, back) : color;
        const [a, b] = [lum(fore), lum(back)].sort((x, y) => y - x);
        const ratio = (a + 0.05) / (b + 0.05);
        if (ratio < 3) problems.push({ kind: 'contrast', at: name(el), detail: `${ratio.toFixed(2)}:1 "${el.textContent.trim().slice(0, 30)}"` });
      }
    }
    const isControl = el.matches('input[type="checkbox"], input[type="radio"], [role="switch"], [class*="switch"], [class*="toggle"], [class*="spin"], hr.keep');
    if (!isControl) {
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        const width = parseFloat(s[`border${side}Width`]);
        const color = parse(s[`border${side}Color`]);
        if (width >= 1 && s[`border${side}Style`] !== 'none' && color && color.a > 0.08) {
          problems.push({ kind: 'line', at: name(el), detail: `border-${side.toLowerCase()} ${width}px ${s[`border${side}Color`]}` });
          break;
        }
      }
      if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) {
        const color = parse(s.outlineColor);
        if (color && color.a > 0.08) problems.push({ kind: 'line', at: name(el), detail: `outline ${s.outlineWidth} ${s.outlineColor}` });
      }
    }
    // bleed: a text field with its own fill sitting inside a filled box
    // (search wrapper, composer, card) that is barely bigger than it.
    if (el.matches('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea') && bg && bg.a > 0.02) {
      let host = el.parentElement;
      while (host && !(parse(getComputedStyle(host).backgroundColor)?.a > 0.02)) host = host.parentElement;
      if (host && host !== document.body) {
        const own = blend(bg, backdrop(host));
        const around = backdrop(host);
        const delta = Math.abs(own.r - around.r) + Math.abs(own.g - around.g) + Math.abs(own.b - around.b);
        const hr = host.getBoundingClientRect(); const er = el.getBoundingClientRect();
        if (delta > 6 && hr.height < er.height * 3 + 40) problems.push({ kind: 'bleed', at: name(el), detail: `fill ${s.backgroundColor} inside ${name(host)}` });
      }
    }
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 1 && r.width < innerWidth * 2) {
      let clipped = false;
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        const ps = getComputedStyle(node);
        if (/(auto|scroll|hidden|clip)/.test(ps.overflowX) && node.getBoundingClientRect().right <= innerWidth + 1) { clipped = true; break; }
      }
      if (!clipped && s.position !== 'fixed') problems.push({ kind: 'overflow', at: name(el), detail: `right edge ${Math.round(r.right)} > ${innerWidth}` });
    }
  }
  // wide: open menus much wider than their longest row needs.
  for (const menu of document.querySelectorAll('.cselect-menu:not([hidden]), [popover]:popover-open, .target-popout:not([hidden]), .popmenu:not([hidden])')) {
    if (!visible(menu) || menu.matches('.toasts, #toasts')) continue;
    const width = menu.getBoundingClientRect().width;
    let need = 0;
    const walker = document.createTreeWalker(menu, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode; const host = node.parentElement;
      if (!node.textContent.trim() || !visible(host)) continue;
      const range = document.createRange(); range.selectNodeContents(node);
      const natural = Math.max(range.getBoundingClientRect().width, host.scrollWidth > host.clientWidth ? host.scrollWidth : 0);
      const row = host.closest('button, [role="option"], [role="menuitem"], li, label') || host;
      const pad = row.getBoundingClientRect().width - host.getBoundingClientRect().width;
      need = Math.max(need, natural + Math.max(0, pad));
    }
    if (need && width > need + 96) problems.push({ kind: 'wide', at: name(menu), detail: `${Math.round(width)}px wide, rows need ~${Math.round(need)}px` });
  }
  return problems;
}

const browser = await chromium.launch({ headless: true, ...launch });
let total = 0;
for (const width of WIDTHS) for (const theme of THEMES) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const tag = width === 1440 ? theme : `${theme}@${width}`;
  await context.addInitScript(value => { localStorage.setItem('il-theme', value); localStorage.removeItem('il-pane-layout'); }, theme);
  const page = await context.newPage();
  await page.goto(new URL('#home', BASE).href);
  await page.waitForFunction(() => /online/i.test(document.querySelector('#tb-status')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
  for (const state of states) {
    await page.keyboard.press('Escape').catch(() => {});
    await page.evaluate(hash => { location.hash = hash; }, state.hash);
    await page.waitForTimeout(900);
    if (state.open) { try { await state.open(page); } catch (error) { console.log(`  ${tag} ${state.name}: could not open (${error.message.split('\n')[0]})`); } await page.waitForTimeout(600); }
    const problems = await page.evaluate(audit);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${tag}-${state.name}.png` });
    const seen = new Set();
    const unique = problems.filter(p => { const key = `${p.kind}|${p.at}|${p.detail.replace(/".*"/, '')}`; if (seen.has(key)) return false; seen.add(key); return true; });
    total += unique.length;
    console.log(`${tag} ${state.name}: ${unique.length ? unique.length + ' problem(s)' : 'clean'}`);
    for (const p of unique.slice(0, 25)) console.log(`  ${p.kind.padEnd(8)} ${p.at}  ${p.detail}`);
    if (unique.length > 25) console.log(`  … ${unique.length - 25} more`);
    if (state.open) await page.keyboard.press('Escape').catch(() => {});
    if (state.name === 'browser') await page.click('#tb-browser-btn').catch(() => {});
  }
  await context.close();
}
await browser.close();
console.log(total ? `v2 audit: ${total} problem(s)` : 'v2 audit: clean');
process.exitCode = total ? 1 : 0;
