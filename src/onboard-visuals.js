// Onboarding visuals for "This computer" and "Agent account". Status dots in
// both are live: app.js fills every [data-check] host as the checks finish.
// The agent preview plays a short chat with each provider and loops through
// them. One timer, ticking only while the preview is on screen and the
// window is shown, hover or not; reduced motion shows each chat whole.
import { AGENT_CHATS, nextBeat } from './agent-preview-script.js';

const BEAT_MS = 1600;
const HOLD_MS = 2600;

function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function logo(chat) {
  if (String(chat.logo || '').startsWith('#')) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ic ob-agent-logo');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', chat.logo);
    svg.append(use);
    return svg;
  }
  const img = h('img', 'ob-agent-logo');
  img.src = chat.logo;
  img.alt = '';
  return img;
}

function mountAgentPreview(preview) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tabs = [...preview.querySelectorAll('[data-agent]')];
  const thread = preview.querySelector('[data-agent-thread]');
  for (const tab of tabs) {
    const chat = AGENT_CHATS.find((item) => item.id === tab.dataset.agent);
    if (chat) tab.prepend(logo(chat));
  }
  let beat = { agent: 0, shown: still ? AGENT_CHATS[0].messages.length : 1 };
  let timer = 0;
  let visible = false;

  function render(fresh) {
    const chat = AGENT_CHATS[beat.agent];
    tabs.forEach((tab) => {
      const on = tab.dataset.agent === chat.id;
      tab.classList.toggle('is-on', on);
      tab.setAttribute('aria-pressed', String(on));
    });
    const messages = chat.messages.slice(0, beat.shown).map((message, n) => {
      const row = h('div', `ob-agent-msg is-${message.from}`);
      if (message.from === 'agent') row.append(logo(chat));
      row.append(h('span', '', message.text));
      if (fresh && n === beat.shown - 1) row.classList.add('is-new');
      return row;
    });
    thread.replaceChildren(...messages);
  }

  function schedule() {
    clearTimeout(timer);
    if (still || !visible || document.hidden || !preview.isConnected) return;
    const last = beat.shown === AGENT_CHATS[beat.agent].messages.length;
    timer = setTimeout(
      () => {
        beat = nextBeat(beat);
        render(true);
        schedule();
      },
      last ? HOLD_MS : BEAT_MS,
    );
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const agent = AGENT_CHATS.findIndex((item) => item.id === tab.dataset.agent);
      if (agent < 0) return;
      beat = { agent, shown: still ? AGENT_CHATS[agent].messages.length : 1 };
      render(true);
      schedule();
    });
  }
  document.addEventListener('visibilitychange', schedule);
  new IntersectionObserver((entries) => {
    visible = entries.some((entry) => entry.isIntersecting);
    schedule();
  }).observe(preview);
  render(false);
}

for (const preview of document.querySelectorAll('[data-agent-preview]')) mountAgentPreview(preview);
