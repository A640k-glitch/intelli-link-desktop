// Copies of a piece of the page that can live beside the original.
//
// A docked chat reuses the main chat's composer and usage markup. Ids must stay
// unique, so every id in the copy gets a prefix and keeps its old name as
// data-ref (find it with [data-ref="chat-input"]). Attributes that point at an
// id in the copy (popovertarget, for, aria-*) follow it; ones that point
// outside the copy, such as shared icons, are left alone.

const REFERENCES = ['popovertarget', 'for', 'aria-controls', 'aria-describedby', 'aria-labelledby', 'list'];

export function scopeIds(html, prefix) {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]));
  const scope = id => (ids.has(id) ? `${prefix}-${id}` : id);
  let scoped = html.replace(/\sid="([^"]+)"/g, (_, id) => ` id="${scope(id)}" data-ref="${id}"`);
  for (const name of REFERENCES) {
    scoped = scoped.replace(new RegExp(`(\\s${name}=")([^"]*)"`, 'g'),
      (_, start, value) => `${start}${value.split(/\s+/).map(scope).join(' ')}"`);
  }
  return scoped;
}
