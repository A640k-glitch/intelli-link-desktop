// The pixel mascot as data: sprites, per-theme palettes and what each frame of
// the idle loop looks like. No DOM or WebGL here; pixel-logo.js draws it.

// K outline · D band · M band lit · H band highlight · G lime glow stripe
// k inner shadow · L lime body · l lime shade · W lime highlight
// E eye · w eye glint · S mouth
export const SPRITES = {
  16: [
    '................',
    '.....KKKKKK.....',
    '...KKDMHHMDKK...',
    '..KDGkkkkkkDDK..',
    '.KDGkllllllkMDK.',
    '.KDkWWLLLLLLlDK.',
    'KDMkLEwLLEwLLlDK',
    'KDDlLEELLEELLlDK',
    'KDDlLLLLLLLLLlDK',
    'KDklLLSLLSLLLlMK',
    'KDklLLLSSLLDMMHK',
    '.KDklLLLDMMHHGK.',
    '.KDDkllDMMHHGDK.',
    '..KDDDMMHHDDDK..',
    '...KMHHDDDDKK...',
    '.....KKKKKK.....',
  ],
  11: [
    '...KKKKK...',
    '.KKDMHMDKK.',
    '.KGlllllDK.',
    'KDlLLLLLlDK',
    'KlLELLLELlK',
    'KlLELLLELlK',
    'KlLLLSLLDMK',
    '.KlLLDMMHK.',
    '.KDDMMHGDK.',
    '..KMHHDKK..',
    '...KKKKK...',
  ],
};

// Front-face depth of each voxel class; every voxel's back face sits at z = -1.
export const DEPTH = { K: 1, D: 1, M: 1, H: 1, G: 1.15, k: 0, L: 0.35, l: 0.3, W: 0.45, E: 0.05, w: 0.05, S: 0.1 };

// Keys match html[data-theme]; glass is the theme with no attribute.
export const THEMES = {
  white: {
    motion: 'bob',
    pal: { K: '#1c1b19', D: '#2e2d2a', M: '#4b4945', H: '#8c8982', G: '#a8e01c', k: '#23221f',
           L: '#bfee2c', l: '#86bb12', W: '#e9ff9c', E: '#1c1b19', w: '#ffffff', S: '#1c1b19' },
  },
  glass: {
    motion: 'sway',
    pal: { K: '#4a4844', D: '#262624', M: '#3c3b37', H: '#9a968d', G: '#d2ff3d', k: '#171716',
           L: '#c8f53a', l: '#8cc21a', W: '#f0ffb0', E: '#131312', w: '#ffffff', S: '#131312' },
  },
  'pitch-black': {
    motion: 'scan',
    pal: { K: '#3d5410', D: '#121212', M: '#222222', H: '#5c5c5c', G: '#dcff45', k: '#0b0b0b',
           L: '#c4f230', l: '#7fb20f', W: '#efffa8', E: '#000000', w: '#ffffff', S: '#000000' },
  },
};

export const LOOP = 4.8;      // seconds; every effect repeats exactly once per loop
const BLINK_AT = 3.95;        // the eyes shut for BLINK_LEN once per loop
const BLINK_LEN = 0.16;

export function themeFromAttr(attr) {
  return Object.hasOwn(THEMES, attr ?? '') ? attr : 'glass';
}

// At titlebar sizes the 16×16 face turns to mush, so it gets its own sprite.
export function gridForSize(cssPx) {
  return cssPx <= 24 ? 11 : 16;
}

const wrap = t => ((t % LOOP) + LOOP) % LOOP;
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const hex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mix = (a, b, k) => hex(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * k));
const scale = (a, k) => hex(rgb(a).map(v => v * k));

/** Colour of every sprite cell at time t (hex string, or null when empty). */
export function frameColors(theme, grid, t, still) {
  const { motion, pal } = THEMES[themeFromAttr(theme)];
  const sprite = SPRITES[grid];
  t = wrap(t);
  const blinking = !still && t > BLINK_AT && t < BLINK_AT + BLINK_LEN;
  const ph = (t / LOOP) * Math.PI * 2;
  const N = sprite.length;
  return sprite.map((row, r) => [...row].map((ch, c) => {
    if (ch === '.') return null;
    if (blinking && (ch === 'E' || ch === 'w')) {
      // The lid comes down: only the lowest row of each eye stays dark.
      const below = (sprite[r + 1] || '')[c];
      ch = below === 'E' || below === 'w' ? 'L' : 'E';
    }
    let col = pal[ch];
    if (still) return col;
    if (motion === 'scan') {
      // A bright scanline walks down the sprite; the glow stripes breathe.
      const d = Math.abs(r - ((t / LOOP) * (N + 6) - 3));
      if (d < 1.5 && 'LlWGKHM'.includes(ch)) col = mix(col, '#f4ffc8', ((1.5 - d) / 1.5) * (ch === 'K' ? 0.8 : 0.45));
      if (ch === 'G') col = scale(col, 0.75 + 0.25 * (0.5 + 0.5 * Math.sin(ph * 2)));
    } else if (motion === 'sway') {
      // Glass sheen: a diagonal highlight crosses the band.
      const d = Math.abs(c + r - ((t / LOOP) * (N * 2 + 8) - 4));
      if (d < 1.2 && 'DMKH'.includes(ch)) col = mix(col, '#d8d4ca', (0.5 * (1.2 - d)) / 1.2);
      if (ch === 'G') col = scale(col, 0.85 + 0.15 * Math.sin(ph * 2));
    } else if (ch === 'G') {
      col = scale(col, 0.88 + 0.12 * Math.sin(ph * 2));
    }
    return col;
  }));
}

/** Whole-sprite motion: y in voxels, rotY in radians. */
export function poseAt(theme, grid, t, still) {
  const pose = { y: 0, rotY: 0 };
  // The 11×11 sprite only blinks: movement at titlebar size reads as jitter.
  if (still || grid !== 16) return pose;
  const s = Math.sin((wrap(t) / LOOP) * Math.PI * 2);
  const { motion } = THEMES[themeFromAttr(theme)];
  if (motion === 'bob') pose.y = s > 0.35 ? 1 : 0; // stepped by one voxel, like a sprite
  if (motion === 'sway') pose.rotY = s * 0.24;
  return pose;
}
