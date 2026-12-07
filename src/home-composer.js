// Home composer (Figma v2 "Home" 22:594 / 30:3737): + menu, folder chip,
// model chip, mic and send. A message starts a new chat in the chosen folder;
// "Continue a session…" in the + menu targets an existing session instead.

import { folderLabel } from './terminal-view.js';

// What sending the Home composer does, from its current choices.
export function homeSendPlan({ text, targetId, folder, connected }) {
  const message = String(text || '').trim();
  if (!message) return { action: 'focus' };
  if (targetId) return connected ? { action: 'continue', threadId: targetId, text: message } : { action: 'connect' };
  if (folder) return { action: 'new-chat', folder, text: message };
  return { action: 'choose-folder', text: message };
}

// Model menu rows grouped by provider label, in catalog order.
export function modelMenuGroups(models, selectedId, groupOf) {
  const groups = new Map();
  for (const model of models || []) {
    const label = groupOf(model);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push({ id: model.id, name: model.displayName || model.id, selected: model.id === selectedId });
  }
  return [...groups].map(([label, items]) => ({ label, items }));
}

export function folderChipLabel(folder) {
  return folder ? folderLabel(folder) : 'Choose folder';
}
