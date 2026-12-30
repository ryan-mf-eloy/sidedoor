// What `title` says, shown by ourselves: at once where it is asked for with a click or a
// tap, after a moment under the mouse, and for whoever comes by with the keyboard. The
// attribute stays, so everything that reads the page still finds it.
import { placePopup } from './popup.js';

const AFTER = 350;
let shown = null; // { el, box }
let timer = null;
let held = null; // the title is taken off while ours is there, or the browser shows its own too

const giveBack = () => { if (held && !held.el.hasAttribute('title')) held.el.setAttribute('title', held.text); if (held && held.described) held.el.removeAttribute('aria-describedby'); held = null; };
export function hideTip() { clearTimeout(timer); if (shown) { shown.box.remove(); shown = null; } giveBack(); }
function showTip(el, text) {
  hideTip();
  if (!el.isConnected || !text) return;
  // While the title is off, the box says it to those who hear the page.
  held = { el, text, described: text !== el.getAttribute('aria-label') && !el.hasAttribute('aria-describedby') };
  el.removeAttribute('title');
  if (held.described) el.setAttribute('aria-describedby', 'tooltip');
  const box = document.createElement('div');
  box.className = 'tooltip';
  box.setAttribute('popover', 'manual');
  box.id = 'tooltip';
  box.setAttribute('role', 'tooltip');
  box.textContent = text;
  document.body.append(box);
  if (box.showPopover) box.showPopover();
  const rect = el.getBoundingClientRect();
  const size = { width: box.offsetWidth, height: box.offsetHeight };
  // Centred on what it is about, unless the edge of the window is in the way.
  const middle = { ...rect.toJSON(), left: rect.left + rect.width / 2 - size.width / 2, right: rect.left + rect.width / 2 + size.width / 2 };
  const at = placePopup(middle, size, { width: innerWidth, height: innerHeight });
  Object.assign(box.style, { left: `${at.left}px`, top: `${at.top}px` });
  shown = { el, box };
}
const titled = (target) => (target && target.closest ? target.closest('[title]') : null);
export function startTips(root = document) {
  root.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'touch') return;
    if (shown && shown.el.contains(event.target)) return;
    const el = titled(event.target);
    if (held && held.el === el) return;
    const soon = !!shown;
    hideTip();
    if (el) { const text = el.getAttribute('title'); timer = setTimeout(() => showTip(el, text), soon ? 60 : AFTER); }
  });
  root.addEventListener('focusin', (event) => { const el = event.target; if (el.matches && el.matches(':is(button, a)[title]:focus-visible')) { hideTip(); const text = el.getAttribute('title'); timer = setTimeout(() => showTip(el, text), AFTER); } });
  root.addEventListener('focusout', hideTip);
  root.addEventListener('pointerout', (event) => { const over = event.relatedTarget; if (shown && over && shown.el.contains(over)) return; if (!over || !titled(over)) hideTip(); });
  root.addEventListener('pointerdown', (event) => { if (!(event.target.closest && event.target.closest('.tip'))) hideTip(); }, true);
  root.addEventListener('keydown', hideTip, true);
  root.addEventListener('scroll', hideTip, true);
  root.addEventListener('dragstart', hideTip, true);
  // A sign that is only there to explain answers at once, also to a finger.
  root.addEventListener('click', (event) => { const el = event.target.closest && event.target.closest('.tip'); if (!el) return; event.preventDefault(); event.stopPropagation(); const open = shown && shown.el === el; const text = open ? null : el.getAttribute('title') || (held && held.el === el ? held.text : ''); hideTip(); if (text) showTip(el, text); }, true);
}
