// Code to read, and code to edit with template variables.
import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { state, update } from '../core/store.js';
import { codeStatus, escCode, highlightCode } from '../code-format.js';
import { setWraps, wraps } from '../core/wrap.js';
import { button, copyButton, input, textarea } from './controls.js';
import { attachTemplateAssist } from './template-picker.js';

const DISPLAY_LIMIT = 50_000;
const cache = new Map();
function presentation(source, language, templates) {
  const key = `${language}|${templates ? 1 : 0}|${source}`;
  let found = cache.get(key);
  if (!found) {
    const status = codeStatus(source, language);
    found = { html: highlightCode(status.formatted, status.language, { format: false, templates }), lines: status.formatted.split('\n').length };
    cache.set(key, found);
    if (cache.size > 24) cache.delete(cache.keys().next().value);
  }
  return found;
}
// ---------------- the frame around a text ----------------
export const wrapButton = () => button(t('Wrap'), () => { setWraps(!wraps()); update(); }, { small: true, kind: 'ghost wrap-toggle', icon: 'wrap', 'aria-pressed': String(wraps()), title: t('Wrap long lines, or scroll sideways') });
// Every text that may be long has the same frame: it scrolls inside, its lines wrap or
// not, it can be shown at its full height, and it can be copied. `left` is what else can
// be chosen about it.
export function reader(content, { id, copy = null, left = null, long = false, lines = true }) {
  const key = `tall-${id}`;
  return h('div', { key: `reader-${id}`, class: `reader ${state.busy[key] ? 'tall' : ''}` },
    h('div', { class: 'reader-bar' }, h('div', { class: 'row wrap grow' }, left),
      lines && wrapButton(),
      long && button(t('Full height'), () => { state.busy[key] = !state.busy[key]; update(); }, { small: true, kind: 'ghost', icon: 'tall', 'aria-pressed': String(!!state.busy[key]), title: t('Show all of it without scrolling inside') }),
      copy !== null && copyButton(copy, `copy-${id}`, { kind: 'ghost' })),
    content);
}
// Read-only code. Captured content is literal: templates are only highlighted
// in configuration, with `templates: true`.
export function code(value, { language = 'auto', templates = false, short = false, id = 'code', raw = false, left = null, copy = true, label = t('Code') } = {}) {
  const source = value == null ? '' : String(value);
  const open = state.busy[`full-${id}`];
  const clipped = source.length > DISPLAY_LIMIT && !open;
  const shown = clipped ? source.slice(0, DISPLAY_LIMIT) : source;
  const plain = clipped || raw || source.length > 1_000_000;
  const view = plain ? { html: escCode(shown), lines: clipped ? 999 : shown.split('\n', 999).length } : presentation(shown, language, templates);
  // One short line needs no more than a way to copy it.
  const single = view.lines === 1 && shown.length < 90;
  return h('div', { class: 'stack tight' },
    reader(h('pre', { class: `code ${short ? 'short' : ''}`, html: view.html, tabindex: '0', 'aria-label': label }), { id, left, copy: copy ? source : null, lines: !single, long: view.lines > (short ? 10 : 24) || shown.length > (short ? 1200 : 4000) }),
    clipped && h('div', { class: 'row small' }, h('span', { class: 'muted' }, t('Showing the first 50 KB, unformatted.')), h('button', { class: 'link', type: 'button', onclick: () => { state.busy[`full-${id}`] = true; update(); } }, t('Show all'))));
}
// A field for a text that may be long, with the same choice about its lines.
export const longText = (value, oninput, props = {}) => textarea(value, oninput, { mono: true, ...props, frame: (field) => h('div', { class: 'long-text' }, field, h('div', { class: 'editor-foot' }, h('span', { class: 'grow' }), wrapButton())) });
// The editor is a custom element that owns its textarea; only its value is ours.
export function codeEditor(value, oninput, { language = 'json', rows = 6, label = t('Code'), suggestions = null, onready = null, key } = {}) {
  return h('sd-json-editor', {
    key, language, rows, label, value: value == null ? '' : value,
    oninput: (event) => { if (event.target.tagName === 'TEXTAREA') oninput(event.target.value, event.currentTarget); },
    mount: (el) => {
      if (onready) onready(el);
      if (!suggestions || !suggestions.length) return;
      el.templateSuggestions = suggestions;
      attachTemplateAssist(el.getInputElement(), suggestions, { anchor: el, trigger: el.templateButton, inline: true });
    },
  });
}
let translated = {};
export function templateSuggestions(context) {
  const source = (state.templates[context] && state.templates[context].suggestions) || [];
  if (!translated[context] || translated[context].source !== source) {
    const list = source.map((item) => ({ ...item, label: t(item.label), description: t(item.description), group: t(item.group), ...(item.dynamicLabel ? { dynamicLabel: t(item.dynamicLabel), dynamicKind: t(item.dynamicKind) } : {}) }));
    translated = { ...translated, [context]: { source, list } };
  }
  return translated[context].list;
}
export function templateInput(value, oninput, suggestions, props = {}) {
  return input(value, oninput, { mono: true, ...props, mount: (el) => attachTemplateAssist(el, suggestions, { anchor: el }) });
}
