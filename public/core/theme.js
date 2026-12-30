const KEY = 'sidedoor.theme';
export function theme() { return document.documentElement.dataset.theme || 'system'; }
export function setTheme(value) {
  if (value === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
  try { localStorage.setItem(KEY, value); } catch { /* storage is blocked: the choice lasts until reload */ }
}
