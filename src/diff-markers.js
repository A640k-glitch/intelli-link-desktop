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
  let inHunk = false;
  let deleted = 0;
  let previous = '';
  rows.forEach((text, index) => {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) {
      inHunk = true;
      newLine = Math.max(1, Number(hunk[1]));
      previous = '';
      return;
    }
    if (!inHunk) return;
    if (text.startsWith('\\')) return;
    const kind = isRemoved(text) ? 'remove' : isAdded(text) ? 'add' : '';
    const isContext = text.startsWith(' ');
    if (!kind && !isContext) {
      inHunk = false;
      previous = '';
      return;
    }
    const line = merged ? newLine : index + 1;
    const row = merged ? newLine + deleted : line;
    const at = Math.min(1, Math.max(0, (row - 1) / total));
    if (kind && kind === previous) markers[markers.length - 1].count++;
    else if (kind) markers.push({ kind, line, count: 1, at });
    previous = kind;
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
// line and kind to `scrollToLine`, and when `positionFor` is provided, dots
// track real wrapped line positions across panel resizes.
export function mountChangeMarkers(host, markers, scrollToLine, { merged = false, positionFor } = {}) {
  const previous = host.querySelector('.diff-markers');
  previous?._cleanup?.();
  previous?.remove();
  if (!markers.length) return;
  const strip = document.createElement('div');
  strip.className = 'diff-markers';
  strip.setAttribute('aria-label', 'Changes in this file');
  const dots = [];
  for (const marker of markers) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `diff-marker is-${marker.kind}`;
    dot.style.top = `${(marker.at * 100).toFixed(3)}%`;
    const label = markerLabel(marker, { merged });
    dot.dataset.tip = label;
    dot.setAttribute('aria-label', label);
    dot.addEventListener('click', () => scrollToLine(marker.line, { kind: marker.kind, merged }));
    strip.append(dot);
    dots.push({ dot, marker });
  }
  host.append(strip);
  if (typeof positionFor === 'function') {
    let raf = 0;
    const place = () => {
      raf = 0;
      if (!strip.isConnected) return;
      const stripHeight = strip.clientHeight || host.clientHeight || 0;
      const minGap = stripHeight > 0 ? Math.min(8, stripHeight / Math.max(dots.length + 1, 1)) : 0;
      let lastPx = -Infinity;
      for (const { dot, marker } of dots) {
        const fraction = positionFor({ line: marker.line, kind: marker.kind, merged });
        const raw = Number.isFinite(fraction) ? Math.min(0.99, Math.max(0.01, fraction)) : marker.at;
        if (stripHeight > 0 && minGap > 0) {
          const px = Math.max(2, Math.min(stripHeight - 8, Math.max(raw * stripHeight, lastPx + minGap)));
          lastPx = px;
          dot.style.top = `${Math.round(px)}px`;
        } else {
          dot.style.top = `${(raw * 100).toFixed(3)}%`;
        }
      }
    };
    const schedule = () => {
      if (!raf && strip.isConnected) raf = requestAnimationFrame(place);
    };
    schedule();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(host);
    strip._cleanup = () => {
      if (raf) cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }
}
