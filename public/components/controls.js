// Buttons, fields and switches.
import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { copyText, state } from '../core/store.js';
import { icon } from './icons.js';

// button('Save', save, { kind: 'primary', icon: 'check' }). With `label` the
// button shows only its icon and the label becomes its accessible name.
// `waiting` is for a button that will be back in a moment: it does nothing, but keeps
// the focus, which `disabled` would lose.
export function button(text, onclick, { kind = '', small = false, icon: name, label, type = 'button', disabled = false, waiting = false, ...rest } = {}) {
  return h('button', { type, class: `btn ${kind} ${small ? 'sm' : ''} ${text ? '' : 'icon'}`, onclick: waiting ? (event) => event.preventDefault() : onclick, 'aria-disabled': waiting ? 'true' : undefined, disabled, 'aria-label': label, title: label, ...rest }, name && icon(name, { w: small ? 14 : 16 }), text);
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
// The placeholder says what is searched.
export const searchInput = (placeholder, value, oninput, props = {}) => h('input', { type: 'search', class: 'input search', 'aria-label': placeholder, placeholder, autocomplete: 'off', spellcheck: 'false', value, oninput: (event) => oninput(event.target.value), ...props });
// A box to tick, with its text or other content.
export const check = (content, on, onpick, props = {}) => h('label', { class: 'check', ...props }, h('input', { type: 'checkbox', checked: on, onchange: (event) => onpick(event.target.checked) }), typeof content === 'string' ? h('span', {}, content) : content);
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
