// render() replaces the whole tree. These helpers carry over what the browser
// keeps on the old nodes: focus, caret, half-typed text and scroll offsets.
const CONTROLS = 'input,textarea,select,button,a[href],[tabindex]';
const SCROLLERS = 'main,[style*="overflow"]';
// Distance from the end that still counts as following the live tail.
const TAIL_PX = 32;

function signature(el) {
  return [el.tagName, el.id, el.getAttribute('type'), el.getAttribute('placeholder'), el.getAttribute('title')].join('|');
}
const peers = (root, el) => [...root.querySelectorAll(CONTROLS)].filter((other) => signature(other) === signature(el));

function captureFocus(root) {
  const el = root.ownerDocument.activeElement;
  if (!el || !root.contains(el) || !el.matches(CONTROLS)) return null;
  const typed = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';
  const saved = { el, key: signature(el), index: peers(root, el).indexOf(el), typed, value: el.value, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft };
  if (typed) { try { saved.range = [el.selectionStart, el.selectionEnd, el.selectionDirection]; } catch { /* not a text control */ } }
  return saved;
}

function captureScroll(root) {
  const seen = new Map();
  return [...root.querySelectorAll(SCROLLERS)].map((el) => {
    const key = el.id || el.getAttribute('style') || el.tagName;
    const nth = seen.get(key) || 0;
    seen.set(key, nth + 1);
    const top = el.scrollTop;
    return { id: `${key}#${nth}`, el, top, left: el.scrollLeft, tail: el.id === 'feed-scroll' && el.scrollHeight - el.clientHeight - top <= TAIL_PX };
  });
}

export function captureViewState(root) { return { focus: captureFocus(root), scroll: captureScroll(root) }; }

export function restoreViewState(root, saved) {
  const offsets = new Map(saved.scroll.filter((item) => item.top || item.left || item.tail).map((item) => [item.id, item]));
  if (offsets.size) {
    for (const { id, el } of captureScroll(root)) {
      const old = offsets.get(id);
      if (!old) continue;
      el.scrollTop = old.tail ? el.scrollHeight : old.top;
      el.scrollLeft = old.left;
    }
  }
  const focus = saved.focus;
  if (!focus) return;
  const next = [...root.querySelectorAll(CONTROLS)].filter((el) => signature(el) === focus.key)[focus.index];
  if (!next) return;
  if (focus.typed && next.value !== focus.value) next.value = focus.value;
  next.focus({ preventScroll: true });
  if (focus.range && focus.range[0] != null) { try { next.setSelectionRange(...focus.range); } catch { /* not a text control */ } }
  next.scrollTop = focus.scrollTop;
  next.scrollLeft = focus.scrollLeft;
}
