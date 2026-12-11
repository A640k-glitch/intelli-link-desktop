import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Uses a running browser preview with intercepted companion traffic.
const base = process.env.INTELLI_LINK_BASE || 'http://127.0.0.1:8899/';
const companion = process.env.INTELLI_LINK_COMPANION || 'http://127.0.0.1:4174';
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const kinds = [
  'home',
  'runs',
  'sessions',
  'agents',
  'tools',
  'voice',
  'feedback',
  'guide',
  'chat:new',
  'terminal',
  'changes',
];
const failures = [];
const defaultScales = [
  [100, 100],
  [90, 115],
  [100, 115],
  [125, 100],
  [115, 115],
];
const providers = ['codex', 'claude', 'opencode'].map((id) => ({
  id,
  installed: true,
  connected: id !== 'claude',
  chatReady: id !== 'claude',
  accountKnown: true,
  version: '1.99.100',
  command: 'C:/Users/DesignFixture/AppData/Local/Programs/Long Toolchain Directory/' + id,
}));
const geometry = {
  side: { width: 941, height: 640 },
  stacked: { width: 369, height: 520 },
};
try {
  for (const [orientation, defaultViewport] of Object.entries(geometry).filter(
    ([kind]) => !process.env.NARROW_ORIENTATION || kind === process.env.NARROW_ORIENTATION,
  ))
    for (const [zoom, font] of process.env.DEFAULT_SCALE_ONLY ? [[100, 100]] : defaultScales) {
      // Higher app zooms require a larger viewport. The stacked fixture uses
      // four panes there so the first docked pane still measures 360 app pixels.
      const viewport =
        zoom > 100
          ? { width: Math.ceil((1120 * zoom) / 100), height: Math.ceil((720 * zoom) / 100) }
          : {
              width: Math.round((defaultViewport.width * zoom) / 100),
              height: Math.round((defaultViewport.height * zoom) / 100),
            };
      const scaled = zoom !== 100 || font !== 100;
      const context = await browser.newContext({ viewport });
      await context.route(`${companion}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const json =
          path === '/health'
            ? { ok: true, service: 'intelli-link-companion' }
            : path === '/pair-token'
              ? { ok: true, token: 'fixture-token', service: 'intelli-link-companion' }
              : path === '/providers'
                ? { providers, codexAccount: { type: 'chatgpt' } }
                : { data: [], runs: [], threads: [], files: [] };
        return route.fulfill({ headers, json });
      });
      await context.route(new URL('/preview/start', base).href, (route) => route.fulfill({ json: { ready: true } }));
      const page = await context.newPage();
      page.on('pageerror', (error) => failures.push(error.message));
      for (const kind of process.env.AGENT_MAP_ONLY || scaled ? ['agents', 'terminal'] : kinds) {
        await page.goto(new URL('#profile', base).href, { waitUntil: 'domcontentloaded' });
        await page.evaluate(
          ({ orientation, kind, zoom, font }) => {
            localStorage.setItem('il-onboarded', '1');
            localStorage.setItem('il-theme', 'glass');
            localStorage.setItem('il-zoom', String(zoom));
            localStorage.setItem('il-font-scale', String(font));
            sessionStorage.setItem('factory-token', 'fixture-token');
            localStorage.setItem(
              'il-pane-layout',
              JSON.stringify({
                orientation,
                panes: [
                  { kind, width: 360 },
                  ...(orientation === 'stacked' && zoom > 100
                    ? [
                        { kind: kind === 'terminal' ? 'runs' : 'terminal', width: 360 },
                        { kind: 'sessions', width: 360 },
                        { kind: 'tools', width: 360 },
                      ]
                    : []),
                ],
                focused: kind,
                dockHeight: 200,
                gridColWidth: 360,
              }),
            );
          },
          { orientation, kind, zoom, font },
        );
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('#splash').waitFor({ state: 'detached', timeout: 20000 });
        const pane = page.locator('#pane-dock .dock-pane').first();
        await pane.waitFor();
        const mainPages = process.env.AGENT_MAP_ONLY || scaled ? ['agents'] : ['profile', 'settings', 'chat'];
        for (const name of kind === 'terminal' ? ['dock', ...mainPages] : ['dock']) {
          const inMain = name !== 'dock';
          if (inMain) {
            await page.evaluate((name) => {
              location.hash = `#${name}`;
            }, name);
            await page.locator(`#view-${name}`).waitFor();
          }
          const root = inMain ? page.locator(`#view-${name}`) : pane;
          if (kind === 'agents' || name === 'agents') {
            await root.locator('.agent-card').first().waitFor({ timeout: 8000 });
            if (process.env.NARROW_PANELS_ARTIFACTS)
              await page.screenshot({
                path: process.env.NARROW_PANELS_ARTIFACTS + '/' + [orientation, zoom, font, kind].join('-') + '.png',
              });
          }
          const result = await root.evaluate((panel) => {
            const box = panel.getBoundingClientRect();
            const main = document.querySelector('.view-stack').getBoundingClientRect();
            const dock = document.querySelector('.dock-pane').getBoundingClientRect();
            const mode = dock.top >= main.bottom - 2 ? 'stacked' : 'side';
            const controls = [...panel.querySelectorAll('button,a,input,select,textarea,[role="button"]')].filter(
              (el) => {
                const rect = el.getBoundingClientRect();
                return rect.width > 1 && rect.height > 1 && el.checkVisibility({ checkVisibilityCSS: true });
              },
            );
            const name = (el) =>
              (el.id ? `#${el.id}` : el.classList[0] || el.tagName) +
              ' ' +
              (el.getAttribute('aria-label') || el.title || el.textContent.trim().slice(0, 34));
            const clipped = [];
            const scroll = [];
            const labels = [];
            let nearest = Infinity;
            for (const el of controls) {
              const rect = el.getBoundingClientRect();
              if (rect.top < box.bottom && rect.bottom > box.top)
                nearest = Math.min(nearest, rect.left - box.left, box.right - rect.right);
              let ancestor = el.parentElement;
              while (ancestor && ancestor !== panel.parentElement) {
                const clip = ancestor.getBoundingClientRect();
                const css = getComputedStyle(ancestor);
                if (
                  (ancestor === panel || css.overflowX !== 'visible') &&
                  (rect.left < clip.left - 2 || rect.right > clip.right + 2)
                ) {
                  const match = [
                    name(el),
                    name(ancestor),
                    Math.round(rect.left - clip.left),
                    Math.round(clip.right - rect.right),
                  ];
                  if (/auto|scroll/.test(css.overflowX) && ancestor.scrollWidth > ancestor.clientWidth + 2)
                    scroll.push(match);
                  else clipped.push(match);
                  break;
                }
                ancestor = ancestor.parentElement;
              }
              const css = getComputedStyle(el);
              if (el.scrollWidth > el.clientWidth + 3 && css.textOverflow === 'ellipsis')
                labels.push([name(el), el.scrollWidth, el.clientWidth]);
            }
            const map = panel.querySelector('.agents-map .ob-linkmap');
            const label = map?.querySelector('.ob-node b');
            const workspaceZoom = parseFloat(document.body.style.zoom) || 1;
            const scrollMetrics = (el) => {
              const style = getComputedStyle(el);
              return {
                name: el.id || el.className.toString().split(' ')[0],
                width: Math.round(el.getBoundingClientRect().width),
                client: el.clientWidth,
                horizontalPad: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight),
                track:
                  el.offsetWidth -
                  el.clientWidth -
                  parseFloat(style.borderLeftWidth) -
                  parseFloat(style.borderRightWidth),
                gutter: style.scrollbarGutter,
                vertical: style.overflowY,
                position: style.position,
                height: Math.round(el.getBoundingClientRect().height),
                vRange: Math.max(0, el.scrollHeight - el.clientHeight),
              };
            };
            const scrollBoxes = [...panel.querySelectorAll('*'), panel]
              .filter((el) => {
                if (!(el instanceof HTMLElement) || !el.checkVisibility()) return false;
                const style = getComputedStyle(el);
                return (
                  (/auto|scroll/.test(style.overflowY) && el.scrollHeight - el.clientHeight > 2) ||
                  style.scrollbarGutter !== 'auto'
                );
              })
              .map(scrollMetrics);
            const mapPath = [];
            for (let el = map; el && el !== panel.parentElement; el = el.parentElement) mapPath.push(scrollMetrics(el));
            const mapInfo = map && {
              columns: getComputedStyle(map).gridTemplateColumns,
              width: Math.round(map.getBoundingClientRect().width),
              overflow: map.scrollWidth - map.clientWidth,
              labelZoom: Number((label.currentCSSZoom || 1).toFixed(4)),
              pageZoom: Number((panel.querySelector('#view-agents') || panel).currentCSSZoom.toFixed(4)),
              nodes: [...map.querySelectorAll('.ob-node')]
                .map((node) => Math.round(node.getBoundingClientRect().right - map.getBoundingClientRect().right))
                .filter((delta) => delta > 1),
            };
            return {
              mode,
              map: mapInfo,
              mapPath,
              scrollBoxes,
              appWidth: Math.round(box.width / workspaceZoom),
              workspaceZoom,
              textScale: document.documentElement.dataset.fontScale,
              width: Math.round(box.width),
              height: Math.round(box.height),
              gutter: Number.isFinite(nearest) ? Math.round(nearest) : null,
              controls: controls.length,
              clipped: clipped.slice(0, 12),
              scroll: scroll.slice(0, 6),
              labels: labels.slice(0, 6),
            };
          });
          if (process.env.NARROW_INTERACTION_ONLY && (kind === 'agents' || name === 'agents')) {
            const connect = root.getByRole('button', { name: 'Connect', exact: true });
            await connect.scrollIntoViewIfNeeded();
            const clickPoint = await connect.evaluate((el) => {
              const box = el.getBoundingClientRect();
              const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
              return { reached: el === hit || el.contains(hit), hit: hit?.className, y: Math.round(box.y) };
            });
            result.clickPoint = clickPoint;
          }
          const surface = inMain ? 'main/' + name : kind;
          const description = `${orientation}/${zoom}%/${font}%/${surface}`;
          if (
            result.mode !== orientation ||
            result.workspaceZoom !== zoom / 100 ||
            result.textScale !== String(font) ||
            (!inMain && result.appWidth !== 360)
          ) {
            failures.push(`${description} did not render at the requested geometry and scale`);
          }
          if (result.clipped.length || result.scrollBoxes.some((box) => box.track > 1)) {
            failures.push(`${description} has clipped controls or a reserved scrollbar gutter`);
          }
          if (
            result.map &&
            (result.map.nodes.length ||
              result.map.overflow > 1 ||
              result.map.columns.split(' ').length !== 5 ||
              Math.abs(result.map.pageZoom - (zoom * font) / 10000) > 0.001)
          ) {
            failures.push(`${description} map overflowed, changed structure, or scaled incorrectly`);
          }
          console.log(JSON.stringify({ expected: orientation, zoom, font, kind: surface, ...result }));
        }
      }
      await context.close();
    }
} finally {
  await browser.close();
}
assert.deepEqual(failures, []);
