// Where to scroll a list so a row that just opened or closed is in view. `top` and `height` are the row's final
// size, in the scroller's own coordinates; the result is the scrollTop to glide to.
export function revealTarget({ top, height, viewTop, viewHeight, pad = 8 }) {
  const bottom = top + height;
  if (top - pad >= viewTop && bottom + pad <= viewTop + viewHeight) return viewTop;
  if (height + pad * 2 > viewHeight || top < viewTop) return Math.max(0, top - pad);
  return Math.max(0, bottom + pad - viewHeight);
}

// Ease the scroller to `target` over `ms`, re-reading the clamp every frame so it keeps up with a row that is
// still growing. Any wheel or touch from the user stops it.
export function glideScroll(el, target, ms = 380) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.scrollTop = target;
    return;
  }
  const from = el.scrollTop;
  const began = performance.now();
  let stopped = false;
  const stop = () => {
    stopped = true;
  };
  el.addEventListener('wheel', stop, { once: true, passive: true });
  el.addEventListener('touchstart', stop, { once: true, passive: true });
  const step = (now) => {
    if (stopped) return;
    const progress = Math.min(1, (now - began) / ms);
    el.scrollTop = from + (target - from) * (1 - (1 - progress) ** 3);
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Command output as shown: no blank lines before it (PowerShell prints several) and no trailing whitespace.
export function tidyOutput(text) {
  return String(text ?? '')
    .replace(/^(?:[ \t]*\r?\n)+/, '')
    .trimEnd();
}
