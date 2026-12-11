// Replaces every mascot image in the app (splash, titlebar, onboarding, chat
// empty state, chat avatars) with the pixel/voxel mascot from
// pixel-logo-model.js, drawn by one shared three.js renderer.
//
// The <img> elements stay where they are, so their CSS (size, filters,
// animations) keeps working: only their src changes. Each loop frame is drawn
// once per theme and pixel size and cached as a data URL, so many avatars cost
// no more than one. The look follows html[data-theme] live; motion stops on a
// still frame when the user prefers reduced motion; nothing runs while the
// window is hidden. An image with data-pixel-still holds a still frame until
// the attribute goes (the chat icon animates only while a chat works). Without three.js or WebGL the original PNG stays, and it
// comes back if the WebGL context is lost.
import { DEPTH, frameColors, gridForSize, LOOP, poseAt, SPRITES, themeFromAttr } from './pixel-logo-model.js';

const MASCOT = /(^|\/)mascot-(ui|pixel)\.png([?#].*)?$/;
const FPS = 10; // pixel art: low, steady frame rate
const FRAMES = Math.round(LOOP * FPS); // 48 frames make one loop
const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const motionOff = () => reduced.matches || root.hasAttribute('data-reduce-motion');
const currentTheme = () => themeFromAttr(root.getAttribute('data-theme'));

// Faces of a voxel and how much light each gets: front true colour, top a
// touch lighter, sides and bottom darker. Shading is baked, so no lights.
const FACES = [
  { n: [0, 0, 1], s: 1.0 },
  { n: [0, 0, -1], s: 0.4 },
  { n: [1, 0, 0], s: 0.62 },
  { n: [-1, 0, 0], s: 0.72 },
  { n: [0, 1, 0], s: 1.12 },
  { n: [0, -1, 0], s: 0.5 },
];

function faceQuad([nx, ny, nz], x0, x1, y0, y1, z0, z1) {
  if (nz) {
    const z = nz > 0 ? z1 : z0;
    return [
      [x0, y0, z],
      [x1, y0, z],
      [x1, y1, z],
      [x0, y1, z],
    ];
  }
  if (nx) {
    const x = nx > 0 ? x1 : x0;
    return [
      [x, y0, z0],
      [x, y0, z1],
      [x, y1, z1],
      [x, y1, z0],
    ];
  }
  const y = ny > 0 ? y1 : y0;
  return [
    [x0, y, z0],
    [x1, y, z0],
    [x1, y, z1],
    [x0, y, z1],
  ];
}

function voxelModel(THREE, grid) {
  const half = grid / 2,
    pos = [],
    shade = [],
    cell = [];
  SPRITES[grid].forEach((row, r) => {
    [...row].forEach((ch, c) => {
      if (ch === '.') return;
      const x0 = c - half,
        y1 = half - r;
      for (const f of FACES) {
        const q = faceQuad(f.n, x0, x0 + 1, y1 - 1, y1, -1, DEPTH[ch]);
        for (const k of [0, 1, 2, 0, 2, 3]) {
          pos.push(...q[k]);
          shade.push(f.s);
          cell.push(r, c);
        }
      }
    });
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
  const scene = new THREE.Scene();
  const pivot = new THREE.Group();
  pivot.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true })));
  scene.add(pivot);
  const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, 100);
  camera.position.z = 20;
  return { geo, shade, cell, scene, pivot, camera };
}

// One offscreen WebGL renderer draws every frame for every spot.
function createEngine(THREE) {
  const canvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const models = { 11: voxelModel(THREE, 11), 16: voxelModel(THREE, 16) };
  const linear = new Map();
  const toLinear = (hex) => linear.get(hex) || linear.set(hex, new THREE.Color(hex)).get(hex);

  function frame(theme, grid, px, t, still) {
    const m = models[grid];
    const colors = frameColors(theme, grid, t, still);
    const out = m.geo.attributes.color.array;
    for (let v = 0; v < m.shade.length; v++) {
      const c = toLinear(colors[m.cell[v * 2]][m.cell[v * 2 + 1]]),
        s = m.shade[v];
      out[v * 3] = Math.min(1, c.r * s);
      out[v * 3 + 1] = Math.min(1, c.g * s);
      out[v * 3 + 2] = Math.min(1, c.b * s);
    }
    m.geo.attributes.color.needsUpdate = true;
    const pose = poseAt(theme, grid, t, still);
    m.pivot.position.y = pose.y;
    m.pivot.rotation.y = pose.rotY;
    renderer.setSize(px, px, false);
    renderer.render(m.scene, m.camera);
    return canvas.toDataURL('image/png');
  }
  return { frame, canvas };
}

let engine = null;
const originals = new Map(); // mascot <img> -> its original src
const measuredWidths = new WeakMap(); // mascot <img> -> last observed CSS px width
const frames = new Map(); // `${theme}|${grid}|${px}|${index}` -> data URL
let cachedTheme = null;
const started = performance.now();

function frameUrl(theme, cssPx, index) {
  if (theme !== cachedTheme) {
    frames.clear();
    cachedTheme = theme;
  }
  const grid = gridForSize(cssPx);
  const px = Math.max(1, Math.round(cssPx * (window.devicePixelRatio || 1)));
  const key = `${theme}|${grid}|${px}|${index}`;
  let url = frames.get(key);
  if (!url) {
    const still = index === 'still';
    url = engine.frame(theme, grid, px, still ? 0 : index / FPS, still);
    frames.set(key, url);
  }
  return url;
}

// Puts the right frame into every visible mascot image. Returns true if any
// visible mascot is actively animated (not marked data-pixel-still).
function paint() {
  if (!engine || document.hidden) return false;
  const theme = currentTheme();
  const stillAll = motionOff();
  const index = stillAll ? 'still' : Math.floor(((performance.now() - started) / 1000) * FPS) % FRAMES;
  let hasAnimated = false;
  for (const img of originals.keys()) {
    if (!img.isConnected) {
      originals.delete(img);
      sizes.unobserve(img);
      continue;
    }
    let cssPx = measuredWidths.get(img);
    if (cssPx === undefined) {
      cssPx = Math.round(img.getBoundingClientRect().width);
      measuredWidths.set(img, cssPx);
    }
    if (!cssPx) continue; // not on screen: no work until it shows (ResizeObserver calls back)
    const isStill = stillAll || img.hasAttribute('data-pixel-still');
    if (!isStill) hasAnimated = true;
    // data-pixel-still: an idle mark (a chat icon at rest) holds its first frame.
    const url = frameUrl(theme, cssPx, isStill ? 'still' : index);
    if (img.getAttribute('src') !== url) img.setAttribute('src', url);
  }
  return hasAnimated;
}

let timer = 0;
function loop() {
  timer = 0;
  const hasAnimated = paint();
  if (hasAnimated && engine && !motionOff() && !document.hidden) timer = setTimeout(loop, 1000 / FPS);
}

// After any change of theme, motion setting, visibility, size or content.
let queued = false;
function refresh() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!engine) return;
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    loop();
  });
}

const sizes = new ResizeObserver((entries) => {
  for (const entry of entries) {
    measuredWidths.set(entry.target, Math.round(entry.contentRect.width));
  }
  refresh();
});
function adopt(scope) {
  let found = 0;
  const imgs = scope.tagName === 'IMG' ? [scope] : (scope.querySelectorAll?.('img') ?? []);
  for (const img of imgs) {
    if (originals.has(img) || !MASCOT.test(img.getAttribute('src') || '')) continue;
    originals.set(img, img.getAttribute('src'));
    sizes.observe(img);
    found++;
  }
  return found;
}

function restoreAll() {
  if (timer) clearTimeout(timer);
  timer = 0;
  engine = null;
  sizes.disconnect();
  for (const [img, src] of originals) img.setAttribute('src', src);
  originals.clear();
  frames.clear();
}

async function start() {
  let THREE;
  try {
    THREE = await import('./vendor/three/three.module.js');
    engine = createEngine(THREE);
  } catch {
    return; // no three.js or no WebGL: the PNG mascot stays everywhere
  }
  engine.canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    restoreAll();
  });
  adopt(document.body);
  new MutationObserver((records) => {
    if (!engine) return;
    let found = 0;
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) found += adopt(n);
    if (found) refresh();
  }).observe(document.body, { childList: true, subtree: true });
  new MutationObserver(refresh).observe(root, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-reduce-motion'],
  });
  reduced.addEventListener('change', refresh);
  window.addEventListener('il-motion-change', refresh);
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('resize', refresh);
  refresh();
}

start();
