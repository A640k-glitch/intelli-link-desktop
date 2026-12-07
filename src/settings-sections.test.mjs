import test from 'node:test';
import assert from 'node:assert/strict';
import { settingsSection, SETTINGS_SECTIONS, systemTheme, textSizeChoice, TEXT_SIZES } from './settings-sections.js';

test('Figma settings nav: seven sections in order', () => {
  assert.deepEqual(SETTINGS_SECTIONS.map(s => s.id), ['general', 'appearance', 'agents', 'voice', 'shortcuts', 'privacy', 'about']);
});

test('old links land on the section that now holds that pane', () => {
  assert.deepEqual(settingsSection('providers'), { id: 'agents', pane: 'providers' });
  assert.deepEqual(settingsSection('instructions'), { id: 'agents', pane: 'instructions' });
  assert.deepEqual(settingsSection('connection'), { id: 'general', pane: 'connection' });
  assert.deepEqual(settingsSection('library'), { id: 'general', pane: 'library' });
  assert.deepEqual(settingsSection('permissions'), { id: 'privacy', pane: 'permissions' });
  assert.deepEqual(settingsSection('data'), { id: 'privacy', pane: 'data' });
  assert.deepEqual(settingsSection('companion'), { id: 'agents', pane: 'providers' });
});

test('a section id opens its first pane; unknown opens General', () => {
  assert.deepEqual(settingsSection('appearance'), { id: 'appearance', pane: 'appearance' });
  assert.deepEqual(settingsSection('agents'), { id: 'agents', pane: 'providers' });
  assert.deepEqual(settingsSection('shortcuts'), { id: 'shortcuts', pane: 'shortcuts' });
  assert.deepEqual(settingsSection(''), { id: 'general', pane: 'connection' });
  assert.deepEqual(settingsSection('nope'), { id: 'general', pane: 'connection' });
});

test('each section lists the panes it shows', () => {
  const agents = SETTINGS_SECTIONS.find(s => s.id === 'agents');
  assert.deepEqual(agents.panes, ['providers', 'instructions']);
});

test('match system picks Graphite in dark mode, Chalk in light', () => {
  assert.equal(systemTheme(true), 'glass');
  assert.equal(systemTheme(false), 'white');
});

test('text size S/M/L picks the nearest stored scale', () => {
  assert.deepEqual(TEXT_SIZES, { S: 90, M: 100, L: 115 });
  assert.equal(textSizeChoice(100), 'M');
  assert.equal(textSizeChoice(75), 'S');
  assert.equal(textSizeChoice(110), 'L');
  assert.equal(textSizeChoice(140), 'L');
  assert.equal(textSizeChoice(undefined), 'M');
});
