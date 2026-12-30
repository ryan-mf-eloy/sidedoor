// Where the caret of a textarea is on screen. Browsers do not say, so a short-lived
// invisible copy of the field is measured, including soft wraps and scrolling.
const COPIED = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontVariantLigatures', 'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent', 'lineHeight',
  'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'whiteSpace', 'wordBreak', 'overflowWrap', 'tabSize',
];
export function caretRect(control) {
  const box = control.getBoundingClientRect();
  const styles = getComputedStyle(control);
  const height = Math.max(16, parseFloat(styles.lineHeight) || parseFloat(styles.fontSize) * 1.6 || 20);
  const mirror = document.createElement('div');
  for (const name of COPIED) mirror.style[name] = styles[name];
  Object.assign(mirror.style, {
    position: 'fixed', left: `${box.left - control.scrollLeft}px`, top: `${box.top - control.scrollTop}px`, width: `${control.clientWidth}px`, height: 'auto',
    boxSizing: 'border-box', border: '0', overflow: 'visible', visibility: 'hidden', pointerEvents: 'none', zIndex: '-1',
  });
  mirror.textContent = control.value.slice(0, control.selectionStart || 0);
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  Object.assign(marker.style, { display: 'inline-block', width: '2px', height: `${height}px`, verticalAlign: 'top' });
  mirror.append(marker);
  // Inside the same dialog, so that both are laid out in the same place.
  (control.closest('dialog') || document.body).append(mirror);
  const { left, top } = marker.getBoundingClientRect();
  mirror.remove();
  // Scrolled out of the field, the caret is not visible: stay at its edge.
  const y = Math.max(box.top, Math.min(top, box.bottom - height));
  const x = Math.max(box.left, Math.min(left, box.right));
  return { left: x, top: y, right: x + 2, bottom: y + height, width: 2, height };
}
