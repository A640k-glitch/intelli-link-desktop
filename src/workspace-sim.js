// A small, live mock of the workspace (chat, run status, changed files, diff
// with change dots, test output) that plays a made-up run. Shown
// on the Agent runs page.
//
// Low power on purpose: plain DOM built once, one timer that ticks every
// 1.5 s, CSS transitions for the motion, no canvas and no animation loop. It
// pauses off screen and in a hidden window (hovering does not stop it), and
// holds still when the system asks for reduced motion.
import { changeMarkers, markerLabel } from './diff-markers.js';
import { FRAMES, firstFrameOf, nextFrame, PLAN, PROMPT, patchOf, SIM_FILES, STEPS } from './workspace-sim-script.js';

const TICK_MS = 1500;
const HOLD_LAST_MS = 3200;

function h(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function build(root) {
  root.classList.add('wsim');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Example of an agent run in the workspace');

  const top = h('div', 'wsim-top');
  const steps = h('div', 'wsim-steps');
  const chips = STEPS.map((step) => {
    const chip = h('button', 'wsim-chip', step.label);
    chip.type = 'button';
    chip.dataset.simStep = step.id;
    steps.append(chip);
    return chip;
  });
  const play = h('button', 'wsim-play');
  play.type = 'button';
  top.append(steps, play);

  const chat = h('div', 'wsim-chat');
  const ask = h('div', 'wsim-bubble', PROMPT);
  const agent = h('div', 'wsim-agent');
  const run = h('div', 'wsim-run');
  const runDot = h('i', 'wsim-dot');
  const runText = h('span', '', 'Running');
  run.append(runDot, runText);
  const plan = PLAN.map((text) => h('p', 'wsim-line', text));
  agent.append(run, ...plan);
  const composer = h('div', 'wsim-composer');
  const typed = h('span', 'wsim-typed', PROMPT);
  composer.append(typed);
  chat.append(ask, agent, composer);

  const pane = h('div', 'wsim-pane');
  const list = h('div', 'wsim-files');
  const rows = SIM_FILES.map((file, index) => {
    const row = h('button', 'wsim-file');
    row.type = 'button';
    row.dataset.index = String(index);
    row.append(h('b', `wsim-badge is-${file.state}`, file.state), h('span', '', file.name));
    list.append(row);
    return row;
  });
  const diff = h('div', 'wsim-diff');
  const code = h('div', 'wsim-code');
  const dots = h('div', 'wsim-dots');
  diff.append(code, dots);
  const term = h('div', 'wsim-term');
  pane.append(list, diff, term);

  const body = h('div', 'wsim-body');
  body.append(chat, pane);
  root.replaceChildren(top, body);
  return { chips, play, ask, agent, run, runText, plan, composer, rows, code, dots, term };
}

function drawDiff(ui, file) {
  ui.code.replaceChildren(
    ...file.lines.map(([mark, text]) => {
      const kind = mark === '+' ? ' is-add' : mark === '-' ? ' is-remove' : '';
      return h('div', `wsim-code-line${kind}`, `${mark} ${text}`);
    }),
  );
  // The patch has a hunk header first, so body line n is patch line n + 1.
  const markers = changeMarkers(patchOf(file), { lines: file.lines.length + 1 });
  ui.dots.replaceChildren(
    ...markers.map((marker) => {
      const dot = h('span', `wsim-mark is-${marker.kind}`);
      const line = marker.line - 1;
      dot.style.top = `${((line - 1) / file.lines.length) * 100}%`;
      dot.dataset.tip = markerLabel({ ...marker, line });
      return dot;
    }),
  );
}

export function mountWorkspaceSim(root) {
  const ui = build(root);
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let index = still.matches ? FRAMES.length - 1 : 0;
  let picked = -1;
  let paused = still.matches;
  let visible = false;
  let timer = 0;

  function render() {
    const frame = FRAMES[index];
    root.dataset.simStep = frame.step;
    for (const chip of ui.chips) chip.classList.toggle('is-on', chip.dataset.simStep === frame.step);
    ui.play.textContent = paused ? 'Play' : 'Pause';
    ui.play.setAttribute('aria-pressed', String(!paused));
    ui.composer.classList.toggle('is-typing', !frame.sent);
    ui.composer.classList.toggle('is-empty', frame.sent);
    ui.ask.classList.toggle('is-in', frame.sent);
    ui.agent.classList.toggle('is-in', frame.lines > 0);
    ui.plan.forEach((line, n) => {
      line.classList.toggle('is-in', n < frame.lines);
    });
    const done = frame.step === 'review';
    ui.run.classList.toggle('is-done', done);
    ui.runText.textContent = done ? 'Done · ready to review' : 'Running';
    ui.rows.forEach((row, n) => {
      row.classList.toggle('is-in', n < frame.files);
      row.classList.toggle('is-on', n === shownFile(frame));
    });
    const shown = shownFile(frame);
    if (shown >= 0) drawDiff(ui, SIM_FILES[shown]);
    else {
      ui.code.replaceChildren();
      ui.dots.replaceChildren();
    }
    ui.term.textContent =
      frame.test === 'running' ? '$ npm test  …' : frame.test === 'passed' ? '$ npm test  ✓ 42 passed' : '';
    ui.term.classList.toggle('is-in', Boolean(frame.test));
    ui.term.classList.toggle('is-pass', frame.test === 'passed');
  }

  // The file the person picked, if it is on screen yet; otherwise the newest.
  function shownFile(frame) {
    return picked >= 0 && picked < frame.files ? picked : frame.files - 1;
  }

  function schedule() {
    clearTimeout(timer);
    timer = 0;
    if (paused || !visible || document.hidden || !root.isConnected) return;
    timer = setTimeout(
      () => {
        index = nextFrame(index);
        if (index === 0) picked = -1;
        render();
        schedule();
      },
      index === FRAMES.length - 1 ? HOLD_LAST_MS : TICK_MS,
    );
  }

  for (const chip of ui.chips) {
    chip.addEventListener('click', () => {
      index = firstFrameOf(chip.dataset.simStep);
      // Edit and later read best with every file in place.
      if (chip.dataset.simStep !== 'edit') picked = -1;
      render();
      schedule();
    });
  }
  ui.play.addEventListener('click', () => {
    paused = !paused;
    render();
    schedule();
  });
  for (const row of ui.rows) {
    row.addEventListener('click', () => {
      picked = Number(row.dataset.index);
      render();
    });
  }
  document.addEventListener('visibilitychange', schedule);
  new IntersectionObserver((entries) => {
    visible = entries.some((entry) => entry.isIntersecting);
    schedule();
  }).observe(root);

  render();
}

for (const root of document.querySelectorAll('[data-workspace-sim]')) mountWorkspaceSim(root);
