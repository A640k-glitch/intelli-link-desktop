import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 8897;
const srv = spawn('node', ['tools/serve.mjs'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore',
});

await new Promise(r => setTimeout(r, 1200));

const browser = await chromium.launch({ headless: true, channel: 'msedge' });

async function openApp(opts = {}) {
  const { width = 1440, height = 900, zoom = '110', browserOpen = 'true', fontScale = '100' } = opts;
  const page = await browser.newPage({ viewport: { width, height } });
  await page.addInitScript(([z, bo, fs]) => {
    localStorage.setItem('il-zoom', z);
    localStorage.setItem('il-theme', 'pitch-black');
    localStorage.setItem('il-permissions-seen', '1');
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-browser-open', bo);
    localStorage.setItem('il-font-scale', fs);
  }, [zoom, browserOpen, fontScale]);
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  return page;
}

try {
  // Slice 1: Browser full-view fits inside viewport at 110% zoom & resize handle tracks cursor without drift
  {
    const page = await openApp({ width: 1440, height: 900, zoom: '110', browserOpen: 'true' });
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(300);

    // 1a. Browser zoomed (full view) must not overflow right edge
    await page.click('#browser-zoom-btn');
    await page.waitForTimeout(200);
    const zoomed = await page.evaluate(() => {
      const r = document.querySelector('#browser-sidebar').getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width, innerWidth: window.innerWidth };
    });
    assert.ok(zoomed.right <= zoomed.innerWidth - 4, `Expected zoomed browser right (${zoomed.right}) <= innerWidth (${zoomed.innerWidth - 4})`);
    assert.ok(zoomed.left <= 16, `Expected full-screen browser left (${zoomed.left}) <= 16`);
    assert.ok(zoomed.width >= zoomed.innerWidth - 24, `Expected full-screen browser to fill app width, got ${zoomed.width} of ${zoomed.innerWidth}`);

    // Unzoom for resize test
    await page.click('#browser-zoom-btn');
    await page.waitForTimeout(200);

    // 1b. Dragging resize handle 120px left must move the browser left edge ~120px left (no zoom drift)
    const before = await page.evaluate(() => document.querySelector('#browser-sidebar').getBoundingClientRect());
    const handle = await page.evaluate(() => {
      const r = document.querySelector('#browser-resize-handle').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x - 120, handle.y, { steps: 6 });
    await page.waitForTimeout(100);
    const during = await page.evaluate(() => document.querySelector('#browser-sidebar').getBoundingClientRect());
    await page.mouse.up();

    const actualDelta = before.left - during.left;
    console.log('Slice 1 resize delta:', actualDelta, 'before.left:', before.left, 'during.left:', during.left);
    assert.ok(
      Math.abs(actualDelta - 120) <= 10,
      `Expected browser left edge to move ~120px with cursor, but moved ${actualDelta}px (drift: ${actualDelta - 120}px)`
    );
    await page.close();
    console.log('PASS: Slice 1 (browser full-view & resize drift)');
  }

  // Slice 2: Text size 75% and 80% options exist, apply data-font-scale, and scale typography
  {
    const page = await openApp({ width: 1280, height: 800, zoom: '100', browserOpen: 'false' });
    await page.click('.nav-item[data-view="settings"]');
    await page.waitForTimeout(250);

    for (const scale of ['75', '80']) {
      const btn = page.locator(`.font-scale-group [data-font-scale="${scale}"]`);
      assert.equal(await btn.count(), 1, `Expected ${scale}% text size button to exist`);
      await btn.click();
      await page.waitForTimeout(100);
      const state = await page.evaluate(() => ({
        attr: document.documentElement.getAttribute('data-font-scale'),
        cssVar: document.documentElement.style.getPropertyValue('--font-scale'),
        bodyFontSize: parseFloat(getComputedStyle(document.body).fontSize),
      }));
      assert.equal(state.attr, scale, `Expected data-font-scale="${scale}"`);
      assert.equal(Number(state.cssVar), Number(scale) / 100, `Expected --font-scale=${Number(scale) / 100}`);
      assert.ok(state.bodyFontSize < 10.5, `Expected body font-size (${state.bodyFontSize}px) < 10.5px at ${scale}%`);
    }
    await page.close();
    console.log('PASS: Slice 2 (text size 75% and 80%)');
  }

  // Slice 3: Sidebar avatar (#side-avatar) has white text and white-tinted border (no green)
  {
    const page = await openApp({ width: 1280, height: 800, zoom: '100', browserOpen: 'false' });
    const avatarStyle = await page.evaluate(() => {
      const s = getComputedStyle(document.querySelector('#side-avatar'));
      return { color: s.color, borderColor: s.borderTopColor, bg: s.backgroundImage };
    });
    assert.equal(avatarStyle.color, 'rgb(255, 255, 255)', `Expected white avatar text, got ${avatarStyle.color}`);
    assert.ok(!avatarStyle.borderColor.includes('198, 244, 124'), `Expected non-green avatar border, got ${avatarStyle.borderColor}`);
    await page.close();
    console.log('PASS: Slice 3 (avatar white styling)');
  }

  // Slice 4: Narrow chat composer keeps toolbar on 1 row and scroll-to-bottom above input
  {
    const page = await openApp({ width: 420, height: 800, zoom: '100', browserOpen: 'false' });
    await page.click('#mobile-menu');
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(300);

    await page.evaluate(() => {
      const scrollBtn = document.querySelector('#chat-scroll-bottom');
      if (scrollBtn) scrollBtn.hidden = false;
      const rc = document.querySelector('.chat-reasoning-control');
      if (rc) rc.hidden = false;
    });
    await page.waitForTimeout(150);

    const layout = await page.evaluate(() => {
      const formW = document.querySelector('#chat-form').getBoundingClientRect().width;
      const modelRect = document.querySelector('.chat-model-control').getBoundingClientRect();
      const sendRect = document.querySelector('#chat-send').getBoundingClientRect();
      const scrollRect = document.querySelector('#chat-scroll-bottom').getBoundingClientRect();
      const cardRect = document.querySelector('#chat-form .compose-card').getBoundingClientRect();
      return { formW, modelRect, sendRect, scrollRect, cardRect };
    });
    assert.ok(layout.formW <= 420, `Expected narrow composer <= 420px, got ${layout.formW}`);
    assert.ok(
      Math.abs(layout.modelRect.top - layout.sendRect.top) <= 10,
      `Expected model control (top=${layout.modelRect.top}) and send button (top=${layout.sendRect.top}) on same single row`
    );
    assert.ok(
      layout.scrollRect.bottom <= layout.cardRect.top + 2,
      `Expected scroll-bottom button (${layout.scrollRect.bottom}) above compose-card (${layout.cardRect.top})`
    );
    await page.close();
    console.log('PASS: Slice 4 (narrow compact chat composer)');
  }

  // Slice 5: Chat history sidebar stays visible when window is wide enough (even with browser open)
  {
    const page = await openApp({ width: 1440, height: 900, zoom: '110', browserOpen: 'true' });
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(300);

    const historyInfo = await page.evaluate(() => {
      const pane = document.querySelector('.chat-history-pane');
      const split = document.querySelector('#chat-split');
      const view = document.querySelector('#view-chat');
      return {
        display: pane ? getComputedStyle(pane).display : null,
        width: pane ? pane.getBoundingClientRect().width : 0,
        splitClass: split?.className,
        viewWidth: view ? view.getBoundingClientRect().width : 0,
      };
    });
    assert.ok(historyInfo.display !== 'none' && historyInfo.width >= 150, `Expected .chat-history-pane sidebar to remain visible at 1440x900 with browser open: ${JSON.stringify(historyInfo)}`);
    await page.close();
    console.log('PASS: Slice 5 (chat history sidebar visible when wide)');
  }

  // Slice 6: Redundant chat tabs are hidden & Appearance Zoom/Text size controls are compact and consistent
  {
    const page = await openApp({ width: 1280, height: 800, zoom: '100', browserOpen: 'false' });
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(200);
    const tabsDisplay = await page.evaluate(() => {
      const tabs = document.querySelector('#chat-tabs');
      return tabs ? getComputedStyle(tabs).display : 'none';
    });
    assert.equal(tabsDisplay, 'none', `Expected redundant #chat-tabs to be hidden, got display=${tabsDisplay}`);

    await page.click('.nav-item[data-view="settings"]');
    await page.waitForTimeout(200);
    const appearance = await page.evaluate(() => {
      const chip = document.querySelector('.zoom-presets .mini-chip.active');
      const fg = document.querySelector('.font-scale-group');
      const zp = document.querySelector('.zoom-presets');
      return {
        chipBg: chip ? getComputedStyle(chip).backgroundColor : '',
        fgHeight: fg ? fg.getBoundingClientRect().height : 999,
        zpHeight: zp ? zp.getBoundingClientRect().height : 999,
      };
    });
    assert.ok(!appearance.chipBg.includes('198, 244, 124'), `Expected neutral active zoom chip, got ${appearance.chipBg}`);
    assert.ok(appearance.fgHeight <= 42, `Expected compact single-row font-scale-group (<=42px), got ${appearance.fgHeight}`);
    assert.ok(appearance.zpHeight <= 42, `Expected compact single-row zoom-presets (<=42px), got ${appearance.zpHeight}`);
    await page.close();
    console.log('PASS: Slice 6 (redundant chat tabs hidden & compact appearance controls)');
  }

  // Slice 7: Sidechat & expand button never both disappear across browser resize/toggle sequences, and active Browser button is green with black text
  {
    const page = await openApp({ width: 1180, height: 800, zoom: '100', browserOpen: 'true' });
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(250);

    // Check active browser button is green with black text/icon
    const btnStyle = await page.evaluate(() => {
      const btn = document.querySelector('#tb-browser-btn');
      const s = getComputedStyle(btn);
      return { bg: s.backgroundColor, color: s.color };
    });
    assert.equal(btnStyle.color, 'rgb(6, 43, 15)', `Expected dark text on active browser button, got ${btnStyle.color}`);
    assert.ok(!btnStyle.bg.includes('rgba(255, 255, 255'), `Expected green active browser button background, got ${btnStyle.bg}`);

    // Drag browser wide enough to enter compact chat (< 580px), open history, then drag browser back narrow
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--browser-w', '480px');
      window.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(150);
    await page.click('#chat-history-expand');
    await page.waitForTimeout(150);

    // Drag browser back narrower via resize handle
    const handle = await page.evaluate(() => {
      const r = document.querySelector('#browser-resize-handle').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x + 180, handle.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    const state = await page.evaluate(() => {
      const pane = document.querySelector('.chat-history-pane');
      const expand = document.querySelector('#chat-history-expand');
      const paneVisible = pane && getComputedStyle(pane).display !== 'none' && pane.getBoundingClientRect().width >= 150;
      const expandVisible = expand && getComputedStyle(expand).display !== 'none' && expand.getBoundingClientRect().width > 0;
      return { paneVisible, expandVisible, splitClass: document.querySelector('#chat-split')?.className };
    });
    assert.ok(state.paneVisible || state.expandVisible, `Sidechat and expand button both buried! ${JSON.stringify(state)}`);
    await page.close();
    console.log('PASS: Slice 7 (sidechat never buried & green active browser button)');
  }

  // Slice 8: Active browser button <use> icon is visible across themes & browser reload triggers frame reload
  {
    const page = await openApp({ width: 1280, height: 800, zoom: '100', browserOpen: 'true' });
    const darkUseStroke = await page.evaluate(() => {
      const u = document.querySelector('#tb-browser-btn.is-open use');
      return u ? getComputedStyle(u).stroke : '';
    });
    assert.equal(darkUseStroke, 'rgb(6, 43, 15)', `Expected dark <use> stroke on green button, got ${darkUseStroke}`);

    // Switch to white theme and verify high contrast on active browser button & zoom chip
    await page.click('#browser-close');
    await page.click('.nav-item[data-view="settings"]');
    await page.waitForTimeout(150);
    await page.click('[data-theme-val="white"]');
    await page.waitForTimeout(150);
    await page.click('#tb-browser-btn');
    await page.waitForTimeout(150);
    const whiteCheck = await page.evaluate(() => {
      const u = document.querySelector('#tb-browser-btn.is-open use');
      const chip = document.querySelector('.zoom-presets .mini-chip.active');
      return {
        useStroke: u ? getComputedStyle(u).stroke : '',
        chipBg: chip ? getComputedStyle(chip).backgroundColor : '',
        chipColor: chip ? getComputedStyle(chip).color : '',
      };
    });
    assert.equal(whiteCheck.useStroke, 'rgb(255, 255, 255)', `Expected white <use> stroke in white theme, got ${whiteCheck.useStroke}`);
    assert.equal(whiteCheck.chipBg, 'rgb(17, 19, 23)', `Expected dark active zoom chip bg in white theme, got ${whiteCheck.chipBg}`);

    // Test browser reload fires a new load event on #browser-frame
    await page.fill('#browser-url-input', `http://127.0.0.1:${PORT}/`);
    await page.press('#browser-url-input', 'Enter');
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      window.__reloadCount = 0;
      document.querySelector('#browser-frame').addEventListener('load', () => { window.__reloadCount += 1; });
    });
    await page.click('#browser-reload');
    await page.waitForTimeout(400);
    const reloads = await page.evaluate(() => window.__reloadCount);
    assert.ok(reloads >= 1, `Expected #browser-reload to trigger iframe load, got ${reloads}`);

    await page.close();
    console.log('PASS: Slice 8 (browser icon <use> contrast across themes & reload works)');
  }

  // Slice 9: Top-left #sidebar-toggle only toggles main sidebar and does not alter chat history pane
  {
    const page = await openApp({ width: 1360, height: 800, zoom: '100', browserOpen: 'true' });
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(200);
    await page.click('#chat-history-collapse');
    await page.waitForTimeout(100);
    const before = await page.evaluate(() => document.querySelector('#chat-split').className);
    await page.click('#sidebar-toggle');
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => document.querySelector('#chat-split').className);
    assert.equal(after, before, `Expected #sidebar-toggle not to alter #chat-split (${before} -> ${after})`);
    await page.close();
    console.log('PASS: Slice 9 (#sidebar-toggle does not toggle chat side list)');
  }

  // Slice 10: Resized browser width persists across close/reopen and page reload
  {
    const page = await openApp({ width: 1440, height: 900, zoom: '100', browserOpen: 'true' });
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(200);

    const handle = await page.evaluate(() => {
      const r = document.querySelector('#browser-resize-handle').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(handle.x, handle.y);
    await page.mouse.down();
    await page.mouse.move(handle.x - 160, handle.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    const resizedWidth = await page.evaluate(() => document.querySelector('#browser-sidebar').getBoundingClientRect().width);

    // Close and reopen browser
    await page.click('#browser-close');
    await page.waitForTimeout(100);
    await page.click('#tb-browser-btn');
    await page.waitForTimeout(150);
    const afterReopen = await page.evaluate(() => document.querySelector('#browser-sidebar').getBoundingClientRect().width);
    assert.ok(Math.abs(afterReopen - resizedWidth) <= 2, `Expected width (${afterReopen}) to persist after close/reopen (${resizedWidth})`);

    // Reload page and check persisted width
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1000);
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(200);
    const afterReload = await page.evaluate(() => document.querySelector('#browser-sidebar').getBoundingClientRect().width);
    assert.ok(Math.abs(afterReload - resizedWidth) <= 2, `Expected width (${afterReload}) to persist after reload (${resizedWidth})`);

    await page.close();
    console.log('PASS: Slice 10 (resized browser width persists after close & reload)');
  }

  // Slice 11: Compact toast notification & inline chat header alignment/ellipsis
  {
    const page = await openApp({ width: 1280, height: 800, zoom: '100', browserOpen: 'false' });
    await page.click('.nav-item[data-view="settings"]');
    await page.waitForTimeout(150);
    await page.click('[data-theme-val="glass"]');
    await page.waitForTimeout(150);
    const toastBox = await page.evaluate(() => {
      const t = document.querySelector('#toasts .toast');
      return t ? t.getBoundingClientRect() : null;
    });
    assert.ok(toastBox && toastBox.height <= 36, `Expected compact toast height <= 36px, got ${toastBox?.height}`);

    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(150);
    const headInfo = await page.evaluate(() => {
      const effort = document.querySelector('#chat-sub .chat-session-effort');
      const ctx = document.querySelector('#chat-context-indicator');
      const cwd = document.querySelector('#chat-cwd-badge');
      return {
        effortOverflow: effort ? getComputedStyle(effort).textOverflow : '',
        ctxMid: ctx ? ctx.getBoundingClientRect().top + ctx.getBoundingClientRect().height / 2 : 0,
        cwdMid: cwd ? cwd.getBoundingClientRect().top + cwd.getBoundingClientRect().height / 2 : 0,
      };
    });
    assert.equal(headInfo.effortOverflow, 'ellipsis', `Expected ellipsis on .chat-session-effort, got ${headInfo.effortOverflow}`);
    assert.ok(Math.abs(headInfo.ctxMid - headInfo.cwdMid) <= 2, `Expected inline vertical alignment in chat header (${headInfo.ctxMid} vs ${headInfo.cwdMid})`);
    await page.close();
    console.log('PASS: Slice 11 (compact toast & inline chat header)');
  }

  // Slice 12: Pitch Black theme has white agent command icons and white chat list titles with color-coded dates
  {
    const page = await openApp({ width: 1280, height: 800, zoom: '100', browserOpen: 'false' });
    await page.click('.nav-item[data-view="chat"]');
    await page.waitForTimeout(150);
    const colors = await page.evaluate(() => {
      const list = document.querySelector('#chat-history-list');
      const item = document.createElement('button');
      item.className = 'chat-history-item provider-codex';
      item.innerHTML = '<span class="chat-item-copy"><strong>Test chat</strong></span><time>1d</time>';
      list.appendChild(item);

      const transcript = document.querySelector('#chat-transcript');
      const tool = document.createElement('details');
      tool.className = 'chat-tool';
      tool.innerHTML = '<summary><svg class="ic"><use href="#i-terminal"></use></svg><span>cmd</span></summary>';
      transcript.appendChild(tool);

      return {
        titleColor: getComputedStyle(item.querySelector('strong')).color,
        dateColor: getComputedStyle(item.querySelector('time')).color,
        iconColor: getComputedStyle(tool.querySelector('.ic')).color,
      };
    });
    assert.equal(colors.titleColor, 'rgb(255, 255, 255)', `Expected white chat list title, got ${colors.titleColor}`);
    assert.equal(colors.dateColor, 'rgb(147, 197, 253)', `Expected color-coded codex date, got ${colors.dateColor}`);
    assert.equal(colors.iconColor, 'rgb(255, 255, 255)', `Expected white command icon, got ${colors.iconColor}`);
    await page.close();
    console.log('PASS: Slice 12 (pitch-black white command icons & white chat list with color-coded dates)');
  }
} finally {
  await browser.close();
  srv.kill();
}
