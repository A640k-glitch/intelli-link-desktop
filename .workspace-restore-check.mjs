// Temporary live probe: cold boot with a remembered Workspace target/mode/file.
import { chromium } from 'playwright';

const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899';
const cwd = process.env.INTELLI_LINK_CWD || process.cwd();
const token = process.env.INTELLI_LINK_TOKEN || '';
const browser = await chromium.launch({ channel: 'msedge' });
const context = await browser.newContext({ viewport: { width: 1440, height: 880 } });
try {
  await context.addInitScript(({ cwd, token }) => {
    if (token) sessionStorage.setItem('factory-token', token);
    localStorage.setItem('il-onboarded', '1');
    localStorage.setItem('il-pane-layout', JSON.stringify({ panes: [{ kind: 'changes', width: 582 }], focused: 'changes' }));
    localStorage.setItem('il-pane-widths', JSON.stringify({ changes: 582 }));
    localStorage.setItem(
      'il-workspace-open-v1',
      JSON.stringify({ cwd, title: 'intelli-link-desktop', state: 'working' }),
    );
    localStorage.setItem(
      'il-workspace-last-v1',
      JSON.stringify({
        [cwd]: {
          mode: 'changes',
          files: { changes: { path: '.chat-assets/asset-1.png', source: false, change: 'untracked' } },
        },
      }),
    );
    window.__marks = [];
    window.__fetchLog = [];
    const originalFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      const record = { url, t: Math.round(performance.now()), end: null, status: null };
      if (url.includes('/workspace/')) window.__fetchLog.push(record);
      return originalFetch(input, init).then((response) => {
        record.end = Math.round(performance.now());
        record.status = response.status;
        return response;
      });
    };
    window.__blobLog = [];
    const originalCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      window.__blobLog.push({ t: Math.round(performance.now()), size: blob.size });
      return originalCreate(blob);
    };
    const at = (name) => window.__marks.push({ name, t: Math.round(performance.now()) });
    document.addEventListener('DOMContentLoaded', () => at('dom'));
    window.addEventListener('load', () => at('load'));
    new MutationObserver(() => {
      if (!window.__paneMark && document.querySelector('.workspace-pane')) {
        window.__paneMark = true;
        at('pane');
      }
      if (!window.__imageMark && document.querySelector('.workspace-image')) {
        window.__imageMark = true;
        at('image');
      }
    }).observe(document, { childList: true, subtree: true });
  }, { cwd, token });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  const requests = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (response.url().includes('/workspace/preview') || response.url().includes('/workspace/changes')) {
      requests.push({ url: new URL(response.url()).pathname, status: response.status() });
    }
  });
  const started = Date.now();
  await page.goto(`${base}/#chat`, { waitUntil: 'load' });
  await page.waitForSelector('.workspace-image');
  await page.waitForFunction(() => document.querySelectorAll('.workspace-row').length > 0);
  const imageMs = Date.now() - started;
  await page.waitForFunction(() => {
    const image = document.querySelector('.workspace-image');
    return image && image.complete && image.naturalWidth > 0;
  });
  const state = await page.evaluate(() => {
    const pane = document.querySelector('.workspace-pane');
    const image = pane.querySelector('.workspace-image');
    const side = document.getElementById('sidebar');
    return {
      marks: window.__marks,
      fetchLog: window.__fetchLog,
      blobLog: window.__blobLog,
      paneW: Math.round(pane.getBoundingClientRect().width),
      paneFont: getComputedStyle(pane).fontSize,
      bodyFont: getComputedStyle(document.body).fontSize,
      sideW: side ? Math.round(side.getBoundingClientRect().width) : null,
      fileTitle: pane.querySelector('.workspace-file-title')?.textContent,
      fileState: pane.querySelector('.workspace-file-state')?.textContent,
      mode: [...pane.querySelectorAll('[data-mode]')].map((b) => `${b.dataset.mode}:${b.getAttribute('aria-pressed')}`),
      target: pane.querySelector('.workspace-target')?.textContent,
      image: [image.naturalWidth, image.naturalHeight],
      rows: [...pane.querySelectorAll('.workspace-row')].slice(0, 4).map((row) => ({
        path: row.dataset.path,
        height: Math.round(row.getBoundingClientRect().height * 10) / 10,
      })),
    };
  });
  console.log(JSON.stringify({ imageMs, requests, ...state, pageErrors: errors }, null, 2));
} finally {
  await browser.close();
}
