import test from 'node:test';
import assert from 'node:assert/strict';
import { guideSteps } from './guide-steps.js';

const providers = [
  { id: 'codex', name: 'ChatGPT / Codex', chatReady: true },
  { id: 'claude', name: 'Claude Code', connected: true },
  { id: 'opencode', name: 'OpenCode', connected: false },
];

test('a fresh install has five steps to do, two minutes each', () => {
  const guide = guideSteps({});
  assert.deepEqual(guide.steps.map(step => step.id), ['agent', 'folder', 'theme', 'voice', 'feedback']);
  assert.equal(guide.done, 0);
  assert.equal(guide.total, 5);
  assert.equal(guide.left, 'About 10 minutes left');
  assert.ok(guide.steps.every(step => !step.done && step.action));
});

test('done steps say what is set; pending ones say what to do', () => {
  const guide = guideSteps({ providers, folder: 'C:\\work\\intelli-link-desktop', theme: 'white', themeChosen: true });
  const [agent, folder, theme, voice] = guide.steps;
  assert.equal(agent.done, true);
  assert.equal(agent.detail, 'ChatGPT / Codex and Claude Code are connected.');
  assert.equal(folder.detail, 'intelli-link-desktop is your default folder.');
  assert.equal(theme.detail, 'Chalk is on. You can switch any time in Settings.');
  assert.equal(voice.done, false);
  assert.equal(voice.action.label, 'Set up');
  assert.equal(guide.done, 3);
  assert.equal(guide.left, 'About 4 minutes left');
});

test('one connected agent reads in the singular; all done says so', () => {
  const guide = guideSteps({ providers: providers.slice(0, 1), folder: 'D:\\', theme: 'pitch-black', themeChosen: true, voiceReady: true, feedbackSent: true });
  assert.equal(guide.steps[0].detail, 'ChatGPT / Codex is connected.');
  assert.equal(guide.steps[2].detail, 'Ink is on. You can switch any time in Settings.');
  assert.equal(guide.done, 5);
  assert.equal(guide.left, 'All set');
});
