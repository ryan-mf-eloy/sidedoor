// Whether long lines are wrapped or scrolled sideways. One choice for every text on
// screen: styles.css reads it from the root element.
const KEY = 'sidegate.wrap';
export const wraps = () => document.documentElement.dataset.wrap !== 'off';
export function setWraps(on) {
  if (on) delete document.documentElement.dataset.wrap; else document.documentElement.dataset.wrap = 'off';
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* storage is blocked: the choice lasts until reload */ }
  // The editors draw their own buttons.
  for (const el of document.querySelectorAll('.wrap-toggle')) el.setAttribute('aria-pressed', String(on));
}
