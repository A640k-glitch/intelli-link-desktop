// The live 3D connection map: Intelli-Link → local service → coding agents.
// Drawn into every [data-connection-map] host; data-agents seeds the initial
// list and syncConnectionMap(providers) dynamically adds/updates routes whenever
// providers change (including future providers added later).
//
// Each rail's SVG cubic Bezier curve is measured against the real DOM rects of
// the Local Service hub and each provider card inside ResizeObserver so every
// curve plugs dead-center into its exact provider port at every window width,
// split layout, stacked layout, and zoom level.
const AGENTS = {
  codex: { name: 'Codex', tip: 'ChatGPT / Codex CLI', accent: '#3b82f6', logos: ['vendor/brands/openai.svg'] },
  claude: { name: 'Claude Code', tip: 'Claude Code CLI', accent: '#f97316', logos: ['vendor/brands/claude.svg'] },
  opencode: {
    name: 'OpenCode',
    tip: 'OpenCode server',
    accent: '#a855f7',
    logos: ['#i-brand-opencode-dark', '#i-brand-opencode-light'],
  },
  antigravity: {
    name: 'Antigravity',
    tip: 'Google Antigravity CLI',
    accent: '#38bdf8',
    logos: ['#i-brand-antigravity'],
  },
};
const FALLBACK_ACCENTS = ['#10b981', '#ec4899', '#eab308', '#6366f1', '#14b8a6'];
const DEFAULT_AGENTS = ['codex', 'claude'];
const SVG_NS = 'http://www.w3.org/2000/svg';

function accentFor(id, index = 0) {
  if (Object.hasOwn(AGENTS, id)) return AGENTS[id].accent;
  let hash = index;
  for (const ch of String(id || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return FALLBACK_ACCENTS[hash % FALLBACK_ACCENTS.length];
}

export function agentsFor(list) {
  const ids = String(list || '')
    .split(',')
    .map((id) => id.trim())
    .filter((id, n, all) => Object.hasOwn(AGENTS, id) && all.indexOf(id) === n);
  return (ids.length ? ids : DEFAULT_AGENTS).map((id) => ({ id, ...AGENTS[id] }));
}

function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

function icon(name) {
  const svg = svgEl('svg', { class: 'ic' });
  svg.append(svgEl('use', { href: `#${name}` }));
  return svg;
}

function image(src, className = '') {
  const img = h('img', className);
  img.src = src;
  img.alt = '';
  return img;
}

function node(className, tip, check) {
  const el = h('div', `ob-node ${className}`);
  el.dataset.tip = tip;
  if (check) el.dataset.check = check;
  return el;
}

function wire(name, out, back) {
  const el = h('div', 'ob-wire');
  el.dataset.wire = name;
  el.append(h('span', 'ob-wire-line'), h('i', 'ob-packet', out), h('i', 'ob-packet is-back', back));
  return el;
}

function makeAgentNode(agent, index = 0) {
  const accent = agent.accent || accentFor(agent.id, index);
  const item = node('is-agent', agent.tip || agent.name || agent.id, agent.id);
  item.style.setProperty('--agent-accent', accent);
  item.dataset.agentNode = agent.id;
  const logoSources = agent.logos?.length ? agent.logos : ['#i-spark'];
  const logos = logoSources.map((src, n) => {
    const theme = logoSources.length > 1 ? `is-${n ? 'light' : 'dark'}` : '';
    if (!src.startsWith('#')) return image(src, theme);
    const mark = icon(src.slice(1));
    mark.setAttribute('class', `ic ob-logo ${theme}`);
    return mark;
  });
  item.append(
    ...logos,
    h('b', '', agent.name || agent.id),
    h('span', 'status-dot sm'),
    h('small', 'check-detail', 'Checking…'),
  );
  return item;
}

const roundHalf = (n) => Math.round((Number(n) || 0) * 2) / 2;

export function connectionBusSignature({ width, height, zoom, highlight = '', hub, app, agents = [] }) {
  const rectSig = (r) =>
    r ? `${roundHalf(r.left)},${roundHalf(r.top)},${roundHalf(r.right)},${roundHalf(r.bottom)}` : '';
  const agentsSig = agents
    .map((a) => `${a.id}:${rectSig(a)}:${a.active ? 1 : 0}:${a.exhausted ? 1 : 0}:${a.accent || ''}`)
    .join(';');
  return `${roundHalf(width)}x${roundHalf(height)}@${roundHalf(zoom)}|${highlight}|${rectSig(hub)}|${rectSig(app)}|${agentsSig}`;
}

// Recomputes every SVG Bezier curve from the actual rendered bounding boxes
// of the hub and each agent node, so every rail plugs straight into its node.
export function layoutConnectionBus(map) {
  if (!map) return;
  const svg = map.querySelector('.ob-bus-svg');
  if (typeof document !== 'undefined' && (document.hidden || !map.offsetParent)) {
    try {
      svg?.pauseAnimations?.();
    } catch {
      /* ignore */
    }
    return;
  }
  const app = map.querySelector('.ob-node.is-app');
  const hub = map.querySelector('.ob-node.is-hub');
  const agents = [...map.querySelectorAll('.ob-node.is-agent')];
  if (!svg || !hub || !agents.length) return;

  const mapRect = map.getBoundingClientRect();
  if (!mapRect.width || !mapRect.height) return;
  const z = parseFloat(document.body?.style?.zoom || '1') || 1;
  const W = mapRect.width / z;
  const H = mapRect.height / z;

  const hubRect = hub.getBoundingClientRect();
  const appRect = app ? app.getBoundingClientRect() : null;
  const highlighted = map.dataset.highlight || '';
  const relRect = (r) => ({
    left: (r.left - mapRect.left) / z,
    top: (r.top - mapRect.top) / z,
    right: (r.right - mapRect.left) / z,
    bottom: (r.bottom - mapRect.top) / z,
  });
  const hubRel = relRect(hubRect);
  const appRel = appRect ? relRect(appRect) : null;
  const agentMetrics = agents.map((agentEl, index) => {
    const id = agentEl.dataset.agentNode || agentEl.dataset.check || `agent-${index}`;
    const accent = agentEl.style.getPropertyValue('--agent-accent').trim() || accentFor(id, index);
    const rel = relRect(agentEl.getBoundingClientRect());
    return {
      el: agentEl,
      index,
      id,
      accent,
      ...rel,
      active: agentEl.classList.contains('is-ready'),
      exhausted: agentEl.classList.contains('is-exhausted'),
    };
  });

  const sig = connectionBusSignature({
    width: W,
    height: H,
    zoom: z,
    highlight: highlighted,
    hub: hubRel,
    app: appRel,
    agents: agentMetrics,
  });
  if (map._lastBusSig === sig) {
    try {
      svg.unpauseAnimations?.();
    } catch {
      /* ignore */
    }
    return;
  }
  map._lastBusSig = sig;
  svg.setAttribute('viewBox', `0 0 ${W.toFixed(1)} ${H.toFixed(1)}`);

  const hubRight = hubRel.right;
  const hubCenterX = (hubRel.left + hubRel.right) / 2;
  const hubCenterY = (hubRel.top + hubRel.bottom) / 2;
  const hubTop = hubRel.top;
  const hubBottom = hubRel.bottom;

  const stacked = agentMetrics[0].left < hubRight - 8;
  const singleCol = stacked && agentMetrics.length > 1 && Math.abs(agentMetrics[0].left - agentMetrics[1].left) < 8;

  const frag = document.createDocumentFragment();

  // In stacked mode, draw the vertical link from Intelli-Link ↓ Local Service too.
  if (stacked && appRel) {
    const ax = (appRel.left + appRel.right) / 2;
    const ay = appRel.bottom;
    const dApp = `M ${ax.toFixed(1)} ${ay.toFixed(1)} L ${hubCenterX.toFixed(1)} ${hubTop.toFixed(1)}`;
    const gApp = svgEl('g', { class: 'ob-rail is-active', style: '--rail-accent:var(--v2-success)' });
    gApp.append(svgEl('path', { d: dApp, class: 'ob-rail-path' }));
    frag.append(gApp);
  }

  agentMetrics.forEach((m) => {
    const { index, id, accent, left: aLeft, top: aTop, right: aRight, bottom: aBottom, active, exhausted } = m;
    const aCenterX = (aLeft + aRight) / 2;
    const aCenterY = (aTop + aBottom) / 2;

    let d;
    let portX;
    let portY;
    if (singleCol) {
      const spineX = Math.max(8, aLeft - 14);
      const midY = hubBottom + 8;
      d = `M ${hubCenterX.toFixed(1)} ${hubBottom.toFixed(1)} C ${hubCenterX.toFixed(1)} ${midY.toFixed(1)}, ${spineX.toFixed(1)} ${midY.toFixed(1)}, ${spineX.toFixed(1)} ${(midY + 10).toFixed(1)} L ${spineX.toFixed(1)} ${aCenterY.toFixed(1)} L ${aLeft.toFixed(1)} ${aCenterY.toFixed(1)}`;
      portX = aLeft;
      portY = aCenterY;
    } else if (stacked) {
      const startX = hubCenterX;
      const startY = hubBottom;
      const endX = aCenterX;
      const endY = aTop;
      const midY = startY + (endY - startY) * 0.55;
      d = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${startX.toFixed(1)} ${midY.toFixed(1)}, ${endX.toFixed(1)} ${midY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
      portX = endX;
      portY = endY;
    } else {
      const startX = hubRight;
      const startY = hubCenterY;
      const endX = aLeft;
      const endY = aCenterY;
      const span = Math.max(24, endX - startX);
      const c1x = startX + span * 0.48;
      const c2x = endX - span * 0.45;
      d = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${c1x.toFixed(1)} ${startY.toFixed(1)}, ${c2x.toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
      portX = endX;
      portY = endY;
    }

    const isHl = Boolean(highlighted && highlighted === id);
    const cls = [
      'ob-rail',
      active ? 'is-active' : 'is-offline',
      exhausted ? 'is-exhausted' : '',
      isHl ? 'is-highlighted' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const g = svgEl('g', { class: cls, 'data-rail': id, style: `--rail-accent:${accent}` });
    g.append(svgEl('path', { d, class: 'ob-rail-glow' }));
    g.append(svgEl('path', { d, class: 'ob-rail-path' }));
    g.append(
      svgEl('circle', { cx: portX.toFixed(1), cy: portY.toFixed(1), r: active ? '3.5' : '2.6', class: 'ob-port' }),
    );
    if (active && !exhausted) {
      const pulse = svgEl('circle', { r: '3.2', class: 'ob-rail-pulse' });
      pulse.append(
        svgEl('animateMotion', {
          dur: `${2.1 + (index % 4) * 0.3}s`,
          repeatCount: 'indefinite',
          begin: `${(index % 4) * 0.4}s`,
          path: d,
        }),
      );
      g.append(pulse);
    }
    frag.append(g);
  });

  svg.replaceChildren(frag);
  try {
    svg.unpauseAnimations?.();
  } catch {
    /* ignore */
  }
}

// Dynamically ensures every provider from the companion has a node and live
// Bezier rail in every [data-connection-map] on the page (so future providers
// automatically get their own routed node and lit/greyed status).
export function syncConnectionMaps(providers = [], { exhaustedIds = new Set() } = {}) {
  if (typeof document === 'undefined') return;
  for (const host of document.querySelectorAll('[data-connection-map]')) {
    const map = host.querySelector('.ob-linkmap');
    const stack = map?.querySelector('.ob-node-stack');
    if (!map || !stack) continue;
    for (let i = 0; i < providers.length; i++) {
      const p = providers[i];
      if (!p?.id) continue;
      let el = stack.querySelector(`[data-agent-node="${p.id}"]`);
      if (!el) {
        const preset = AGENTS[p.id];
        el = makeAgentNode(
          preset
            ? { id: p.id, ...preset }
            : { id: p.id, name: p.name || p.id, tip: p.detail || p.name || p.id, accent: accentFor(p.id, i) },
          i,
        );
        stack.append(el);
      }
      const ready = Boolean(p.connected && p.chatReady !== false);
      const exhausted = exhaustedIds.has(p.id);
      el.classList.toggle('is-ready', ready);
      el.classList.toggle('is-exhausted', exhausted);
      const dot = el.querySelector('.status-dot');
      if (dot) dot.className = `status-dot sm${ready && !exhausted ? ' active' : ''}`;
      const detail = el.querySelector('.check-detail');
      if (detail) {
        detail.textContent = !p.installed
          ? 'Not installed'
          : exhausted
            ? 'Out of usage'
            : ready
              ? p.models?.length
                ? `${p.models.length} model${p.models.length === 1 ? '' : 's'} ready`
                : 'Connected'
              : 'Not signed in';
      }
    }
    requestAnimationFrame(() => layoutConnectionBus(map));
  }
}

function draw(host) {
  const list = agentsFor(host.dataset.agents);
  const app = node('is-app', 'Where you chat, review and approve');
  app.append(image('mascot-pixel.png'), h('b', '', 'Intelli-Link'), h('small', '', 'This app'));

  const hub = node('is-hub', 'Runs on this PC only: 127.0.0.1, with a fresh token each launch', 'runtime');
  const ring = h('span', 'ob-hub-ring');
  ring.append(icon('i-display'), h('span', 'status-dot sm'));
  hub.append(ring, h('b', '', 'Local service'), h('small', 'check-detail', 'Checking…'));

  const stack = h('div', 'ob-node-stack');
  list.forEach((agent, index) => {
    stack.append(makeAgentNode(agent, index));
  });

  const foot = h('p', 'ob-linkmap-foot');
  foot.append(icon('i-shield'), 'Stays on this computer · nothing is sent anywhere but your agents');

  const busSvg = svgEl('svg', { class: 'ob-bus-svg', 'aria-hidden': 'true' });
  const gap = h('div', 'ob-bus-gap');

  const map = h('div', 'ob-linkmap is-3d');
  map.setAttribute('aria-hidden', 'true');
  map.append(busSvg, app, wire('runtime', 'prompt', 'reply'), hub, gap, stack, foot);
  host.replaceChildren(map);

  let raf = 0;
  const relayout = () => {
    if (raf || document.hidden || !map.offsetParent) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      layoutConnectionBus(map);
    });
  };
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(relayout);
    ro.observe(map);
    ro.observe(stack);
  }
  window.addEventListener('resize', relayout, { passive: true });
  relayout();
}

if (typeof document !== 'undefined') {
  for (const host of document.querySelectorAll('[data-connection-map]')) draw(host);
  document.addEventListener('visibilitychange', () => {
    for (const map of document.querySelectorAll('.ob-linkmap.is-3d')) {
      const svg = map.querySelector('.ob-bus-svg');
      if (!svg) continue;
      try {
        if (document.hidden || !map.offsetParent) svg.pauseAnimations?.();
        else layoutConnectionBus(map);
      } catch {
        /* ignore */
      }
    }
  });
}
