// Guide checklist (Figma v2 "Guide" 25:2436 / 30:6696): five setup steps,
// each done or pending from the app's real state.

import { folderLabel } from './terminal-view.js';

const THEME_NAMES = { white: 'Chalk', obsidian: 'Graphite', 'pitch-black': 'Ink' };
const MINUTES_PER_STEP = 2;

const joinNames = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

export function guideSteps({ providers = [], folder = '', theme = 'obsidian', themeChosen = false, voiceReady = false, feedbackSent = false } = {}) {
  const connected = providers.filter(provider => provider.chatReady || provider.connected).map(provider => provider.name || provider.id);
  const themeName = THEME_NAMES[theme] || 'Graphite';
  const steps = [
    {
      id: 'agent', title: 'Connect an agent', done: connected.length > 0,
      detail: connected.length ? `${joinNames(connected)} ${connected.length > 1 ? 'are' : 'is'} connected.` : 'Sign in to Claude Code, Codex or OpenCode.',
      action: { label: 'Connect', href: '#settings/providers' },
    },
    {
      id: 'folder', title: 'Choose a folder', done: Boolean(folder),
      detail: folder ? `${folderLabel(folder)} is your default folder.` : 'Pick the project your agents work in.',
      action: { label: 'Choose', command: 'choose-folder' },
    },
    {
      id: 'theme', title: 'Pick a theme', done: Boolean(themeChosen),
      detail: themeChosen ? `${themeName} is on. You can switch any time in Settings.` : 'Chalk, Graphite or Ink.',
      action: { label: 'Choose', href: '#settings/appearance' },
    },
    {
      id: 'voice', title: 'Set up voice', done: Boolean(voiceReady),
      detail: voiceReady ? 'Voice is ready. Hold to talk from the composer.' : 'Talk to your agents with push-to-talk.',
      action: { label: 'Set up', href: '#voice' },
    },
    {
      id: 'feedback', title: 'Send feedback', done: Boolean(feedbackSent),
      detail: feedbackSent ? 'Thanks. Send more any time.' : 'Tell us what to build next.',
      action: { label: 'Open', href: '#feedback' },
    },
  ];
  const done = steps.filter(step => step.done).length;
  const remaining = steps.length - done;
  return { steps, done, total: steps.length, left: remaining ? `About ${remaining * MINUTES_PER_STEP} minutes left` : 'All set' };
}
