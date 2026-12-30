// Choosing one of several values. All of these share one list: it opens in the
// popup layer while the focus stays on the control, which is the pattern that
// screen readers know as a combobox.
import { h, render } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { closePopup, isPopupOf, openPopup, syncPopup } from '../core/popup.js';
import { icon } from './icons.js';

// An option is { id, label, hint }, a pair [id, label] or a plain value.
const asOption = (option) => {
  const { id, label = id, ...rest } = Array.isArray(option) ? { id: option[0], label: option[1] } : typeof option === 'object' ? option : { id: option };
  return { ...rest, id: String(id ?? ''), label: String(label) };
};
const optionBody = (option, chosen) => [
  h('span', { class: 'grow' }, option.label, option.hint && h('span', { class: 'hint' }, option.hint)),
  chosen !== undefined && h('span', { class: 'mark' }, chosen && icon('check', { w: 14 })),
];

let made = 0;
let open = null;
export const listOf = (anchor) => (open && isPopupOf(anchor) ? open : null);

// Shows `options` for `anchor` and reports the one that is picked. The caller keeps
// the keyboard and drives the list with move, to, pick and show.
export function openList(anchor, { label, value, onpick, body = optionBody, head, foot, className = '', ...popup }) {
  forgetTyped();
  const id = `list-${++made}`;
  const panel = document.createElement('div');
  panel.id = id;
  panel.className = className;
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', label);
  // The control keeps the focus, and with it the caret.
  panel.addEventListener('mousedown', (event) => event.preventDefault());
  const list = {
    options: [], at: -1,
    show(options, at = -1) { list.options = options; list.at = at; list.paint(); syncPopup(); list.reveal(); },
    to(at) { if (!list.options.length) return; list.at = Math.max(0, Math.min(at, list.options.length - 1)); list.paint(); list.reveal(); },
    move(by) { const n = list.options.length; list.to(list.at < 0 ? (by > 0 ? 0 : n - 1) : (list.at + by + n) % n); },
    pick(at = list.at) { const option = list.options[at]; closePopup(); if (option) onpick(option.id, option); },
    // By hand: scrollIntoView would also scroll the dialog behind the list.
    reveal() {
      const el = document.getElementById(`${id}-${list.at}`);
      if (!el) return;
      panel.scrollTop = Math.min(list.at ? el.offsetTop - 5 : 0, Math.max(panel.scrollTop, el.offsetTop + el.offsetHeight + 5 - panel.clientHeight));
    },
    paint() {
      render([head && head(), list.options.map((option, i) => [
        option.group && option.group !== (list.options[i - 1] || {}).group && h('div', { key: `group-${i}`, class: 'popup-title', role: 'presentation' }, option.group),
        h('div', { key: `${i} ${option.id}`, id: `${id}-${i}`, class: `popup-item ${i === list.at ? 'active' : ''}`, role: 'option', 'data-value': option.id, 'aria-selected': String(option.id === value), onclick: () => list.pick(i) }, body(option, value === undefined ? undefined : option.id === value)),
      ]), foot && foot()], panel);
      if (list.at < 0) anchor.removeAttribute('aria-activedescendant'); else anchor.setAttribute('aria-activedescendant', `${id}-${list.at}`);
    },
  };
  openPopup(anchor, panel, { ...popup, onClose: () => { open = null; anchor.removeAttribute('aria-activedescendant'); anchor.removeAttribute('aria-controls'); if (popup.onClose) popup.onClose(); } });
  anchor.setAttribute('aria-controls', id);
  open = list;
  return list;
}

// Typing jumps to the option that starts with what was typed.
let typed = '';
let typedAt = 0;
export const forgetTyped = () => { typed = ''; };
export function typeahead(key, labels, at) {
  const now = Date.now();
  if (now - typedAt > 700) typed = '';
  typedAt = now;
  typed += key.toLowerCase();
  // The same letter again goes to the next one that starts with it.
  const text = [...typed].every((c) => c === typed[0]) ? typed[0] : typed;
  const from = text.length === 1 ? at + 1 : Math.max(at, 0);
  for (let i = 0; i < labels.length; i++) { const next = (from + i) % labels.length; if (labels[next].toLowerCase().startsWith(text)) return next; }
  return -1;
}
export const isTyping = (event) => event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && (event.key !== ' ' || (typed !== '' && Date.now() - typedAt < 700));

const STEP = { ArrowDown: 1, ArrowUp: -1 };
// Keys that work on any open list. True when the key was used.
export function listKeys(event, list) {
  const last = list.options.length - 1;
  if (STEP[event.key]) list.move(STEP[event.key]);
  else if (event.key === 'PageDown') list.to(list.at + 10);
  else if (event.key === 'PageUp') list.to(list.at - 10);
  else if (event.key === 'Enter' && list.at >= 0) list.pick();
  else if (event.key === 'End' || event.key === 'Home') list.to(event.key === 'Home' ? 0 : last);
  else return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

// select(value, options, onpick, { 'aria-label', fit }). `fit` keeps it as wide as
// its longest option instead of filling the row.
export function select(value, options, onpick, { fit = false, ...props } = {}) {
  const list = options.map(asOption);
  const at = list.findIndex((option) => option.id === String(value ?? ''));
  const show = (anchor) => {
    anchor.focus();
    openList(anchor, { label: anchor.getAttribute('aria-label') || (anchor.labels[0] || anchor).textContent, value: String(value ?? ''), onpick: (id) => { if (id !== String(value ?? '')) onpick(id); } }).show(list, Math.max(at, 0));
  };
  const onkeydown = (event) => {
    const anchor = event.currentTarget;
    const shown = listOf(anchor);
    if (isTyping(event)) {
      if (!shown) show(anchor);
      const next = typeahead(event.key, list.map((option) => option.label), listOf(anchor).at);
      if (next >= 0) listOf(anchor).to(next);
    } else if (!shown) {
      if (![' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      show(anchor);
    } else if (event.key === ' ') shown.pick();
    else if (event.key === 'Tab') { shown.pick(); return; }
    else { listKeys(event, shown); return; }
    event.preventDefault();
    event.stopPropagation();
  };
  return (own = {}) => h('button', {
    type: 'button', role: 'combobox', class: `input select ${fit ? 'fit' : ''}`, 'data-value': String(value ?? ''), 'aria-haspopup': 'listbox', 'aria-expanded': 'false', ...own, ...props,
    onclick: (event) => { if (listOf(event.currentTarget)) closePopup(); else show(event.currentTarget); },
    onkeydown, onkeyup: (event) => { if (event.key === ' ') event.preventDefault(); }, onblur: (event) => { if (listOf(event.currentTarget)) closePopup(); },
  }, h('span', { class: 'select-text', 'data-longest': fit ? list.reduce((long, option) => (option.label.length > long.length ? option.label : long), '') : undefined }, at < 0 ? '' : list[at].label), icon('chevDown', { w: 14 }));
}

// A text field with suggestions: any text is fine, and some is one key away.
export function suggest(value, oninput, suggestions, { mono = false, ...props } = {}) {
  const list = suggestions.map(asOption);
  const matching = (text) => { const words = text.trim().toLowerCase(); const found = list.filter((option) => option.label.toLowerCase().includes(words)); return found.length === 1 && found[0].id === text ? [] : found; };
  const show = (anchor, options) => {
    if (!options.length) { if (listOf(anchor)) closePopup(); return; }
    const shown = listOf(anchor) || openList(anchor, { label: t('Suggestions'), onpick: (id) => { oninput(id); anchor.focus(); } });
    shown.show(options);
  };
  return (own = {}) => h('div', { class: 'suggest' },
    h('input', {
      type: 'text', class: `input ${mono ? 'mono' : ''}`, role: 'combobox', autocomplete: 'off', spellcheck: 'false', 'aria-autocomplete': 'list', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', value, ...own, ...props,
      oninput: (event) => { oninput(event.target.value); show(event.currentTarget, matching(event.target.value)); },
      onkeydown: (event) => {
        const anchor = event.currentTarget;
        const shown = listOf(anchor);
        if (shown && event.key !== 'Home' && event.key !== 'End') listKeys(event, shown);
        else if (STEP[event.key] && list.length) { event.preventDefault(); show(anchor, list); listOf(anchor).move(STEP[event.key]); }
      },
      onblur: (event) => { if (listOf(event.currentTarget)) closePopup(); },
    }),
    list.length > 0 && h('button', {
      type: 'button', class: 'suggest-toggle', tabindex: '-1', 'aria-label': t('Show suggestions'), onmousedown: (event) => event.preventDefault(),
      onclick: (event) => { const anchor = event.currentTarget.previousElementSibling; anchor.focus(); if (listOf(anchor)) closePopup(); else show(anchor, list); },
    }, icon('chevDown', { w: 14 })));
}
