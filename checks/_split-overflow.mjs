import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const pages = ['home', 'chat', 'runs', 'sessions', 'agents', 'tools', 'voice', 'feedback', 'guide', 'profile', 'settings'];
for (const orientation of ['side', 'stacked']) {
  const context = await browser.newContext({ viewport: { width: 620, height: 580 } });
  await context.addInitScript(mode => {
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-theme', 'glass');
    localStorage.setItem('il-pane-layout', JSON.stringify({ orientation: mode, panes: [{ kind: 'terminal', width: 400 }, { kind: 'runs', width: 400 }], focused: 'runs' }));
  }, orientation);
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:8899/#profile');
  await page.locator('#splash').waitFor({ state: 'detached', timeout: 30000 });
  for (const name of pages.filter(name => name !== 'runs')) {
    await page.evaluate(name => { location.hash = `#${name}`; }, name);
    await page.locator(`#view-${name}`).waitFor({ state: 'visible' });
    const clipped = await page.evaluate(name => {
      const view = document.querySelector(`#view-${name}`);
      const bounds = view.getBoundingClientRect();
      const hits = [];
      for (const el of view.querySelectorAll('button, input, select, textarea, a, .agent-card, .agent-card-rows, .card, .group, .sessions-toolbar, .sess-row, .session-focus, .run-row, .feedback-field, .feedback-diag, .feedback-actions, .profile-grid, .settings-layout')) {
        const css = getComputedStyle(el);
        if (css.display === 'none' || css.visibility === 'hidden' || el.getClientRects().length === 0) continue;
        const box = el.getBoundingClientRect();
        if (box.width < 1 || box.height < 1 || box.top >= bounds.bottom || box.bottom <= bounds.top) continue;
        if (box.right <= bounds.right + 3 && box.left >= bounds.left - 3) continue;
        let scrollable = false;
        for (let parent = el.parentElement; parent && parent !== view; parent = parent.parentElement) {
          const overflow = getComputedStyle(parent).overflowX;
          if (/auto|scroll/.test(overflow) && parent.scrollWidth > parent.clientWidth + 3) { scrollable = true; break; }
        }
        if (!scrollable) hits.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''} ${Math.round(box.left)}..${Math.round(box.right)} view ${Math.round(bounds.left)}..${Math.round(bounds.right)}`);
      }
      return hits.slice(0, 12);
    }, name);
    if (clipped.length) console.log(`${orientation}/${name}:\n  ${clipped.join('\n  ')}`);
  }
  await context.close();
}
await browser.close();
