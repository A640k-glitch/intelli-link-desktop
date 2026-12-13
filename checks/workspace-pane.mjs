// Workspace pane: diff and edit flows, image/SVG/PDF previews, unsupported
// binaries, the writable lock, dirty guards and review actions, in every theme
// and density. Fixture routes keep it independent of a real companion.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const browser = await chromium.launch({ channel: 'msedge' });
const screenshots = await mkdtemp(join(tmpdir(), 'intellilink-workspace-'));
const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899';
const companion = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const project = 'C:\\test\\sample-project';
const run = {
  id: 'example-run',
  title: 'Clean up table sort',
  cwd: 'C:\\test\\sample-worktree',
  branch: 'codex/table-sort',
  baseBranch: 'main',
  state: 'completed',
  commands: [],
  createdAt: new Date().toISOString(),
  startedAt: new Date().toISOString(),
  provider: 'codex',
  prompt: 'Sort table by latest dates',
};
const cases = ['white', 'glass', 'pitch-black', 'kryptonite'].flatMap((theme) =>
  ['comfortable', 'compact'].map((density) => ({ theme, density })),
);
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
};
const files = [
  { path: 'src/sort.js', status: 'modified', added: 1, removed: 1 },
  { path: 'assets/tiles.png', status: 'modified', added: null, removed: null, binary: true },
  { path: 'fixtures/big.csv', status: 'added', added: null, removed: null },
];
const svgSource =
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="48" onload="window.untrustedSvgRan=true"><rect width="80" height="48" fill="#346ca5"/></svg>';
const pngBytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVxsAAAAASUVORK5CYII=';

// A one-page PDF with a real cross-reference table, so the vendored reader
// accepts it without repair.
function minimalPdf() {
  const stream = 'BT /F1 24 Tf 20 40 Td (Hello PDF) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const chunks = [Buffer.from('%PDF-1.4\n')];
  const offsets = [];
  let length = chunks[0].length;
  objects.forEach((body, index) => {
    offsets.push(length);
    const object = Buffer.from(`${index + 1} 0 obj\n${body}\nendobj\n`);
    chunks.push(object);
    length += object.length;
  });
  let trailer = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) trailer += `${String(offset).padStart(10, '0')} 00000 n \n`;
  trailer += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer));
  return Buffer.concat(chunks);
}

const pdfBytes = minimalPdf();
let testIndex = 0;
async function worker() {
  while (testIndex < cases.length) {
    const { theme, density } = cases[testIndex++];
    const runFunctional = theme === 'white' && density === 'comfortable';
    const context = await browser.newContext({
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 880 },
    });
    try {
      await context.addInitScript(
        ({ theme, density, project }) => {
          localStorage.setItem('il-onboarded', '1');
          localStorage.setItem('il-theme', theme);
          localStorage.setItem('il-density', density);
          localStorage.setItem('il-home-folder', project);
          localStorage.setItem('il-last-page', 'home');
          sessionStorage.setItem('factory-token', 'workspace-layout-fixture-token');
        },
        { theme, density, project },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors = [];
      let mergeAttempts = 0;
      let saved = '';
      let reviewNote = '';
      let comments = [];
      let history = [];
      let saves = 0;
      let loadedCodeMirror = false;
      let loadedPdf = false;
      let writable = true;
      let listRun = true;
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('request', (request) => {
        if (request.url().endsWith('workspace-editor.esm.js')) loadedCodeMirror = true;
      });
      page.on('request', (request) => {
        if (request.url().endsWith('/workspace-pdf.js')) loadedPdf = true;
      });
      await page.route(`${base}/preview/start`, (route) => route.fulfill({ json: { ready: true } }));
      await page.route(`${companion}/**`, async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 });
        let data = { data: [] };
        let status = 200;
        const path = url.searchParams.get('path');
        switch (url.pathname) {
          case '/health':
            data = { ok: true, service: 'intelli-link-companion' };
            break;
          case '/pair-token':
            data = { token: 'workspace-layout-fixture-token', service: 'intelli-link-companion' };
            break;
          case '/runs':
            data = { runs: listRun ? [run] : [] };
            break;
          case '/workspace/changes':
            data = {
              files: url.searchParams.has('runId') ? [...files, { path: 'src/extra.js', status: 'added' }] : files,
              commits: [
                {
                  hash: 'abc1234567890123456789012345678901234567',
                  committedAt: Date.now(),
                  shortHash: 'abc1234',
                  subject: 'Long commit subject '.repeat(16),
                  files: [],
                },
              ],
            };
            break;
          case '/workspace/diff':
            if (path.endsWith('.png') || path.endsWith('.pdf') || path.endsWith('.zip'))
              data = { path, state: 'binary' };
            else if (path.endsWith('.csv')) data = { path, state: 'too-large' };
            else
              data = {
                path,
                state: 'text',
                originalText: '// Keep the original order.\nexport const sortBy = (rows) => rows;\n',
                text: 'export const sortBy = (rows) => rows.toSorted(compareDates);\n',
              };
            break;
          case '/workspace/tree':
            data = {
              path,
              entries: path
                ? [
                    { name: 'sort.js', path: 'src/sort.js', type: 'file' },
                    { name: 'logo.svg', path: 'src/logo.svg', type: 'file' },
                    { name: 'image.png', path: 'src/image.png', type: 'file' },
                    { name: 'report.pdf', path: 'src/report.pdf', type: 'file' },
                    { name: 'archive.zip', path: 'src/archive.zip', type: 'file' },
                  ]
                : [{ name: 'src', path: 'src', type: 'directory' }],
            };
            break;
          case '/workspace/preview': {
            const mime = path.endsWith('.svg')
              ? 'image/svg+xml'
              : path.endsWith('.pdf')
                ? 'application/pdf'
                : 'image/png';
            if (url.searchParams.get('meta') === '1') data = { path, mime, revision: 'meta-1:200' };
            else
              data = {
                path,
                mime,
                data: path.endsWith('.svg')
                  ? Buffer.from(svgSource).toString('base64')
                  : path.endsWith('.pdf')
                    ? pdfBytes.toString('base64')
                    : pngBytes,
                revision: 'meta-1:200',
              };
            break;
          }
          case '/workspace/file': {
            if (req.method() === 'PUT') {
              const body = req.postDataJSON();
              saves++;
              if (saves === 1) {
                status = 409;
                data = { error: 'This file has changed on disk. Reload it before saving.', code: 'stale_file' };
              } else {
                saved = body.content;
                assert.equal(body.revision, 'reloaded-revision');
                assert.equal(body.path, 'src/sort.js');
                data = { path, content: saved, revision: 'saved-revision', writable: true };
              }
            } else if (path.endsWith('.zip')) {
              status = 415;
              data = { error: 'Only UTF-8 text files can be edited.', code: 'binary_file' };
            } else {
              const content = path.endsWith('.svg')
                ? svgSource
                : saves
                  ? 'external edit\r\nsecond line\r\n'
                  : 'first line\r\nsecond line\r\n';
              data = {
                path,
                content,
                revision: saves ? 'reloaded-revision' : 'initial-revision',
                writable,
              };
            }
            break;
          }
          case '/workspace/review': {
            const body = req.postDataJSON();
            assert.equal(body.runId, run.id);
            const reviewId = mergeAttempts ? 'updated-12345678' : 'original-12345678';
            data = { ok: true, runId: body.runId, action: body.action };
            if (body.action === 'prepare') {
              Object.assign(data, {
                reviewId,
                files: ['src/sort.js', 'src/extra.js'],
                sourceHead: '0123456789',
                targetCommit: '9876543210',
                history,
                recovery: { canRemove: false, detail: 'Commit or move local files.' },
              });
              break;
            }
            if (body.action === 'feedback') {
              reviewNote = body.message;
              comments = body.comments;
            }
            if (body.action === 'verify') {
              history = [{ action: 'verify', reviewId, at: Date.now(), check: { passed: true, detail: 'Passed' } }];
              Object.assign(data, { check: history[0].check, history });
            }
            if (body.action === 'merge') {
              assert.equal(body.reviewId, reviewId);
              assert.equal(body.includeUncommitted, undefined);
              mergeAttempts++;
              if (mergeAttempts === 1) {
                status = 409;
                data = { code: 'stale_review', error: 'Review the updated diff.', changedPaths: ['src/extra.js'] };
                break;
              }
            }
            break;
          }
        }
        return route.fulfill({ status, headers, json: data });
      });
      await page.goto(new URL('/#home', base).href, { waitUntil: 'domcontentloaded' });
      await page.locator('#splash').waitFor({ state: 'detached', timeout: 15000 });
      assert.equal(loadedCodeMirror, false, 'app boot must avoid loading CodeMirror');
      await page.locator('#tb-split-btn').click();
      await page.locator('#split-menu').getByText('Workspace', { exact: true }).click();
      await page.keyboard.press('Escape');
      const pane = page.locator('.workspace-pane');
      await pane.getByRole('button', { name: /sort.js/ }).waitFor();
      assert.equal(loadedCodeMirror, false, 'opening the pane must avoid loading CodeMirror until a file opens');
      await pane.getByRole('button', { name: /sort.js/ }).click();
      await pane.locator('.cm-deletedChunk').waitFor();
      assert.match(await pane.locator('.cm-content').textContent(), /compareDates/);
      assert.equal(await page.locator('html').getAttribute('data-theme'), theme === 'glass' ? null : theme);
      assert.equal(await page.locator('html').getAttribute('data-density'), density === 'compact' ? density : null);
      const inspect = async (size) => {
        const metrics = await pane.evaluate((el) => {
          const editor = el.querySelector('.workspace-editor');
          const list = el.querySelector('.workspace-list');
          const style = getComputedStyle(el);
          return {
            page: document.documentElement.scrollWidth,
            lateralOverflow: Math.max(list.scrollWidth - list.clientWidth, el.scrollWidth - el.clientWidth),
            viewport: innerWidth,
            pane: el.clientWidth,
            document: editor.clientWidth,
            editorHeight: editor.clientHeight,
            text: style.color,
            font: parseFloat(style.fontSize),
            baseFont: parseFloat(getComputedStyle(document.body).fontSize),
            direction: getComputedStyle(el.querySelector('.workspace-body')).flexDirection,
          };
        });
        assert.ok(metrics.page <= metrics.viewport + 4, JSON.stringify(metrics));
        assert.ok(metrics.lateralOverflow <= 1, JSON.stringify(metrics));
        assert.ok(metrics.editorHeight > 45, JSON.stringify(metrics));
        assert.equal(metrics.font, metrics.baseFont + 1, JSON.stringify(metrics));
        await pane.screenshot({
          path: join(screenshots, `${theme}-${density}-${size}.png`),
          animations: 'disabled',
        });
        console.log(theme, density, size, metrics);
      };
      await inspect('desktop');
      await page.setViewportSize({ width: 620, height: 580 });
      await page.waitForFunction(() => document.querySelector('.workspace-pane').clientWidth > 500);
      await inspect('narrow');
      if (!runFunctional) continue;
      await pane.getByRole('button', { name: /tiles.png/ }).click();
      await pane.getByRole('img', { name: 'tiles.png' }).evaluate((image) => image.decode());
      await pane.getByRole('button', { name: /big.csv/ }).click();
      await pane.getByText('Diff exceeds the size limit').waitFor();
      await pane.getByRole('button', { name: 'Project', exact: true }).click();
      await pane.getByRole('button', { name: 'src', exact: true }).click();
      await pane.getByRole('button', { name: 'logo.svg', exact: true }).click();
      const svg = pane.getByRole('img', { name: 'logo.svg' });
      const svgUrl = await svg.getAttribute('src');
      assert.match(svgUrl, /^blob:/);
      await svg.evaluate((image) => image.decode());
      assert.equal(await page.evaluate(() => window.untrustedSvgRan), undefined);
      await pane.getByRole('button', { name: 'Edit Source' }).click();
      assert.match(await pane.getByRole('textbox', { name: 'Edit src/logo.svg' }).textContent(), /<svg/);
      const svgRevoked = await page.evaluate(async (url) => {
        try {
          await fetch(url);
          return false;
        } catch {
          return true;
        }
      }, svgUrl);
      assert.equal(svgRevoked, true);
      await pane.getByRole('button', { name: 'image.png', exact: true }).click();
      await pane.getByRole('img', { name: 'image.png' }).evaluate((image) => image.decode());
      assert.equal(loadedPdf, false, 'images should not load PDF.js');
      await pane.getByRole('button', { name: 'report.pdf', exact: true }).click();
      await pane.locator('.workspace-pdf canvas:not([hidden])').waitFor({ timeout: 15000 });
      assert.equal(loadedPdf, true, 'PDF preview loads the vendored reader');
      assert.match(await pane.locator('.workspace-pdf canvas').getAttribute('aria-label'), /report\.pdf.*page 1 of 1/i);
      await pane.getByRole('button', { name: 'archive.zip', exact: true }).click();
      await pane.getByText('Unsupported file').waitFor();
      await pane.getByRole('button', { name: 'sort.js', exact: true }).click();
      const editable = pane.getByRole('textbox', { name: 'Edit src/sort.js' });
      const save = pane.getByRole('button', { name: 'Save', exact: true });
      await editable.press('Home');
      await editable.press('X');
      await pane.getByText('Unsaved', { exact: true }).waitFor();
      page.once('dialog', (dialog) => dialog.dismiss());
      await pane.getByRole('button', { name: 'Changes', exact: true }).click();
      await pane.getByText('Unsaved', { exact: true }).waitFor();
      page.once('dialog', (dialog) => dialog.dismiss());
      await page.locator('.dock-pane.is-changes [data-dock-close]').click();
      await pane.getByText('Unsaved', { exact: true }).waitFor();
      await save.click();
      await pane.getByText('Conflict', { exact: true }).waitFor();
      assert.match(await editable.textContent(), /xfirst line/i, 'stale draft stays open');
      page.once('dialog', (dialog) => dialog.accept());
      await pane.getByRole('button', { name: 'Reload From Disk' }).click();
      await editable.press('Home');
      await editable.press('Y');
      await editable.press('Control+s');
      await pane.getByText('File saved.').waitFor();
      assert.match(saved, /yexternal edit\r\nsecond line\r\n/i, 'save retains CRLF');
      writable = false;
      await pane.getByRole('button', { name: 'Refresh workspace' }).click();
      await pane.getByText('Read-only', { exact: true }).waitFor();
      assert.equal(await editable.getAttribute('contenteditable'), 'false');
      await page.setViewportSize({ width: 1440, height: 880 });
      await page.locator('.dock-pane.is-changes [data-dock-close]').click();
      await pane.waitFor({ state: 'detached' });
      await page.evaluate(() => {
        location.hash = '#runs';
      });
      const action = page.locator('.run-review-workspace');
      if (!(await action.isVisible())) await page.locator('.run-row').first().click();
      await action.click();
      await pane.getByRole('button', { name: /sort.js/ }).waitFor();
      listRun = false;
      await page.evaluate(() => {
        const key = 'il-workspace-open-v1';
        const target = JSON.parse(localStorage.getItem(key));
        localStorage.setItem(key, JSON.stringify({ ...target, worktreeRemoved: true }));
      });
      await page.reload();
      await pane.getByRole('button', { name: /sort.js/ }).waitFor();
      assert.equal(await pane.getByText('Worktree removed', { exact: true }).count(), 0);
      await pane.getByRole('button', { name: /sort.js/ }).click();
      await pane.locator('.cm-deletedChunk').waitFor();
      await pane.getByRole('button', { name: 'Request Changes' }).click();
      const note = pane.getByRole('textbox', { name: 'Review Note' });
      for (const path of ['sort.js', 'extra.js']) {
        await pane
          .locator('.workspace-list')
          .getByRole('button', { name: new RegExp(path) })
          .click();
        await pane.locator('.cm-deletedChunk').waitFor();
        await note.fill(`Fix ${path}`);
        await pane.getByRole('button', { name: 'Add Comment' }).click();
      }
      await pane.getByRole('textbox', { name: 'Review Note' }).fill('Please add a test for older dates.');
      await pane.getByRole('button', { name: 'Send to Agent' }).click();
      await pane.getByText('Review note sent.').waitFor();
      assert.equal(reviewNote, 'Please add a test for older dates.');
      assert.deepEqual(
        comments.map((item) => item.path),
        ['src/sort.js', 'src/extra.js'],
      );
      await pane.locator('.workspace-revision summary').click();
      await pane.getByRole('button', { name: 'Check Diff' }).click();
      await pane
        .getByText(/Diff check passed/)
        .first()
        .waitFor();
      for (const width of [1440, 560]) {
        await page.setViewportSize({ width, height: 740 });
        await pane.screenshot({ path: join(screenshots, `review-${width}.png`) });
        assert.ok(await pane.evaluate((node) => node.scrollWidth <= node.clientWidth + 2));
      }
      page.on('dialog', (dialog) => dialog.accept());
      await pane.getByRole('button', { name: 'Merge', exact: true }).click();
      await pane
        .getByText(/Check stale/)
        .first()
        .waitFor();
      assert.equal(mergeAttempts, 1);
      await pane.getByRole('button', { name: 'Merge', exact: true }).click();
      await pane.getByText('Branch merged.').waitFor();
      assert.equal(mergeAttempts, 2);
      assert.deepEqual(errors, []);
      console.log(
        'Passed image, SVG and PDF previews, unsupported binary, SVG source, writable lock, stale revision, CRLF save, dirty guards, feedback and merge.',
      );
    } finally {
      await context.close();
    }
  }
}
try {
  await Promise.all([worker(), worker()]);
  console.log(screenshots);
} finally {
  await browser.close();
}
