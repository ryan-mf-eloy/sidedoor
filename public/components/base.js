// Building blocks shared by all screens.
import { h } from '../core/vdom.js';
import { t, clock, language } from '../core/i18n.js';
import { closeDialog, copyText, discard, dismissToast, isDirty, keepMine, openDialog, state, update, updateNow } from '../core/store.js';
import { icons } from './icons.js';
import { codeStatus, escCode, highlightCode } from '../code-format.js';
import { attachTemplateAssist } from './template-picker.js';

// Official logos, without a background of their own. The ones that are a single
// colour take the colour of the text, so they stay visible in both themes. The
// name next to a logo is its text.
const ONE_COLOUR = /\/(openai|cline|cursor|devin|zed|goose|mcp)\.svg$/;
const logoMark = (src, size) => (ONE_COLOUR.test(src)
  ? h('span', { class: 'logo mono', 'aria-hidden': 'true', style: `width:${size}px;height:${size}px;-webkit-mask-image:url(${src});mask-image:url(${src})` })
  : h('img', { class: 'logo', src, alt: '', width: size, height: size }));
export function clientLogo(clientId, size = 32) {
  const client = state.agentOptions && state.agentOptions.clients.find((item) => item.id === clientId);
  return logoMark((client && client.logo) || '/logos/mcp.svg', size);
}
export const icon = (name, options = {}) => (name === 'mcp' ? logoMark('/logos/mcp.svg', options.w || 16) : h('span', { html: icons[name]({ w: 16, ...options }), style: 'display:inline-flex', 'aria-hidden': 'true' }));

// button('Save', save, { kind: 'primary', icon: 'check' }). With `label` the
// button shows only its icon and the label becomes its accessible name.
export function button(text, onclick, { kind = '', small = false, icon: name, label, type = 'button', disabled = false, ...rest } = {}) {
  return h('button', { type, class: `btn ${kind} ${small ? 'sm' : ''} ${text ? '' : 'icon'}`, onclick, disabled, 'aria-label': label, title: label, ...rest }, name && icon(name, { w: small ? 14 : 16 }), text);
}
export function linkButton(text, href, { kind = '', small = false, icon: name } = {}) {
  return h('a', { class: `btn ${kind} ${small ? 'sm' : ''}`, href }, name && icon(name), text);
}

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-');

// Labelled control. control(id, describedBy) builds the input itself.
export function field(label, control, { hint, error, id = `f-${slug(label)}` } = {}) {
  const note = hint || error ? `${id}-note` : undefined;
  return h('div', { class: 'field' },
    h('label', { for: id }, label),
    control({ id, 'aria-describedby': note, 'aria-invalid': error ? 'true' : undefined }),
    note && h('div', { id: note, class: error ? 'error' : 'hint', role: error ? 'alert' : undefined }, error ? t(error) : hint));
}
export function input(value, oninput, props = {}) {
  return (own) => h('input', { type: 'text', class: `input ${props.mono ? 'mono' : ''}`, autocomplete: 'off', spellcheck: 'false', value, oninput: (event) => oninput(event.target.value), ...own, ...props, mono: undefined });
}
export function textarea(value, oninput, props = {}) {
  return (own) => h('textarea', { class: `input ${props.mono ? 'mono' : ''}`, value, spellcheck: 'false', oninput: (event) => oninput(event.target.value), ...own, ...props, mono: undefined });
}
// options: [value, label] pairs or plain values.
export function select(value, options, onpick, props = {}) {
  return (own = {}) => h('select', { class: 'input', value, onchange: (event) => onpick(event.target.value), ...own, ...props },
    options.map((option) => { const [id, label] = Array.isArray(option) ? option : [option, option]; return h('option', { value: id, key: id }, label); }));
}
export function toggle(label, on, onclick, { hint, disabled } = {}) {
  const id = `s-${slug(label)}`;
  return h('div', { class: 'setting' },
    h('div', { class: 'grow' }, h('div', { id, class: 'strong' }, label), hint && h('div', { class: 'hint' }, hint)),
    h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-labelledby': id, disabled, onclick }));
}
export const miniToggle = (label, on, onclick) => h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-label': label, onclick });
export function segmented(label, value, options, onpick) {
  return h('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map(([id, text]) => h('button', { type: 'button', key: id, 'aria-pressed': id === value ? 'true' : 'false', onclick: () => onpick(id) }, text)));
}
export function secret(value, oninput, reveal, props = {}) {
  return (own) => h('div', { class: 'with-button' },
    h('input', { type: props.shown ? 'text' : 'password', class: 'input mono', autocomplete: 'new-password', value, oninput: (event) => oninput(event.target.value), onfocus: (event) => { if (/^•+$/.test(event.target.value)) event.target.select(); }, ...own }),
    button('', reveal, { icon: 'eye', label: props.shown ? t('Hide value') : t('Show value'), 'aria-pressed': props.shown ? 'true' : 'false' }));
}

// ---------------- code ----------------
const DISPLAY_LIMIT = 50_000;
const cache = new Map();
function presentation(source, language, templates) {
  const key = `${language}|${templates ? 1 : 0}|${source}`;
  let found = cache.get(key);
  if (!found) {
    const status = codeStatus(source, language);
    found = { html: highlightCode(status.formatted, status.language, { format: false, templates }), label: status.label, valid: status.valid };
    cache.set(key, found);
    if (cache.size > 24) cache.delete(cache.keys().next().value);
  }
  return found;
}
// Read-only code. Captured content is literal: templates are only highlighted
// in configuration, with `templates: true`.
export function code(value, { language = 'auto', templates = false, short = false, id = 'code', raw = false } = {}) {
  const source = value == null ? '' : String(value);
  const open = state.busy[`full-${id}`];
  const clipped = source.length > DISPLAY_LIMIT && !open;
  const shown = clipped ? source.slice(0, DISPLAY_LIMIT) : source;
  const plain = clipped || raw || source.length > 1_000_000;
  const view = plain ? { html: escCode(shown) } : presentation(shown, language, templates);
  return h('div', { class: 'stack tight' },
    h('pre', { class: `code ${short ? 'short' : ''}`, html: view.html, tabindex: '0', 'aria-label': t('Code') }),
    clipped && h('div', { class: 'row small' }, h('span', { class: 'muted' }, t('Showing the first 50 KB, unformatted.')), h('button', { class: 'link', type: 'button', onclick: () => { state.busy[`full-${id}`] = true; update(); } }, t('Show all'))));
}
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
  if (!translated[context] || translated[context].source !== source || translated[context].language !== language) {
    const list = source.map((item) => ({ ...item, label: t(item.label), description: t(item.description), group: t(item.group), ...(item.dynamicLabel ? { dynamicLabel: t(item.dynamicLabel), dynamicKind: t(item.dynamicKind) } : {}) }));
    translated = { ...translated, [context]: { source, language, list } };
  }
  return translated[context].list;
}
export function templateInput(value, oninput, suggestions, props = {}) {
  return input(value, oninput, { mono: true, ...props, mount: (el) => attachTemplateAssist(el, suggestions, { anchor: el }) });
}

export function copyButton(text, id, { label = t('Copy'), small = true, kind = '' } = {}) {
  const done = state.copied === id;
  return button(done ? t('Copied') : label, () => copyText(typeof text === 'function' ? text() : text, id), { small, kind, icon: done ? 'check' : 'copy' });
}
export function copyIcon(text, id, label) {
  return button('', () => copyText(text, id), { small: true, kind: 'ghost', icon: state.copied === id ? 'check' : 'copy', label });
}
export function urlBox(url, id, label) {
  return h('div', { class: 'row wrap' }, h('span', { class: 'badge' }, label), h('code', { class: 'break grow small' }, url), copyIcon(url, id, t('Copy {name} URL', { name: label })));
}

// ---------------- feedback ----------------
export function note(kind, ...content) {
  return h('div', { class: `note ${kind}`, role: kind === 'danger' ? 'alert' : undefined }, icon(kind === 'warning' || kind === 'danger' ? 'warning' : kind === 'success' ? 'check' : 'circleInfo'), h('div', { class: 'grow' }, content));
}
export const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);
export function empty(title, text, ...actions) {
  return h('div', { class: 'empty' }, h('div', { class: 'strong' }, title), text && h('p', { class: 'small', style: 'max-width:46ch' }, text), actions.length ? h('div', { class: 'row wrap', style: 'justify-content:center' }, actions) : null);
}
export const loading = () => h('div', { class: 'empty', role: 'status' }, t('Loading…'));

const fieldName = (path) => path.replace(/\.(\d+)\./g, (_all, i) => ` ${Number(i) + 1} › `).replace(/\./g, ' › ');
// Save / discard for a form, with its outcome always on screen.
export function saveBar(entry, save, { label = t('Save changes'), always = false } = {}) {
  const dirty = isDirty(entry);
  // Nothing to save, nothing to show: the bar appears with the first change.
  if (!dirty && !always && !entry.saving && !entry.failed && !entry.savedAt && !entry.theirs) return null;
  const listed = Object.entries(entry.errors);
  return h('div', { class: 'stack tight' },
    entry.theirs && note('warning', h('div', { class: 'row wrap' },
      h('span', { class: 'grow' }, state.conflict ? t('{name} changed this while you were editing.', { name: state.conflict }) : t('This was changed somewhere else while you were editing.')),
      button(t('Load the new version'), () => discard(entry), { small: true }), button(t('Keep mine'), () => keepMine(entry), { small: true }))),
    listed.length > 0 && note('danger', h('ul', {}, listed.map(([path, message]) => h('li', { key: path }, h('strong', {}, fieldName(path)), `: ${t(message)}`)))),
    h('div', { class: 'savebar' },
      button(entry.saving ? t('Saving…') : label, (event) => { if (!event.currentTarget.form) save(); }, { kind: 'primary', type: 'submit', disabled: entry.saving || !dirty }),
      dirty && button(t('Discard'), () => discard(entry), { kind: 'ghost' }),
      h('span', { class: `small ${entry.failed ? 't-danger' : 'muted'}`, role: 'status' },
        entry.failed ? t('Not saved. {reason}', { reason: listed.length ? t('Check the fields above.') : entry.failed }) : dirty ? t('Unsaved changes') : entry.savedAt ? t('Saved at {time}', { time: clock(entry.savedAt) }) : '')));
}

// ---------------- menus and dialogs ----------------
function menuKeys(event) {
  const items = [...event.currentTarget.querySelectorAll('[role^=menuitem]')];
  const at = items.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
  if (to !== undefined) { event.preventDefault(); items.at(to % items.length).focus(); }
  else if (event.key === 'Escape' || event.key === 'Tab') { event.stopPropagation(); closeMenu(event.key === 'Escape'); }
}
let menuTrigger = null;
export function closeMenu(refocus = false) {
  if (!state.menu) return;
  state.menu = null;
  if (refocus && menuTrigger) menuTrigger.focus();
  update();
}
// items: { label, icon, run | href, danger } or null for a separator.
export function menu(id, trigger, items, { align = '' } = {}) {
  const open = state.menu === id;
  return h('div', { class: 'menu-wrap' },
    trigger({ 'aria-haspopup': 'menu', 'aria-expanded': open ? 'true' : 'false', onclick: (event) => { menuTrigger = event.currentTarget; state.menu = open ? null : id; updateNow(); } }),
    open && h('div', { class: `menu ${align}`, role: 'menu', onkeydown: menuKeys, mount: (el) => el.querySelector('[role^=menuitem]').focus() },
      items.map((item, i) => (!item ? h('hr', { key: `hr${i}` }) : h(item.href ? 'a' : 'button', {
        key: item.label, type: item.href ? undefined : 'button', role: item.checked === undefined ? 'menuitem' : 'menuitemradio', 'aria-checked': item.checked === undefined ? undefined : String(item.checked),
        href: item.href, class: item.danger ? 'danger' : '', onclick: () => { closeMenu(true); if (item.run) item.run(); },
      }, item.icon && icon(item.icon), item.node, h('span', { class: 'grow' }, item.label), item.checked && icon('check'))))));
}
export const moreMenu = (id, label, items) => menu(id, (props) => button('', props.onclick, { ...props, icon: 'kebab', label }), items);

// Native <dialog>: focus stays inside, and returns to the opener afterwards.
export function dialogView({ id, title, size = '', body, footer, dirty, className = '' }) {
  const close = () => {
    if (dirty && dirty()) {
      confirm({ title: t('Discard your changes?'), text: t('What you typed here has not been saved.'), action: t('Discard'), danger: true, run: () => closeDialog(id) });
    } else closeDialog(id);
  };
  let pressed = false; // a drag that starts inside must not close it
  return h('dialog', {
    key: id, class: `${size} ${className}`, 'aria-labelledby': `d-${id}`,
    mount: (el) => { el._opener = document.activeElement; el.showModal(); const first = el.querySelector('[autofocus]') || el.querySelector('.dialog-body input:not([type=hidden]), .dialog-body select, .dialog-body textarea'); if (first) first.focus(); },
    // Closed first: while it is modal nothing else can take the focus.
    unmount: (el) => { el.close(); if (el._opener && el._opener.isConnected) el._opener.focus(); },
    oncancel: (event) => { if (event.target.tagName !== 'DIALOG') return; event.preventDefault(); close(); },
    onpointerdown: (event) => { pressed = event.target === event.currentTarget; },
    onclick: (event) => { if (pressed && event.target === event.currentTarget) close(); },
  },
  h('div', { class: 'dialog-head' }, h('h2', { id: `d-${id}`, class: 'grow' }, title), button('', close, { small: true, kind: 'ghost', icon: 'x', label: t('Close') })),
  h('div', { class: 'dialog-body' }, body),
  footer && h('div', { class: 'dialog-foot' }, footer(close)));
}
export function confirm({ title, text, action, danger = false, run, details }) {
  openDialog({
    render: (id) => dialogView({
      id, title, size: 'narrow', body: [h('p', {}, text), details],
      footer: (close) => [h('button', { type: 'button', class: 'btn', autofocus: true, onclick: close }, t('Cancel')), button(action, () => { closeDialog(id); run(); }, { kind: danger ? 'danger-fill' : 'primary' })],
    }),
  });
}

export function toasts() {
  return h('div', { key: 'toasts', class: 'toasts', popover: 'manual', mount: (el) => el.showPopover && el.showPopover() },
    h('div', { role: 'status', 'aria-live': 'polite', class: 'stack tight' }, state.toasts.map((item) => h('div', { key: item.id, class: `toast ${item.kind}`, role: item.kind === 'error' ? 'alert' : undefined },
      icon(item.kind === 'error' ? 'warning' : item.kind === 'success' ? 'check' : 'circleInfo'), h('span', { class: 'grow break' }, item.text),
      item.action && button(item.action.label, () => { dismissToast(item.id); item.action.run(); }, { small: true }),
      button('', () => dismissToast(item.id), { small: true, kind: 'ghost', icon: 'x', label: t('Dismiss') })))));
}

// ---------------- vocabulary ----------------
export const methodTone = (method) => ({ GET: 't-info', POST: 't-success', DELETE: 't-danger', PUT: 't-warning', PATCH: 't-warning' }[method] || 't-purple');
export const statusTone = (status) => (!status ? 'muted' : status < 300 ? 't-success' : status < 400 ? 't-info' : status < 500 ? 't-warning' : 't-danger');
export const method = (value) => h('span', { class: `mono strong ${methodTone(value)}` }, value);
export const status = (value) => h('span', { class: `mono strong ${statusTone(value)}` }, value || '—');
export const protocolName = (endpoint) => (endpoint.type === 'inspector' && endpoint.protocol === 'http' ? t('Webhook') : { http: 'HTTP', websocket: 'WebSocket', socketio: 'Socket.IO', graphql: 'GraphQL' }[endpoint.protocol]);

const OUTCOMES = {
  pending: ['In progress', 'info'], captured: ['Captured', ''], forwarded: ['Forwarded', 'success'], forward_failed: ['Forward failed', 'danger'], responded: ['Answered by rule', ''], dropped: ['Dropped', ''],
  mock: ['Mocked', ''], graphql: ['GraphQL', ''], unauthorized: ['Refused', 'danger'], rate_limited: ['Rate limited', 'warning'], unmatched: ['No match', 'warning'], invalid: ['Does not fit', 'danger'], too_large: ['Too large', 'danger'], error: ['Internal error', 'danger'], interrupted: ['Interrupted', 'danger'],
};
export const OUTCOME_LIST = Object.entries(OUTCOMES).map(([id, [label]]) => [id, label]);
export function outcomeInfo(request) {
  if (request.outcome === 'unauthorized' && request.signature === 'invalid') return ['Invalid signature', 'danger'];
  if (/^fault: (close|reset|hang)/.test(request.note || '')) return ['Failed on purpose', 'warning'];
  return OUTCOMES[request.outcome] || [request.outcome, ''];
}
export function outcome(request) { const [label, tone] = outcomeInfo(request); return badge(t(label), tone); }
