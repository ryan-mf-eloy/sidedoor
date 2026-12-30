// The one layer for what opens over the page: menus, lists to choose from and
// template variables. It is shown in the browser's top layer, so no part of the
// page can cover or cut it, whatever its stacking or scrolling.
//
// One popup is open at a time. It follows its anchor, and closes with Escape, with
// a click elsewhere, or when the anchor goes away.
const MARGIN = 8;
const GAP = 6;
let current = null;

// Under the anchor when it fits there, else on the side with more room. `align`
// is the edge to share with the anchor; the other one is used when the popup would
// leave `region`, the part of the page the anchor belongs to.
export function placePopup(anchor, size, viewport, { align = 'start', region = null, maxHeight = 320 } = {}) {
  const below = Math.max(0, viewport.height - anchor.bottom - GAP - MARGIN);
  const above = Math.max(0, anchor.top - GAP - MARGIN);
  const wanted = Math.min(size.height, maxHeight);
  const down = below >= wanted || below >= above;
  const limit = Math.min(maxHeight, down ? below : above);
  const height = Math.min(wanted, limit);
  const from = Math.max(MARGIN, region ? region.left : 0);
  const to = Math.min(viewport.width - MARGIN, region ? region.right : Infinity);
  const edges = [anchor.left, anchor.right - size.width];
  if (align === 'end') edges.reverse();
  const left = edges.find((x) => x >= from && x + size.width <= to) ?? anchor.left;
  return {
    direction: down ? 'down' : 'up', maxHeight: limit,
    top: down ? anchor.bottom + GAP : anchor.top - GAP - height,
    left: Math.max(MARGIN, Math.min(left, viewport.width - MARGIN - size.width)),
  };
}

function place() {
  const { anchor, panel, options } = current;
  const rect = options.rect ? options.rect() : anchor.getBoundingClientRect();
  if (!anchor.isConnected || rect.bottom < 0 || rect.top > innerHeight) { closePopup(); return; }
  if (!options.width) panel.style.minWidth = `${Math.min(rect.width, innerWidth - 2 * MARGIN)}px`;
  const region = anchor.closest('main, dialog');
  const at = placePopup(rect, { width: panel.offsetWidth, height: panel.scrollHeight + panel.offsetHeight - panel.clientHeight }, { width: innerWidth, height: innerHeight }, { ...options, region: region && region.getBoundingClientRect() });
  Object.assign(panel.style, { left: `${at.left}px`, top: `${at.top}px`, maxHeight: `${at.maxHeight}px` });
  panel.dataset.direction = at.direction;
}

const inside = (target) => current.panel.contains(target) || [current.anchor, ...(current.options.owners || [])].some((el) => el.contains(target) || (target.closest('label') || {}).control === el);
const onPointer = (event) => { if (!inside(event.target)) closePopup(); };
const onKey = (event) => {
  if (event.key !== 'Escape') return;
  // Only the popup closes, not the dialog it may be in.
  event.preventDefault();
  event.stopPropagation();
  closePopup(true);
};
const listeners = () => [[window, 'resize', place], [window, 'scroll', place], [document, 'pointerdown', onPointer], [document, 'keydown', onKey]];

// options: align, maxHeight, width (else at least as wide as the anchor), rect()
// for an anchor smaller than its element, owners that may be clicked, onClose.
export function openPopup(anchor, panel, options = {}) {
  closePopup();
  current = { anchor, panel, options };
  panel.classList.add('popup');
  panel.setAttribute('popover', 'manual');
  if (options.width) panel.style.width = `${options.width}px`;
  // Outside a modal dialog everything is inert.
  (anchor.closest('dialog') || document.body).append(panel);
  if (panel.showPopover) panel.showPopover();
  if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'true');
  for (const [target, type, run] of listeners()) target.addEventListener(type, run, true);
  place();
}
export function closePopup(refocus = false) {
  if (!current) return;
  const { anchor, panel, options } = current;
  current = null;
  for (const [target, type, run] of listeners()) target.removeEventListener(type, run, true);
  panel.remove();
  if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'false');
  if (options.onClose) options.onClose();
  if (refocus && anchor.isConnected) anchor.focus();
}
export const isPopupOf = (anchor) => !!current && current.anchor === anchor;
// After the page or the content of the popup has changed.
export function syncPopup() { if (current) place(); }
