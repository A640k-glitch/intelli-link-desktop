// The live connection map: Intelli-Link → local service → coding agents.
// Drawn once into every [data-connection-map] host; data-agents names which
// agents it shows. The dots and details are live: app.js fills every
// [data-check] host as the environment checks finish, and the CSS lets
// packets travel a link only once both of its ends are ready.
const AGENTS = {
  codex: { name: 'Codex', tip: 'ChatGPT / Codex CLI', logos: ['vendor/brands/openai.svg'] },
  claude: { name: 'Claude Code', tip: 'Claude Code CLI', logos: ['vendor/brands/claude.svg'] },
  opencode: {
    name: 'OpenCode',
    tip: 'OpenCode server',
    // The app's own OpenCode marks, one per theme (the shipped files carry a white tile).
    logos: ['#i-brand-opencode-dark', '#i-brand-opencode-light'],
  },
};
const DEFAULT_AGENTS = ['codex', 'claude'];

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

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ic');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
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

function draw(host) {
  const app = node('is-app', 'Where you chat, review and approve');
  app.append(image('mascot-pixel.png'), h('b', '', 'Intelli-Link'), h('small', '', 'This app'));

  const hub = node('is-hub', 'Runs on this PC only: 127.0.0.1, with a fresh token each launch', 'runtime');
  const ring = h('span', 'ob-hub-ring');
  ring.append(icon('i-display'), h('span', 'status-dot sm'));
  hub.append(ring, h('b', '', 'Local service'), h('small', 'check-detail', 'Checking…'));

  const stack = h('div', 'ob-node-stack');
  for (const agent of agentsFor(host.dataset.agents)) {
    const item = node('is-agent', agent.tip, agent.id);
    const logos = agent.logos.map((src, n) => {
      const theme = agent.logos.length > 1 ? `is-${n ? 'light' : 'dark'}` : '';
      if (!src.startsWith('#')) return image(src, theme);
      const mark = icon(src.slice(1));
      mark.setAttribute('class', `ic ob-logo ${theme}`);
      return mark;
    });
    item.append(...logos, h('b', '', agent.name), h('span', 'status-dot sm'), h('small', 'check-detail', 'Checking…'));
    stack.append(item);
  }

  const foot = h('p', 'ob-linkmap-foot');
  foot.append(icon('i-shield'), 'Stays on this computer · nothing is sent anywhere but your agents');

  const map = h('div', 'ob-linkmap');
  map.setAttribute('aria-hidden', 'true');
  map.append(app, wire('runtime', 'prompt', 'reply'), hub, wire('agents', 'task', 'diff'), stack, foot);
  host.replaceChildren(map);
}

if (typeof document !== 'undefined') {
  for (const host of document.querySelectorAll('[data-connection-map]')) draw(host);
}
