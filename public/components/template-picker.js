// Autocomplete for template variables in plain inputs and code editors. It works
// on real DOM nodes because it follows the caret of whatever field it is given.
import { activeTemplateAt, contextualTemplateSuggestions, insertTemplateSuggestion } from '../template-assist.js';
import { t } from '../core/i18n.js';

// ---- DOM builder ----
function h(tag, props, ...children) {
  const e = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'style') e.setAttribute('style', v);
      else if (k === 'class' || k === 'className') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'value') e.value = v;
      else if (k === 'ref' && typeof v === 'function') v(e);
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
  }
  add(e, children);
  return e;
}
function add(e, children) {
  for (const c of children) {
    if (c == null || c === false || c === true) continue;
    if (Array.isArray(c)) { add(e, c); continue; }
    e.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
}


function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

// ---- floating select / popover placement ----
// A fixed layer avoids clipping inside scroll containers and never changes
// document flow. It is shared by selects and richer pickers so all choices
// open toward the side with the usable viewport space.
export function floatingPlacement(rect, viewport, desiredHeight, opts = {}) {
  const margin = opts.margin == null ? 8 : opts.margin;
  const gap = opts.gap == null ? 6 : opts.gap;
  const maxPreferred = opts.maxHeight || 280;
  const desiredWidth = opts.preferredWidth == null ? rect.width || 0 : opts.preferredWidth;
  const minWidth = Math.max(0, Number(opts.minWidth) || 0);
  const width = Math.min(Math.max(minWidth, Number(desiredWidth) || 0), Math.max(0, viewport.width - margin * 2));
  const below = Math.max(0, viewport.height - (rect.bottom || 0) - gap - margin);
  const above = Math.max(0, (rect.top || 0) - gap - margin);
  const direction = below >= Math.min(desiredHeight, maxPreferred) || below >= above ? 'down' : 'up';
  const available = direction === 'down' ? below : above;
  const maxHeight = Math.min(maxPreferred, available);
  const height = Math.min(Math.max(0, desiredHeight), maxHeight);
  const left = Math.max(margin, Math.min(rect.left || 0, viewport.width - margin - width));
  const top = direction === 'down'
    ? Math.min(viewport.height - margin, (rect.bottom || 0) + gap)
    : Math.max(margin, (rect.top || 0) - gap - height);
  return { direction, top, left, width, maxHeight };
}

const floatingClosers = new Set();
export function hasFloatingPanel() { return floatingClosers.size > 0; }
export function closeFloatingPanels() {
  for (const close of [...floatingClosers]) close();
}

function fallbackCaretRect(control) {
  const rect = control && typeof control.getBoundingClientRect === 'function'
    ? control.getBoundingClientRect()
    : { left: 0, top: 0, width: 0, height: 20 };
  const left = Number(rect.left) || 0;
  const top = Number(rect.top) || 0;
  const height = Math.max(16, Number(rect.height) || Number(rect.bottom) - top || 20);
  return { left, top, width: 2, height, right: left + 2, bottom: top + height };
}

function textareaLineHeight(styles) {
  const lineHeight = Number.parseFloat(styles && styles.lineHeight);
  if (Number.isFinite(lineHeight) && lineHeight > 0) return lineHeight;
  const fontSize = Number.parseFloat(styles && styles.fontSize);
  return Number.isFinite(fontSize) && fontSize > 0 ? fontSize * 1.6 : 20;
}

// Textareas do not expose a native caret rectangle. A short-lived invisible
// mirror gives the portal a real viewport anchor without moving the page or
// mutating the editor, including after soft wraps and local scrolling.
export function textareaCaretRect(control) {
  const fallback = fallbackCaretRect(control);
  const doc = control && control.ownerDocument;
  const view = doc && doc.defaultView;
  if (!control || !doc || !doc.body || !view || typeof view.getComputedStyle !== 'function' || typeof doc.createElement !== 'function') return fallback;

  const styles = view.getComputedStyle(control);
  if (!styles) return fallback;
  const mirror = doc.createElement('div');
  const copiedStyles = [
    'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'fontVariantLigatures',
    'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent', 'lineHeight',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'whiteSpace', 'wordBreak', 'overflowWrap', 'tabSize', 'MozTabSize',
  ];
  for (const property of copiedStyles) mirror.style[property] = styles[property];

  const source = String(control.value == null ? '' : control.value);
  const caret = Math.max(0, Math.min(source.length, Number(control.selectionStart) || 0));
  const lineHeight = textareaLineHeight(styles);
  const width = Math.max(1, Number(control.clientWidth) || fallback.width);
  mirror.style.position = 'fixed';
  mirror.style.left = `${fallback.left - (Number(control.scrollLeft) || 0)}px`;
  mirror.style.top = `${fallback.top - (Number(control.scrollTop) || 0)}px`;
  mirror.style.width = `${width}px`;
  mirror.style.height = 'auto';
  mirror.style.minHeight = '0';
  mirror.style.boxSizing = 'border-box';
  mirror.style.border = '0';
  mirror.style.overflow = 'visible';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.zIndex = '-1';
  mirror.textContent = source.slice(0, caret);

  const marker = doc.createElement('span');
  marker.textContent = '\u200b';
  marker.style.display = 'inline-block';
  marker.style.width = '2px';
  marker.style.height = `${lineHeight}px`;
  marker.style.verticalAlign = 'top';
  mirror.appendChild(marker);
  doc.body.appendChild(mirror);
  try {
    const markerRect = marker.getBoundingClientRect();
    const left = Number(markerRect.left);
    const top = Number(markerRect.top);
    if (!Number.isFinite(left) || !Number.isFinite(top)) return fallback;
    const height = Math.max(16, Number(markerRect.height) || lineHeight);
    const width = Math.max(2, Number(markerRect.width) || 2);
    return { left, top, width, height, right: left + width, bottom: top + height };
  } finally {
    mirror.remove();
  }
}

function textareaCaretAnchor(control) {
  return {
    ownerDocument: control.ownerDocument,
    closest: (selector) => control.closest && control.closest(selector),
    getBoundingClientRect: () => textareaCaretRect(control),
  };
}

export function mountFloatingPanel(anchor, panel, opts = {}) {
  const doc = anchor.ownerDocument || document;
  // A modal dialog makes everything outside it inert.
  const root = (anchor.closest && anchor.closest('dialog')) || doc.body;
  const view = doc.defaultView || (typeof window === 'undefined' ? null : window);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    panel.remove();
    backdrop.remove();
    if (view && view.removeEventListener) {
      view.removeEventListener('resize', position);
      view.removeEventListener('scroll', position, true);
      view.removeEventListener('keydown', onKeyDown);
    }
    floatingClosers.delete(close);
    if (opts.onClosed) opts.onClosed();
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (opts.onDismiss) opts.onDismiss(); else close();
    }
  };
  const backdrop = h('div', {
    style: `position:fixed;inset:0;z-index:${opts.zIndex || 80}`,
    onclick: (event) => { event.stopPropagation(); if (opts.onDismiss) opts.onDismiss(); else close(); },
  });
  const position = () => {
    if (closed || !anchor.getBoundingClientRect) return;
    const rect = anchor.getBoundingClientRect();
    const viewport = {
      width: (view && view.innerWidth) || doc.documentElement && doc.documentElement.clientWidth || rect.width,
      height: (view && view.innerHeight) || doc.documentElement && doc.documentElement.clientHeight || rect.bottom,
    };
    const requestedHeight = Math.min(opts.maxHeight || 280, Math.max(panel.scrollHeight || 0, opts.minHeight || 0));
    const placement = floatingPlacement(rect, viewport, requestedHeight, opts);
    panel.style.position = 'fixed';
    panel.style.left = `${placement.left}px`;
    panel.style.top = `${placement.top}px`;
    panel.style.width = `${placement.width}px`;
    panel.style.maxHeight = `${placement.maxHeight}px`;
    panel.setAttribute('data-sd-direction', placement.direction);
  };
  root.appendChild(backdrop);
  root.appendChild(panel);
  floatingClosers.add(close);
  position();
  if (view && view.addEventListener) {
    view.addEventListener('resize', position);
    view.addEventListener('scroll', position, true);
    view.addEventListener('keydown', onKeyDown);
  }
  return { close, position };
}

// ---- template variable assistance ----
// This control updates only the active field. It intentionally does not touch
// application state beyond the normal input event, which keeps the caret and
// the surrounding form stable while a user browses or filters variables.
function templatePanelRow(suggestion, selected, onPick) {
  const row = h('button', {
    type: 'button', role: 'option', 'aria-selected': selected ? 'true' : 'false',
    style: `width:100%;display:flex;align-items:flex-start;gap:10px;padding:8px 9px;border-radius:var(--radius-xs);background:${selected ? 'var(--surface-3)' : 'transparent'};color:var(--text-1);text-align:left;cursor:pointer`,
    onmousedown: (event) => event.preventDefault(),
    onclick: (event) => { event.stopPropagation(); onPick(suggestion); },
  },
  h('span', { style: "min-width:0;flex:1;font-family:'IBM Plex Mono',monospace;font-size:12px;line-height:1.45;color:var(--code-template);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" }, suggestion.token),
  h('span', { style: 'width:42%;min-width:0;font-size:12px;line-height:1.35;color:var(--text-3);overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical' }, suggestion.description || suggestion.label || ''));
  row.addEventListener('mouseenter', () => { if (!selected) row.style.background = 'var(--surface-3)'; });
  row.addEventListener('mouseleave', () => { if (!selected) row.style.background = 'transparent'; });
  return row;
}

function templateDynamicHint(suggestions) {
  const kinds = [...new Set((Array.isArray(suggestions) ? suggestions : [])
    .map((suggestion) => suggestion && suggestion.dynamicKind)
    .filter(Boolean))];
  if (!kinds.length) return '';
  const names = kinds.length === 1 ? kinds[0]
    : kinds.length === 2 ? `${kinds[0]} or ${kinds[1]}`
      : `${kinds.slice(0, -1).join(', ')}, or ${kinds.at(-1)}`;
  return `Type after the final dot to use any ${names} that is not listed.`;
}

// Attaches contextual autocomplete to a native input or textarea. Catalog data
// is supplied by the admin bootstrap, so this helper never invents variables.
export function attachTemplateAssist(control, suggestions, opts = {}) {
  const available = Array.isArray(suggestions) ? suggestions : [];
  if (!control || !available.length) return { open() {}, close() {} };

  const anchor = opts.anchor || control;
  const inline = opts.inline == null ? String(control.tagName || '').toLowerCase() === 'textarea' : !!opts.inline;
  const panelAnchor = inline ? textareaCaretAnchor(control) : anchor;
  const floatingZIndex = 140;
  let panel = null;
  let layer = null;
  let matches = [];
  let selectedIndex = 0;
  let mode = null;

  const setTriggerLayer = (open) => {
    if (!opts.trigger) return;
    opts.trigger.style.position = opts.trigger.style.position || 'relative';
    opts.trigger.style.zIndex = open ? String(floatingZIndex + 2) : '';
  };

  const layerClosed = () => {
    panel = null;
    layer = null;
    matches = [];
    mode = null;
    setTriggerLayer(false);
  };
  const close = () => {
    if (!panel) return;
    const activeLayer = layer;
    panel = null;
    layer = null;
    matches = [];
    mode = null;
    setTriggerLayer(false);
    if (activeLayer) activeLayer.close();
  };
  const apply = (suggestion) => {
    if (!suggestion) return;
    const next = insertTemplateSuggestion(control.value, control.selectionStart, control.selectionEnd, suggestion);
    control.value = next.value;
    try { control.setSelectionRange(next.selectionStart, next.selectionEnd); } catch (_) { /* unsupported input type */ }
    control.dispatchEvent(new Event('input', { bubbles: true }));
    close();
    try { control.focus({ preventScroll: true }); } catch (_) { control.focus(); }
  };
  const renderPanel = (query) => {
    if (!panel) return;
    matches = contextualTemplateSuggestions(available, query);
    selectedIndex = Math.max(0, Math.min(selectedIndex, Math.max(0, matches.length - 1)));
    clear(panel);
    panel.appendChild(h('div', { style: 'display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:7px 8px 8px' },
      h('div', {},
        h('div', { style: 'font-size:11.5px;font-weight:700;color:var(--text-1)' }, t('Variables')),
        h('div', { style: 'margin-top:2px;font-size:12px;line-height:1.35;color:var(--text-3)' }, mode === 'auto'
          ? (inline ? t('Enter to use it, arrows to choose, Esc to close') : `{{${query || ''}`)
          : t('Choose a value to insert'))),
      h('span', { style: "font-family:'IBM Plex Mono',monospace;font-size:11px;color:var(--text-3);white-space:nowrap" }, inline ? '' : 'Ctrl Space')));
    if (!matches.length) {
      panel.appendChild(h('div', { style: 'padding:12px 9px 10px;font-size:11.5px;color:var(--text-3)' }, t('No matching variable')));
    } else {
      let group = null;
      matches.forEach((suggestion, index) => {
        if (suggestion.group !== group) {
          group = suggestion.group;
          panel.appendChild(h('div', { style: 'margin:7px 8px 4px;font-size:11px;font-weight:700;color:var(--text-3)' }, t(group || 'Variables')));
        }
        panel.appendChild(templatePanelRow(suggestion, index === selectedIndex, apply));
      });
    }
    const dynamicHint = templateDynamicHint(available);
    if (dynamicHint) {
      panel.appendChild(h('div', { style: 'margin:8px 8px 4px;padding-top:8px;border-top:1px solid var(--border);font-size:12px;line-height:1.4;color:var(--text-3)' },
        h('span', { style: 'font-weight:700;color:var(--text-3)' }, `${t('Tip')} · `), dynamicHint));
    }
    if (layer) layer.position();
  };
  const open = (nextMode = 'manual', query = '') => {
    if (!panel) {
      closeFloatingPanels();
      mode = nextMode;
      setTriggerLayer(true);
      panel = h('div', { role: 'listbox', 'aria-label': t('Variables'), 'data-sd-template-inline': inline ? 'true' : 'false', style: `z-index:${floatingZIndex + 1};background:var(--surface-2);border-radius:var(--radius-sm);padding:5px;box-shadow:0 18px 42px rgba(0,0,0,.35);animation:sd-in .12s ease;overflow-y:auto;box-sizing:border-box;${inline ? 'border:1px solid var(--border-strong)' : ''}` });
      layer = mountFloatingPanel(panelAnchor, panel, {
        maxHeight: inline ? 260 : 330,
        minHeight: 72,
        preferredWidth: inline ? 340 : undefined,
        minWidth: inline ? 270 : undefined,
        zIndex: floatingZIndex,
        onDismiss: close,
        onClosed: layerClosed,
      });
    } else mode = nextMode;
    renderPanel(query);
  };
  const refreshFromCaret = () => {
    const active = activeTemplateAt(control.value, control.selectionStart);
    if (active) {
      selectedIndex = 0;
      open('auto', active.query);
    } else if (mode === 'auto') close();
  };

  control.addEventListener('input', refreshFromCaret);
  if (inline) {
    const navigationKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
    control.addEventListener('focus', refreshFromCaret);
    control.addEventListener('click', refreshFromCaret);
    control.addEventListener('keyup', (event) => {
      if (!navigationKeys.has(event.key) || (panel && (event.key === 'ArrowUp' || event.key === 'ArrowDown'))) return;
      refreshFromCaret();
    });
    control.addEventListener('scroll', () => { if (layer) layer.position(); });
  }
  control.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.code === 'Space') {
      event.preventDefault();
      selectedIndex = 0;
      open('manual');
      return;
    }
    if (!panel) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!matches.length) return;
      selectedIndex = (selectedIndex + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      const active = activeTemplateAt(control.value, control.selectionStart);
      renderPanel(active ? active.query : '');
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      if (!matches.length) return;
      event.preventDefault();
      apply(matches[selectedIndex]);
    }
  });
  control.addEventListener('blur', () => {
    setTimeout(() => {
      const doc = control.ownerDocument || document;
      if (panel && doc.activeElement !== control) close();
    }, 0);
  });
  if (opts.trigger) opts.trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    selectedIndex = 0;
    if (panel) close(); else open('manual');
  });
  return { open, close };
}

