// Carrying something over the page to a place that takes it, with a mouse, a pen or a
// finger. A finger holds still for a moment first: moving at once is scrolling.
//
// Places are marked with `data-land`. While one is under the pointer it says so in
// `data-drop`: with the side that `sideOf` gives it, and nothing else on the page moves.
const HOLD = 320;
const FAR = 6;

// event: the pointerdown. what: { label, icon (an element, optional), root: the element
// it leaves, sideOf(place, x, y) → side or null when it cannot go there, drop(place, side) }
export function carry(event, { label, picture = null, root, sideOf, drop }) {
  if (event.button || !event.isPrimary) return;
  const touch = event.pointerType === 'touch';
  const start = { x: event.clientX, y: event.clientY };
  let ghost = null;
  let place = null;
  let side = null;
  let at = start;
  let frame = null;

  const mark = (next, nextSide) => {
    if (place && place !== next) delete place.dataset.drop;
    place = next; side = nextSide;
    if (place) place.dataset.drop = side;
    if (ghost) ghost.dataset.side = side || '';
  };
  const look = () => {
    const under = document.elementFromPoint(at.x, at.y);
    const found = under && under.closest('[data-land]');
    const to = found && !root.contains(found) ? sideOf(found, at.x, at.y) : null;
    mark(to ? found : null, to);
  };
  const begin = () => {
    ghost = document.createElement('div');
    ghost.className = 'carried';
    ghost.setAttribute('aria-hidden', 'true');
    if (picture) ghost.append(picture.cloneNode(true));
    ghost.append(label);
    document.body.append(ghost);
    document.documentElement.classList.add('carrying');
    root.classList.add('lifted');
    frame = requestAnimationFrame(scroll);
    show();
  };
  const show = () => { ghost.style.transform = `translate(${at.x + 12}px, ${at.y + 10}px)`; look(); };
  // Near the edge of what scrolls, it scrolls.
  function scroll() {
    for (let box = root.parentElement; box; box = box.parentElement) {
      const page = box === document.documentElement;
      if (!page && !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
      const { top, bottom } = page ? { top: 0, bottom: innerHeight } : box.getBoundingClientRect();
      const by = at.y < Math.max(0, top) + 48 ? -9 : at.y > Math.min(innerHeight, bottom) - 48 ? 9 : 0;
      const before = box.scrollTop;
      if (by) box.scrollTop += by;
      if (box.scrollTop !== before) { look(); break; }
    }
    // Sideways what lies under the pointer, for lanes that are out of sight.
    const under = document.elementFromPoint(at.x, at.y);
    for (let box = under; box && box !== document.body; box = box.parentElement) {
      if (box.scrollWidth <= box.clientWidth || !/auto|scroll/.test(getComputedStyle(box).overflowX)) continue;
      const { left, right } = box.getBoundingClientRect();
      const by = at.x < left + 40 ? -8 : at.x > right - 40 ? 8 : 0;
      const before = box.scrollLeft;
      if (by) box.scrollLeft += by;
      if (box.scrollLeft !== before) { look(); break; }
    }
    frame = requestAnimationFrame(scroll);
  }
  const timer = touch ? setTimeout(begin, HOLD) : null;
  const move = (next) => {
    if (next.pointerId !== event.pointerId) return;
    at = { x: next.clientX, y: next.clientY };
    if (!ghost) {
      if (Math.hypot(at.x - start.x, at.y - start.y) < FAR) return;
      if (touch) { end(); return; }
      begin();
    }
    next.preventDefault();
    show();
  };
  const up = (next) => {
    if (next.pointerId !== event.pointerId) return;
    const [to, on] = [place, side];
    const carried = !!ghost;
    end();
    if (!carried) return;
    // The click that ends it is not meant for what lies below.
    const swallow = (click) => { click.preventDefault(); click.stopPropagation(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    if (to) drop(to, on);
  };
  const cancel = () => end();
  const key = (pressed) => { if (pressed.key === 'Escape' && ghost) { pressed.preventDefault(); pressed.stopPropagation(); end(); } };
  const still = (touched) => { if (ghost) touched.preventDefault(); };
  const listeners = [[window, 'pointermove', move], [window, 'pointerup', up], [window, 'pointercancel', cancel], [window, 'blur', (left) => { if (left.target === window) end(); }], [window, 'keydown', key], [window, 'contextmenu', still], [window, 'touchmove', still]];
  function end() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    mark(null, null);
    if (ghost) ghost.remove();
    ghost = null;
    root.classList.remove('lifted');
    document.documentElement.classList.remove('carrying');
    for (const [target, type, run] of listeners) target.removeEventListener(type, run, true);
  }
  for (const [target, type, run] of listeners) target.addEventListener(type, run, { capture: true, passive: false });
}
