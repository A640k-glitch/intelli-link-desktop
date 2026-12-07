// Limits for Workspace Zoom and Text size. Zoom shrinks the CSS viewport and
// text size enlarges type on top of it; past these limits the layout runs out
// of room (Settings and dialogs stop fitting the window).

// Zoom × text size never goes past this.
export const MAX_COMBINED_SCALE = 1.4;
// The app needs at least this much CSS space after zooming.
export const MIN_LAYOUT_WIDTH = 1100;
export const MIN_LAYOUT_HEIGHT = 700;

// width/height: the window's inner size at 100% zoom.
export function fitUiScale({ zoom, font, width, height, zooms, fonts }) {
  const fontSteps = [...fonts].sort((a, b) => a - b);
  const roomZoom = Math.min(width / MIN_LAYOUT_WIDTH, height / MIN_LAYOUT_HEIGHT) * 100;
  // Zoom may sit between presets (Ctrl+wheel, pinch) in 5% steps, within the presets' range.
  // Zooming in is what runs out of room, so 100% and below are always allowed.
  const lowest = Math.min(...zooms), highest = Math.max(100, Math.min(Math.max(...zooms), roomZoom));
  const fittedZoom = Math.max(lowest, Math.floor(Math.min(Number(zoom) || 100, highest) / 5) * 5);
  const roomFont = (MAX_COMBINED_SCALE / (fittedZoom / 100)) * 100;
  const fittedFont = fontSteps.filter(step => step <= font && step <= roomFont + 1e-9).pop() ?? fontSteps[0];
  return { zoom: fittedZoom, font: fittedFont, limited: fittedZoom !== zoom || fittedFont !== font };
}
