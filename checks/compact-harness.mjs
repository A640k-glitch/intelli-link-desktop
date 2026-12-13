import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = new URL(process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8900/');
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  p.setDefaultTimeout(9000);

  const states = ['working', 'waiting', 'completed', 'interrupted', 'cancelled', 'completed', 'completed', 'failed'];
  const runs = states.map((state, i) => ({
    id: 'fixture-' + i,
    provider: ['codex', 'claude', 'opencode'][i % 3],
    commands: [],
    createdAt: new Date().toISOString(),
    prompt: 'Review code',
    title: 'Investigate UI layout and verify multi-provider routing ' + i,
    model: 'fixture',
    state,
    startedAt: new Date(Date.now() - i * 15000).toISOString(),
    cwd: 'C:/projects/repo',
    events: [],
  }));
  await p.addInitScript(() => {
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-last-page', 'chat');
    localStorage.setItem('il-pane-layout', JSON.stringify({ panes: [{ kind: 'runs', width: 370 }], focused: 'runs' }));
  });
  await p.addInitScript(() => localStorage.setItem('il-session', '11111111-1111-4111-8111-111111111111'));
  await p.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === base.origin) return route.continue();
    let json = {};
    const t = {
      threadId: '11111111-1111-4111-8111-111111111111',
      provider: 'codex',
      title: 'Audit app and plan improvements',
      state: 'working',
      model: 'gpt-fixture',
      cwd: 'C:/projects/intelli-link-desktop',
      messages: [
        { role: 'user', text: 'Audit app and plan improvements' },
        { role: 'compaction', id: 'first', text: 'Context compacted', time: '2026-12-12T09:31:00Z' },
        { role: 'compaction', id: 'second', text: 'Context compacted', time: 'broken' },
      ],
      usage: {
        last_token_usage: { input_tokens: 85000, total_tokens: 85000 },
        total_token_usage: { input_tokens: 87000 },
        model_context_window: 100000,
      },
    };
    if (url.pathname.startsWith('/chat')) json = t;
    if (url.pathname === '/threads') json = { data: [{ ...t, id: t.threadId }] };
    if (['/pair-token', '/health'].includes(url.pathname))
      json = { token: 'test', ok: true, service: 'intelli-link-companion' };
    if (url.pathname === '/workspace/changes') json = { files: Array(69).fill({}) };
    return route.fulfill({ json });
  });
  await p.route('**/runs', (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
      json: { runs },
    }),
  );
  await p.goto(new URL('#chat', base).href);
  await p.locator('#splash').waitFor({ state: 'detached', timeout: 18000 });
  await p
    .locator('.run-row')
    .first()
    .waitFor()
    .catch(async () => console.log((await p.locator('#view-runs').innerText()).slice(0, 220)));
  const markers = p.locator('.chat-compact-marker');
  await markers.first().waitFor();
  assert.match(await markers.first().innerText(), /\d+:\d+/);
  assert.equal(await markers.last().innerText(), 'Context compacted');
  assert.equal(await p.locator('#runs-new').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  for (const width of [1280, 1000]) {
    await p.setViewportSize({ width, height: 810 });
    await p.locator('#runs-filter').waitFor();
    assert.ok(await p.locator('#runs-filter').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    const positions = [];
    for (const count of ['', '9', '10', '99', '100', '999+']) {
      positions.push(
        await p.evaluate((value) => {
          document.querySelector('#chat-changes b').textContent = value;
          return ['#usage-btn', '#chat-changes', '#chat-new-btn', '#chat-more-btn'].map((id) => {
            const r = document.querySelector(id).getBoundingClientRect();
            return [r.left, r.width, r.top + r.height / 2];
          });
        }, count),
      );
    }
    for (const sample of positions) assert.deepEqual(sample, positions[0]);
  }
  assert.equal(await p.locator('#usage-meter-fill').getAttribute('data-tone'), 'danger');
  for (const button of await p.locator('#runs-filter button,#runs-new,.dock-pane-head [data-dock-close]').all()) {
    await button.hover();
    await p.waitForTimeout(100);
    const label = await button.getAttribute('aria-label');
    assert.equal(label, await p.locator('#app-tooltip.visible').innerText({ timeout: 1300 }));
  }
  await p.mouse.move(5, 5);
  await p.locator('[data-runs-filter=running]').focus();
  await p.keyboard.press('Tab');
  assert.equal('Needs input', await p.locator('#app-tooltip.visible').innerText({ timeout: 1300 }));
  await p.keyboard.press('Escape');
  for (const filter of ['running', 'attention', 'stopped', 'done', 'failed', 'all']) {
    await p.locator('[data-runs-filter=' + filter + ']').click();
    assert.equal(
      await p.locator('.run-row:visible').count(),
      { running: 1, attention: 1, stopped: 2, done: 3, failed: 1, all: 7 }[filter],
      filter,
    );
  }
  console.log('ok - docked filters, keyboard and mouse tooltips, context warning and stable counts');
} finally {
  await browser.close();
}
