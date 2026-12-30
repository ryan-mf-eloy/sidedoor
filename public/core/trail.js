// Where one came from. Follows the history of the browser: each entry knows its place
// in the trail, so that "Back" here, the button of the browser and a gesture agree, and
// a screen that is returned to is where it was left.
import { state } from './store.js';

const KEY = 'sidegate.trail';
const LIMIT = 60;
let trail = [];
let at = -1;
try { const kept = JSON.parse(sessionStorage.getItem(KEY)); if (kept && Array.isArray(kept.trail)) ({ trail, at } = kept); } catch { /* storage is blocked: the trail starts here */ }

// Tabs and filters of a screen are the same place.
export const placeOf = ({ name, params }) => [name, params.kind, params.id, params.request, params.a, params.b, params.test, params.run, params.workflow].filter(Boolean).join('/');
const SCROLLERS = ['main', 'feed', 'canvas-side'];
const known = () => (Number.isInteger(history.state && history.state.at) ? history.state.at : null);
const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify({ at, trail: trail.slice(0, at + 20) })); } catch { /* the trail lasts until reload */ } };

// Before a screen is left.
export function leave() {
  if (!trail[at]) return;
  trail[at].scroll = Object.fromEntries(SCROLLERS.map((id) => [id, document.getElementById(id)]).filter(([, el]) => el && el.scrollTop).map(([id, el]) => [id, el.scrollTop]));
}
// After an address changed: a new entry, or one that was there before. Says whether it is a return.
export function arrive(route) {
  const back = known();
  const place = placeOf(route);
  if (back !== null && trail[back] && trail[back].place === place) { at = back; trail[at].hash = location.hash; save(); return true; }
  at = back ?? at + 1;
  if (at > LIMIT * 4) { trail = trail.slice(at - LIMIT); at = trail.length; }
  trail.length = Math.min(trail.length, at);
  trail[at] = { hash: location.hash, place, title: '' };
  history.replaceState({ at }, '', location.hash || '#/');
  save();
  return false;
}
// The address of this entry changed without a new one: a filter, a tab, a selection.
export function readdress(hash) {
  history.replaceState(history.state, '', hash);
  if (trail[at]) { trail[at].hash = hash; save(); }
}
// Only for the screen that is drawn: at first, and while one loads, that is another.
export function entitle(title) { if (trail[at] && title && trail[at].title !== title && trail[at].place === placeOf(state.route)) { trail[at].title = title; save(); } }
export function restoreScroll() {
  for (const [id, top] of Object.entries((trail[at] && trail[at].scroll) || {})) { const el = document.getElementById(id); if (el) el.scrollTop = top; }
}
// The place before this one: { steps, hash, title }, or null.
export function cameFrom() {
  const here = placeOf(state.route);
  for (let i = at - 1; i >= 0; i--) if (trail[i] && trail[i].place !== here && trail[i].title) return { steps: at - i, hash: trail[i].hash, title: trail[i].title };
  return null;
}
// How a screen was left the last time: with its filters, its tab and what was selected.
export function lastHashOf(route, fits = () => true) {
  const place = placeOf(route);
  for (let i = Math.min(at, trail.length - 1); i >= 0; i--) if (trail[i] && trail[i].place === place && fits(trail[i].hash)) return trail[i].hash;
  return null;
}
export const distance = (hash) => { const back = known(); return back === null || !trail[back] || trail[back].hash !== hash ? null : back - at; };
