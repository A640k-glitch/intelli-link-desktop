// Settings dialog sections (Figma "Settings", node 28:2728): seven nav
// entries, each showing one or more of the existing panes. Older links
// (#settings/providers and so on) still work: they open the section that now
// holds that pane.

export const SETTINGS_SECTIONS = [
  { id: 'general', label: 'General', icon: 'settings', sub: 'The local service and the folders your agents read from.', panes: ['connection', 'library'] },
  { id: 'appearance', label: 'Appearance', icon: 'display', sub: 'Make Intelli-Link look the way you like.', panes: ['appearance'] },
  { id: 'agents', label: 'Agents', icon: 'link', sub: 'Accounts your agents sign in with, and the instructions they follow.', panes: ['providers', 'instructions'] },
  { id: 'voice', label: 'Voice', icon: 'mic', sub: 'Wake word, dictation and spoken replies.', panes: ['voice'] },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'key', sub: 'Keys that work anywhere in Intelli-Link.', panes: ['shortcuts'] },
  { id: 'privacy', label: 'Privacy', icon: 'shield', sub: 'What agents may do on this PC, and the data kept here.', panes: ['permissions', 'data'] },
  { id: 'about', label: 'About', icon: 'info', sub: 'Version and edition.', panes: ['about'] },
];

const ALIASES = { companion: 'providers' };

export function settingsSection(name = '') {
  const key = ALIASES[name] || name;
  const bySection = SETTINGS_SECTIONS.find(section => section.id === key);
  if (bySection) return { id: bySection.id, pane: bySection.panes[0] };
  const byPane = SETTINGS_SECTIONS.find(section => section.panes.includes(key));
  if (byPane) return { id: byPane.id, pane: key };
  return { id: SETTINGS_SECTIONS[0].id, pane: SETTINGS_SECTIONS[0].panes[0] };
}

// "Match system" follows Windows: dark mode → Graphite, light → Chalk.
export function systemTheme(prefersDark) {
  return prefersDark ? 'glass' : 'white';
}

export const TEXT_SIZES = { S: 90, M: 100, L: 115 };

export function textSizeChoice(scale) {
  const value = Number(scale) || TEXT_SIZES.M;
  return Object.entries(TEXT_SIZES).reduce((best, [key, size]) =>
    Math.abs(size - value) < Math.abs(TEXT_SIZES[best] - value) ? key : best, 'M');
}
