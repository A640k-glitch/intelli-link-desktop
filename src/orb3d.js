// A small 3D "link" orb: points on a sphere joined to their neighbours, with
// two tilted orbit rings, projected with perspective onto a 2D canvas. It
// takes its colours from the active theme, pauses while hidden or off-screen,
// and draws one still frame when the user prefers reduced motion.

const TAU = Math.PI * 2;
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
// Settings → Reduce motion, or the Windows setting.
const motionOff = () => Boolean(reducedMotion?.matches) || document.documentElement.hasAttribute('data-reduce-motion');

function fibonacciSphere(count) {
  const points = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i++) {
    const y = 1 - (i / (count - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const a = golden * i;
    points.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  return points;
}

function neighbours(points, limit) {
  const links = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const [ax, ay, az] = points[i];
      const [bx, by, bz] = points[j];
      if ((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2 < limit) links.push([i, j]);
    }
  }
  return links;
}

// Theme colours are read at most twice a second: a style lookup on every frame of every orb costs more than the drawing.
const colourCache = new Map();
function themeColour(name, fallback) {
  const now = performance.now();
  const root = document.documentElement;
  const look = `${root.dataset.theme}|${root.dataset.contrast}|${root.dataset.finish}`; // a theme change drops the cache
  const hit = colourCache.get(name);
  if (hit && hit.look === look && now - hit.at < 500) return hit.value;
  const value = getComputedStyle(root).getPropertyValue(name).trim() || fallback;
  colourCache.set(name, { value, at: now, look });
  return value;
}

function rgba(colour, alpha) {
  const hex = colour.replace('#', '');
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    const n = parseInt(hex, 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`;
  }
  const match = colour.match(/rgba?\(([^)]+)\)/);
  if (match) return `rgba(${match[1].split(',').slice(0, 3).join(',')},${alpha})`;
  return colour;
}

export function mountOrb(canvas, { points = 90, speed = 1, rings = true, busy = false } = {}) {
  const context = canvas.getContext('2d');
  if (!context) return { setBusy() {}, destroy() {} };
  const nodes = fibonacciSphere(points);
  const links = neighbours(nodes, points > 60 ? 0.11 : 0.2);
  let frame = 0;
  let angle = Math.random() * TAU;
  // Animate only while the canvas is on screen and the window is shown; a
  // hidden page's orb kept drawing forever after any visibility change.
  let onScreen = false;
  let visible = false;
  let energy = busy ? 1 : 0;
  let target = energy;
  let last = performance.now();

  // The canvas size is read when it changes (ResizeObserver), not on every frame: reading it forces a layout.
  let box = { width: 0, height: 0 };
  function size() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvas.getBoundingClientRect();
    box = { width, height };
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function draw(now) {
    const elapsed = Math.min(64, now - last);
    last = now;
    energy += (target - energy) * 0.06;
    angle += elapsed * 0.00022 * speed * (1 + energy * 2.2);
    const { width, height } = box;
    const radius = Math.min(width, height) * 0.34 * (1 + energy * 0.04 * Math.sin(now / 260));
    const cx = width / 2;
    const cy = height / 2;
    const accent = themeColour('--accent', '#c6f47c');
    const ink = themeColour('--text-3', '#7c887d');
    context.clearRect(0, 0, width, height);

    const tilt = 0.42;
    const sinA = Math.sin(angle),
      cosA = Math.cos(angle);
    const sinT = Math.sin(tilt),
      cosT = Math.cos(tilt);
    const projected = nodes.map(([x, y, z]) => {
      const rx = x * cosA + z * sinA;
      const rz = -x * sinA + z * cosA;
      const ry = y * cosT - rz * sinT;
      const depth = y * sinT + rz * cosT;
      const scale = 2.6 / (2.6 - depth);
      return [cx + rx * radius * scale, cy + ry * radius * scale, depth];
    });

    context.lineWidth = 1;
    for (const [i, j] of links) {
      const a = projected[i],
        b = projected[j];
      const depth = (a[2] + b[2]) / 2;
      context.strokeStyle = rgba(depth > 0 ? accent : ink, 0.06 + (depth + 1) * 0.12);
      context.beginPath();
      context.moveTo(a[0], a[1]);
      context.lineTo(b[0], b[1]);
      context.stroke();
    }
    for (const [x, y, depth] of projected) {
      context.fillStyle = rgba(depth > 0 ? accent : ink, 0.25 + (depth + 1) * 0.35);
      context.beginPath();
      context.arc(x, y, 0.8 + (depth + 1) * 0.9, 0, TAU);
      context.fill();
    }

    if (rings) {
      for (const [index, ringTilt] of [
        [0, 1.15],
        [1, -0.7],
      ].entries()) {
        context.save();
        context.translate(cx, cy);
        context.rotate(ringTilt[1] + angle * (index ? -0.35 : 0.25));
        context.strokeStyle = rgba(accent, 0.16 + energy * 0.2);
        context.setLineDash(index ? [2, 6] : []);
        context.beginPath();
        context.ellipse(0, 0, radius * 1.45, radius * 0.42, 0, 0, TAU);
        context.stroke();
        const t = (now / (index ? 2300 : 1700)) * (1 + energy);
        context.fillStyle = rgba(accent, 0.9);
        context.beginPath();
        context.arc(Math.cos(t) * radius * 1.45, Math.sin(t) * radius * 0.42, 2.2, 0, TAU);
        context.fill();
        context.restore();
      }
    }
    frame = visible && !motionOff() ? requestAnimationFrame(draw) : 0;
  }

  function start() {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(draw);
  }
  window.addEventListener('il-motion-change', () => {
    if (!motionOff()) start();
  });

  const resize = new ResizeObserver(() => {
    size();
    if (!frame) draw(performance.now());
  });
  resize.observe(canvas);
  const seen = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    visible = onScreen && !document.hidden;
    if (visible) start();
  });
  seen.observe(canvas);
  const onVisibility = () => {
    visible = onScreen && !document.hidden;
    if (visible) start();
  };
  document.addEventListener('visibilitychange', onVisibility);
  size();
  draw(performance.now());

  return {
    setBusy(value) {
      target = value ? 1 : 0;
      if (!frame) draw(performance.now());
    },
    destroy() {
      cancelAnimationFrame(frame);
      frame = 0;
      resize.disconnect();
      seen.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

// The provider constellation: this computer at the centre, each provider on
// a tilted 3D orbit. Connected providers get a coloured ring and send pulses along their
// link; the rest sit dim on a dashed link. Each provider's own colour comes
// from the account tag when it has one.
export function mountConstellation(canvas, getProviders, { onHover = () => {} } = {}) {
  const context = canvas.getContext('2d');
  if (!context) return { refresh() {}, destroy() {} };
  let frame = 0;
  let visible = false;
  let angle = 0;
  let last = performance.now();
  const icons = new Map();
  let placedNodes = [];
  let hovered = null;

  function icon(src) {
    if (!src) return null;
    if (!icons.has(src)) {
      const image = new Image();
      image.src = src;
      icons.set(src, image);
    }
    const image = icons.get(src);
    return image.complete && image.naturalWidth ? image : null;
  }

  function size() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function draw(now) {
    angle += Math.min(64, now - last) * 0.00012;
    last = now;
    const { width, height } = canvas.getBoundingClientRect();
    const cx = width / 2,
      cy = height / 2;
    const rx = Math.min(width * 0.36, 260),
      ry = Math.min(height * 0.3, 90);
    const accent = themeColour('--accent', '#c6f47c');
    const ink = themeColour('--text-3', '#7c887d');
    const text = themeColour('--text', '#eef2ea');
    context.clearRect(0, 0, width, height);

    const providers = getProviders();
    const placed = providers
      .map((provider, index) => {
        const a = angle + (index / Math.max(1, providers.length)) * TAU;
        const depth = Math.sin(a);
        const scale = 0.78 + (depth + 1) * 0.16;
        return { ...provider, x: cx + Math.cos(a) * rx, y: cy + depth * ry, depth, scale };
      })
      .sort((a, b) => a.depth - b.depth);
    placedNodes = placed;

    context.strokeStyle = rgba(ink, 0.18);
    context.setLineDash([2, 6]);
    context.beginPath();
    context.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    context.stroke();
    context.setLineDash([]);

    const drawNode = (node) => {
      const colour = node.color || accent;
      context.setLineDash(node.connected ? [] : [3, 5]);
      context.strokeStyle = rgba(node.connected ? colour : ink, node.connected ? 0.5 : 0.25);
      context.beginPath();
      context.moveTo(cx, cy);
      context.lineTo(node.x, node.y);
      context.stroke();
      context.setLineDash([]);
      if (node.connected && !motionOff()) {
        const t = (now / 1400 + node.x / 400) % 1;
        context.fillStyle = rgba(colour, 0.95);
        context.beginPath();
        context.arc(cx + (node.x - cx) * t, cy + (node.y - cy) * t, 2.4, 0, TAU);
        context.fill();
      }
      const radius = 22 * node.scale * (hovered === node.id ? 1.12 : 1);
      context.fillStyle = themeColour('--bg', '#0b100f');
      context.strokeStyle = rgba(node.connected ? colour : ink, node.connected ? 0.9 : 0.4);
      context.lineWidth = 1.5;
      context.beginPath();
      context.arc(node.x, node.y, radius, 0, TAU);
      context.fill();
      context.stroke();
      context.lineWidth = 1;
      const image = icon(node.icon);
      context.globalAlpha = node.connected ? 1 : 0.45;
      if (image) {
        context.fillStyle = '#ffffff';
        context.beginPath();
        context.arc(node.x, node.y, radius * 0.74, 0, TAU);
        context.fill();
        context.drawImage(image, node.x - radius * 0.46, node.y - radius * 0.46, radius * 0.92, radius * 0.92);
      } else {
        context.fillStyle = rgba(node.connected ? colour : ink, 1);
        context.font = `700 ${Math.round(radius * 0.8)}px system-ui, sans-serif`;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(node.initial || node.name[0], node.x, node.y + 1);
        context.textBaseline = 'alphabetic';
      }
      context.globalAlpha = 1;
      context.fillStyle = rgba(node.connected ? text : ink, node.connected ? 0.95 : 0.7);
      context.font = `500 ${Math.round(11 * node.scale + 1)}px system-ui, sans-serif`;
      context.textAlign = 'center';
      context.fillText(node.name, node.x, node.y + radius + 15);
      context.font = `${Math.round(10 * node.scale)}px system-ui, sans-serif`;
      context.fillStyle = rgba(node.connected ? colour : ink, 0.85);
      context.fillText(node.status, node.x, node.y + radius + 28);
    };

    placed.filter((node) => node.depth < 0).forEach(drawNode);
    context.fillStyle = themeColour('--bg', '#0b100f');
    context.strokeStyle = rgba(accent, 0.8);
    context.beginPath();
    context.arc(cx, cy, 16, 0, TAU);
    context.fill();
    context.stroke();
    context.fillStyle = rgba(accent, 1);
    context.beginPath();
    context.arc(cx, cy, 5 + Math.sin(now / 500) * 1.2, 0, TAU);
    context.fill();
    placed.filter((node) => node.depth >= 0).forEach(drawNode);

    frame = visible && !motionOff() ? requestAnimationFrame(draw) : 0;
  }

  function start() {
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(draw);
    }
  }
  window.addEventListener('il-motion-change', () => {
    if (!motionOff()) start();
  });
  canvas.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left,
      y = event.clientY - rect.top;
    const node = [...placedNodes].reverse().find((item) => Math.hypot(item.x - x, item.y - y) < 30 * item.scale);
    hovered = node?.id || null;
    canvas.style.cursor = node ? 'pointer' : '';
    onHover(node || null, event.clientX, event.clientY);
  });
  canvas.addEventListener('pointerleave', () => {
    hovered = null;
    onHover(null);
  });
  const resize = new ResizeObserver(() => {
    size();
    if (!frame) draw(performance.now());
  });
  resize.observe(canvas);
  const seen = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting && !document.hidden;
    if (visible) start();
  });
  seen.observe(canvas);
  size();
  draw(performance.now());
  return {
    refresh() {
      if (!frame) draw(performance.now());
    },
    destroy() {
      cancelAnimationFrame(frame);
      frame = 0;
      resize.disconnect();
      seen.disconnect();
    },
  };
}

// Any <canvas data-orb> in the page becomes an orb. data-orb-points and
// data-orb-rings="false" tune it.
export function mountAllOrbs(root = document) {
  const orbs = [];
  for (const canvas of root.querySelectorAll('canvas[data-orb]:not([data-orb-mounted])')) {
    canvas.dataset.orbMounted = 'true';
    const orb = mountOrb(canvas, {
      points: Number(canvas.dataset.orbPoints) || 90,
      rings: canvas.dataset.orbRings !== 'false',
      speed: Number(canvas.dataset.orbSpeed) || 1,
    });
    canvas.orb = orb;
    orbs.push(orb);
  }
  return orbs;
}
