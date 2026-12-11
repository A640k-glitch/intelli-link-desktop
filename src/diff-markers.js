// Change markers: a compact strip of dots along the right edge of a diff, one
// per run of added or removed lines, placed where that run sits in the file so
// a long diff can be jumped through without scrolling by hand.

// `lines` is the editor's line count. A patch view shows the patch itself; a
// merged view shows the new file with deleted lines drawn above where they were.
export function changeMarkers(diff = '', { lines, merged = false }) {
  const markers = [];
  const rows = diff.split(/\r?\n/);
  const total = merged ? lines + rows.filter(isRemoved).length : lines;
  if (!total) return markers;
  let newLine = 0;
  let deleted = 0;
  let previous = '';
  rows.forEach((text, index) => {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) {
      newLine = Number(hunk[1]);
      previous = '';
      return;
    }
    const kind = isRemoved(text) ? 'remove' : isAdded(text) ? 'add' : '';
    const line = merged ? newLine : index + 1;
    const row = merged ? newLine + deleted : line;
    if (kind && kind === previous) markers[markers.length - 1].count++;
    else if (kind) markers.push({ kind, line, count: 1, at: (row - 1) / total });
    previous = kind;
    if (!newLine) return;
    if (kind === 'remove') deleted++;
    else newLine++;
  });
  return markers;
}

// A short hover label: how many lines and where. In a merged view removed lines
// have no number of their own; they sit just above `line`.
export function markerLabel({ kind, line, count }, { merged = false } = {}) {
  const sign = kind === 'add' ? '+' : '\u2212';
  if (kind === 'remove' && merged) return `${sign}${count} \u00b7 above line ${line}`;
  const where = count > 1 ? `lines ${line}\u2013${line + count - 1}` : `line ${line}`;
  return `${sign}${count} \u00b7 ${where}`;
}

function isAdded(text) {
  return text.startsWith('+') && !text.startsWith('+++ ');
}

function isRemoved(text) {
  return text.startsWith('-') && !text.startsWith('--- ');
}

// Draw the strip inside `host` (the editor slot). Clicking a dot hands its
// line to `scrollToLine`.
export function mountChangeMarkers(host, markers, scrollToLine, { merged = false } = {}) {
  host.querySelector('.diff-markers')?.remove();
  if (!markers.length) return;
  const strip = document.createElement('div');
  strip.className = 'diff-markers';
  strip.setAttribute('aria-label', 'Changes in this file');
  for (const marker of markers) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `diff-marker is-${marker.kind}`;
    dot.style.top = `${(marker.at * 100).toFixed(3)}%`;
    const label = markerLabel(marker, { merged });
    dot.dataset.tip = label;
    dot.setAttribute('aria-label', label);
    dot.addEventListener('click', () => scrollToLine(marker.line));
    strip.append(dot);
  }
  host.append(strip);
}
