// A small dismissible callout with an arrow pointing at a control, for
// one-time hints. rect is the control's box in the same pixels as the page
// (app.js passes its zoom-aware rect); viewportWidth is the page width.

let current = null;

const LEAVE_MS = 170;

export function hideCallout({ instant = false } = {}) {
  if (!current) return;
  const { element, onKey, timer } = current;
  clearTimeout(timer);
  document.removeEventListener('keydown', onKey, true);
  current = null;
  if (instant || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    element.remove();
    return;
  }
  element.classList.add('is-leaving');
  setTimeout(() => element.remove(), LEAVE_MS);
}

export function showCallout({
  rect,
  viewportWidth,
  text,
  actionLabel,
  onAction,
  host = document.body,
  lifetimeMs = 12000,
}) {
  hideCallout({ instant: true });
  const element = document.createElement('div');
  element.className = 'hint-callout';
  element.setAttribute('role', 'status');
  element.innerHTML =
    '<span class="hint-callout-text"></span><button type="button" class="hint-callout-action"></button><button type="button" class="hint-callout-close" aria-label="Dismiss">×</button>';
  element.querySelector('.hint-callout-text').textContent = text;
  const action = element.querySelector('.hint-callout-action');
  action.textContent = actionLabel;
  action.addEventListener('click', () => {
    hideCallout();
    onAction?.();
  });
  element.querySelector('.hint-callout-close').addEventListener('click', hideCallout);
  element.style.top = `${rect.bottom + 10}px`;
  element.style.right = `${Math.max(8, viewportWidth - rect.right - 6)}px`;
  element.style.setProperty('--arrow-right', `${Math.max(8, rect.width / 2 + 1)}px`);
  host.append(element);
  const onKey = (event) => {
    if (event.key === 'Escape') hideCallout();
  };
  document.addEventListener('keydown', onKey, true);
  current = { element, onKey, timer: setTimeout(hideCallout, lifetimeMs) };
  return element;
}
