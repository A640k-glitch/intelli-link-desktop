// In-page UI defect audit. Inject into the running app (preview or desktop
// devtools) and call window.uiAudit(root?) for one view, or
// await window.uiSweep() to open every view in every pane layout, with and
// without the browser, in both densities, and audit each. It reports:
//  - icon-off-centre: an icon-only button whose icon is >1.5px off centre;
//  - row-height / row-misaligned: controls sharing a row differ in height or
//    vertical centre by more than 2px;
//  - row-wrapped: a toolbar row (pane head, composer, browser bar) whose
//    controls fall onto a second line;
//  - overflow: a control that sticks out of its pane, sheet or menu;
//  - text-spill: text wider than its own box that is neither clipped with an
//    ellipsis nor scrolled (labels running into their neighbours);
//  - overlap: two controls in the same row drawn over each other;
//  - squashed: an ellipsised label left with under three characters of room;
//  - wrapped-label: a short label (24 characters or fewer) broken onto two lines;
//  - h-scroll: a pane or page that scrolls sideways;
//  - menu-touch: neighbouring menu rows with no space between them.
(function () {
  const visible = el => {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.05) return false;
    }
    return true;
  };
  const name = el => {
    const id = el.id ? `#${el.id}` : '';
    const cls = !id && el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : '';
    const label = (el.getAttribute('aria-label') || el.title || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 28);
    return `${el.tagName.toLowerCase()}${id}${cls}${label ? ` "${label}"` : ''}`;
  };
  const sheetOf = el => el.closest('.popmenu, .cselect-menu, [popover], dialog[open], .dock-pane, #browser-sidebar, .view-stack') || document.body;
  const ownText = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
  // Line boxes the element's own text actually occupies.
  const textLines = el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = [];
    for (const r of range.getClientRects()) if (r.width > 1 && !tops.some(t => Math.abs(t - r.top) < r.height / 2)) tops.push(r.top);
    return tops.length;
  };
  const ROWS = '.dock-pane-head, .browser-toolbar, .run-header-actions, .head-actions, .voice-head-actions';

  window.uiAudit = function uiAudit(root = document) {
    const issues = [];
    const push = issue => { if (!issues.some(i => i.type === issue.type && i.el === issue.el)) issues.push(issue); };
    const controls = [...root.querySelectorAll('button, .seg, input:not([type=hidden]), select, textarea, a.btn, .cselect-btn')].filter(visible);
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (el.tagName === 'BUTTON') {
        const icon = el.querySelector(':scope > svg, :scope > .ic, :scope > span > svg');
        const hasText = ownText(el) && parseFloat(getComputedStyle(el).fontSize) > 0;
        const labelSpan = [...el.querySelectorAll(':scope > span, :scope > strong')].some(s => visible(s) && s.textContent.trim() && parseFloat(getComputedStyle(s).fontSize) > 0);
        if (icon && visible(icon) && !hasText && !labelSpan) {
          const i = icon.getBoundingClientRect();
          const dx = Math.abs((i.left + i.right) / 2 - (r.left + r.right) / 2);
          const dy = Math.abs((i.top + i.bottom) / 2 - (r.top + r.bottom) / 2);
          if (dx > 1.5 || dy > 1.5) push({ type: 'icon-off-centre', el: name(el), dx: +dx.toFixed(1), dy: +dy.toFixed(1) });
        }
      }
      const sheet = sheetOf(el).getBoundingClientRect();
      const by = Math.max(r.right - sheet.right, sheet.left - r.left);
      if (by > 1) push({ type: 'overflow', el: name(el), by: Math.round(by) });
    }

    // Text that runs out of its own box without an ellipsis or a scroller.
    const texts = [...root.querySelectorAll('button, label, .seg-btn, strong, b, span, small, p, h1, h2, h3, h4, dt, dd, .badge, .pill, .chip, a')].filter(el => ownText(el) && visible(el));
    for (const el of texts) {
      const s = getComputedStyle(el);
      if (s.display === 'inline' || parseFloat(s.fontSize) === 0) continue;
      const clipped = s.textOverflow === 'ellipsis' && s.overflowX !== 'visible';
      if (el.scrollWidth > el.clientWidth + 1 && s.overflowX === 'visible' && !clipped) push({ type: 'text-spill', el: name(el), by: el.scrollWidth - el.clientWidth });
      if (clipped && el.scrollWidth > el.clientWidth + 1 && el.clientWidth < parseFloat(s.fontSize) * 2.6) push({ type: 'squashed', el: name(el), w: el.clientWidth });
      const text = el.textContent.trim();
      if (text.length <= 24 && !el.children.length && !el.closest('.chat-messages, .dock-chat-messages') && textLines(el) > 1) push({ type: 'wrapped-label', el: name(el), lines: textLines(el) });
    }

    // Controls drawn over each other inside one parent.
    const groups = new Map();
    for (const el of controls) {
      if (!groups.has(el.parentElement)) groups.set(el.parentElement, []);
      groups.get(el.parentElement).push(el);
    }
    for (const seg of root.querySelectorAll('.seg')) if (visible(seg)) groups.set(seg, [...seg.querySelectorAll('.seg-btn')].filter(visible));
    for (const els of groups.values()) {
      for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
        const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2) push({ type: 'overlap', el: `${name(els[i])} × ${name(els[j])}`, w: Math.round(w) });
      }
    }

    // Rows: equal heights, shared centre line, and never a second line.
    const rows = new Map();
    for (const el of controls.filter(c => c.matches('.btn, .icon-btn, .seg, .composer-icon, .home-chip, .home-model, .cselect-btn, [data-dock-close], .browser-url-form input'))) {
      const row = el.closest(ROWS) || el.parentElement;
      if (!rows.has(row)) rows.set(row, []);
      rows.get(row).push(el);
    }
    for (const [row, els] of rows) {
      if (els.length < 2) continue;
      const lines = [];
      for (const el of els) {
        const r = el.getBoundingClientRect();
        let line = lines.find(l => r.top < l.bottom - 2 && r.bottom > l.top + 2);
        if (!line) lines.push(line = { top: r.top, bottom: r.bottom, els: [] });
        line.els.push({ el, h: r.height, c: (r.top + r.bottom) / 2 });
      }
      if (lines.length > 1 && row.matches(ROWS)) push({ type: 'row-wrapped', el: name(row).slice(0, 40), lines: lines.length });
      for (const line of lines) {
        if (line.els.length < 2) continue;
        // The send button is the one control drawn larger on purpose.
        const hs = line.els.filter(x => !x.el.matches('.compose-foot .btn.primary, .quick-foot .btn.primary')).map(x => x.h), cs = line.els.map(x => x.c);
        if (hs.length > 1 && Math.max(...hs) - Math.min(...hs) > 2) push({ type: 'row-height', el: name(row).slice(0, 40), heights: line.els.map(x => `${name(x.el).slice(0, 24)}=${Math.round(x.h)}`) });
        if (Math.max(...cs) - Math.min(...cs) > 2) push({ type: 'row-misaligned', el: name(row).slice(0, 40), centres: cs.map(c => Math.round(c)) });
      }
    }

    // Sideways scrolling in a pane, page or sheet.
    for (const el of root.querySelectorAll('.dock-pane-body, .view, .page, .settings-body, #browser-sidebar')) {
      if (!visible(el)) continue;
      const s = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 1 && s.overflowX !== 'hidden' && s.overflowX !== 'clip') push({ type: 'h-scroll', el: name(el).slice(0, 40), by: el.scrollWidth - el.clientWidth });
    }

    // Menus: neighbouring rows keep a little space between them.
    for (const menu of root.querySelectorAll('.popmenu, .cselect-menu, .chat-slash-menu, .compose-plus-menu')) {
      if (!visible(menu)) continue;
      const items = [...menu.querySelectorAll('.popmenu-item, .cselect-opt, .chat-slash-item, .compose-plus-item')].filter(visible);
      for (let i = 1; i < items.length; i++) {
        const a = items[i - 1].getBoundingClientRect(), b = items[i].getBoundingClientRect();
        if (Math.abs(a.left - b.left) < 2 && b.top - a.bottom < 1.5 && b.top >= a.top) push({ type: 'menu-touch', el: `${name(menu).slice(0, 24)} ${name(items[i]).slice(0, 24)}`, gap: +(b.top - a.bottom).toFixed(1) });
      }
    }
    return issues;
  };

  // ---- Sweep: every view in every layout ----
  // Timers only: a preview that is not on screen paints no frames, so
  // requestAnimationFrame never fires there. The sweep stands in for it.
  const settle = (ms = 60) => new Promise(r => setTimeout(r, ms));
  const splitMenu = () => document.getElementById('split-menu');
  async function closeMenu() {
    const menu = splitMenu();
    if (visible(menu)) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await settle(); }
    if (visible(menu)) { document.body.click(); await settle(); }
  }
  async function withSplitMenu(fn) {
    const menu = splitMenu();
    if (!visible(menu)) { document.getElementById('tb-split-btn').click(); await settle(); }
    return fn(menu);
  }
  const rowTitle = b => (b.querySelector('strong')?.textContent || b.textContent).trim();
  async function splitClick(title) {
    return withSplitMenu(async menu => {
      // '@chat' docks the most recent chat beside the main view.
      const b = title === '@chat' ? menu.querySelector('.split-chat-item') : [...menu.querySelectorAll('.popmenu-item')].find(x => rowTitle(x).startsWith(title));
      if (b) { b.click(); await settle(); }
      return Boolean(b);
    });
  }
  async function closeSplit() {
    await withSplitMenu(async menu => {
      for (const t of menu.querySelectorAll('.split-toggle[aria-checked="true"]')) { t.click(); await settle(); }
      const all = menu.querySelector('.split-close-all');
      if (all && all.getAttribute('aria-disabled') !== 'true') { all.click(); await settle(); }
    });
    await closeMenu();
    for (const close of document.querySelectorAll('.dock-pane [data-dock-close]')) { close.click(); await settle(); }
  }
  async function setDensity(mode) {
    const b = document.querySelector(`[data-density-val="${mode}"]`);
    if (b) b.click(); else if (mode === 'compact') document.documentElement.setAttribute('data-density', 'compact'); else document.documentElement.removeAttribute('data-density');
    await settle();
  }
  async function setView(view) {
    const nav = document.querySelector(`#sidebar [data-view="${view}"]`);
    if (nav) nav.click();
    await settle();
  }
  async function auditAll(tag) {
    await closeMenu();
    window.dispatchEvent(new Event('resize'));
    await settle(200);
    const out = [];
    const where = [...document.querySelectorAll('.dock-pane')].filter(visible).map(p => [`pane:${(p.querySelector('.dock-pane-title')?.textContent || '?').trim().split(/\s{2,}|C:\\/)[0].slice(0, 18)}@${Math.round(p.getBoundingClientRect().width)}`, p]);
    const main = document.querySelector('.main-split > .view-stack');
    if (main && visible(main)) where.push([`main@${Math.round(main.getBoundingClientRect().width)}`, main]);
    const browser = document.getElementById('browser-sidebar');
    if (browser && visible(browser)) where.push([`browser@${Math.round(browser.getBoundingClientRect().width)}`, browser]);
    for (const [label, el] of where) for (const issue of uiAudit(el)) out.push({ at: `${tag} ${label}`, ...issue });
    return out;
  }
  const PAGES = ['Home', 'Sessions', 'Agent connections', 'Tools & Skills', 'Voice', 'Feedback', 'Guide'];
  const TOGGLES = ['Agent runs', 'Terminal', '@chat'];
  window.uiSweep = async function uiSweep({ densities = ['comfortable', 'compact'], orientations = ['Side by side', 'Stacked'], browser = [false, true], mainViews = ['home', 'chat', 'runs', 'sessions', 'agents', 'tools', 'voice', 'feedback', 'guide'], panesets, onProgress } = {}) {
    const results = window.__uiSweepResults = [];
    const realFrame = window.requestAnimationFrame;
    window.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 16);
    try {
    panesets ||= [...[...PAGES, ...TOGGLES].map(p => [p]), ...PAGES.map(p => [p, 'Agent runs', 'Terminal']), ['Agent runs', 'Terminal', 'Home'], ['@chat', 'Agent runs', 'Terminal']];
    for (const density of densities) {
      await setDensity(density);
      // Each page as the main view, alone and next to the browser.
      for (const view of mainViews) for (const b of browser) {
        await closeSplit();
        await setView(view);
        if (b) await splitClick('Browser');
        results.push(...await auditAll(`${density} main=${view}${b ? ' +browser' : ''}`));
        onProgress?.(results.length);
      }
      // Each pane alone and in the narrowest company, side by side and stacked.
      await setView('chat');
      for (const orientation of orientations) for (const b of browser) for (const set of panesets) {
        await closeSplit();
        await splitClick(orientation);
        for (const p of set) await splitClick(p);
        if (b) await splitClick('Browser');
        results.push(...await auditAll(`${density} ${orientation === 'Stacked' ? 'stacked' : 'side'}${b ? ' +browser' : ''} [${set.join(', ')}]`));
        onProgress?.(results.length);
      }
      await closeSplit();
    }
    } finally { window.requestAnimationFrame = realFrame; }
    return results;
  };
  window.uiSummary = results => {
    const by = {};
    for (const r of results) { const k = `${r.type} | ${r.el}`; (by[k] ||= []).push(r.at.replace(/^(comfortable|compact) /, '$1:')); }
    return Object.entries(by).map(([k, at]) => `${k}  ×${at.length}  e.g. ${at[0]}`);
  };
})();
