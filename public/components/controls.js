// Buttons, fields and switches. All of them are our own: the ones browsers bring
// look and behave differently everywhere (test/ui.test.js keeps them out).
import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { copyText, settle, state, update } from '../core/store.js';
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

// Explains something in passing: a small sign whose words come on demand.
// The name stays short, so that it is not taken for the field itself; what it says is its
// description, in the title and in the box that opens (see tooltip.js).
export const tip = (text) => (text ? h('button', { type: 'button', class: 'tip', title: text, 'aria-label': t('Help') }, icon('help', { w: 14 })) : null);
// The head of a part of a page: what it is, what it is for on demand, and what can be done.
export const headed = (tag, title, text, ...more) => h('div', { class: 'row headed' }, h(tag, {}, title), tip(text), h('span', { class: 'grow' }), more);

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-');

// Labelled control. control(id, describedBy) builds the input itself. A hint that is only
// words waits behind a sign beside the label; one with something in it, such as a link or
// what an address comes to, stands below.
export function field(label, control, { hint, error, id = `f-${slug(label)}` } = {}) {
  const note = hint || error ? `${id}-note` : undefined;
  const quiet = typeof hint === 'string';
  return h('div', { class: 'field' },
    quiet ? h('div', { class: 'label-row' }, h('label', { for: id }, label), tip(hint)) : h('label', { for: id }, label),
    control({ id, 'aria-describedby': note, 'aria-invalid': error ? 'true' : undefined }),
    note && h('div', { id: note, class: error ? 'error' : quiet ? 'sr-only' : 'hint', role: error ? 'alert' : undefined }, error ? t(error) : hint));
}
export function input(value, oninput, props = {}) {
  if (props.type === 'number') return stepper(value, oninput, props);
  return (own) => h('input', { type: 'text', class: `input ${props.mono ? 'mono' : ''}`, autocomplete: 'off', spellcheck: 'false', value, oninput: (event) => oninput(event.target.value), ...own, ...props, mono: undefined });
}
// Some values are kept in another form than they are typed in: "Order " without its space,
// "0." as 0, and nothing at all as what was there before. The field shows what is typed as
// long as one is in it, and then what was kept. → [value, oninput, more props]
let typed = { key: null, text: '' };
export function asTyped(key, value, oninput) {
  const forget = () => { if (typed.key === key) { typed = { key: null, text: '' }; update(); } };
  return [typed.key === key ? typed.text : value, (text) => { typed = { key, text }; oninput(text); update(); }, { onblur: forget, mount: forget }];
}
export function textarea(value, oninput, { frame = null, ...props } = {}) {
  const field = (own) => h('textarea', { class: `input ${props.mono ? 'mono' : ''}`, value, spellcheck: 'false', oninput: (event) => oninput(event.target.value), ...own, ...props, mono: undefined });
  // `frame` puts something of the caller around it, such as the way to wrap its lines.
  return frame ? (own) => frame(field(own)) : field;
}
// A number, typed or changed with the arrows beside it and those of the keyboard.
const digits = (text) => text.replace(',', '.').replace(/[^\d.-]/g, '');
function stepper(value, oninput, { type: _type, mono: _mono, min, max, step: _step, unit = null, ...props }) {
  const by = (field, change) => {
    const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, Math.round(((Number(field.value) || 0) + change) * 1000) / 1000));
    field.focus();
    field.value = String(next);
    oninput(field.value);
  };
  // For the mouse only: the keyboard has its own arrows.
  const arrow = (change, name) => h('span', { class: 'stepper-key', onmousedown: (event) => event.preventDefault(), onclick: (event) => by(event.currentTarget.closest('.stepper').firstElementChild, change) }, icon(name, { w: 12 }));
  return (own) => h('div', { class: `stepper ${unit ? 'with-unit' : ''}` },
    h('input', {
      type: 'text', inputmode: 'decimal', role: 'spinbutton', class: 'input', autocomplete: 'off', spellcheck: 'false', value, 'aria-valuenow': value === '' || Number.isNaN(Number(value)) ? undefined : Number(value), 'aria-valuemin': min, 'aria-valuemax': max, ...own, ...props,
      oninput: (event) => { const text = digits(event.target.value); if (text !== event.target.value) event.target.value = text; oninput(text); },
      onkeydown: (event) => { const change = { ArrowUp: 1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[event.key]; if (change) { event.preventDefault(); by(event.currentTarget, change); } },
    }), unit && h('span', { class: 'unit' }, unit), h('span', { class: 'stepper-keys', 'aria-hidden': 'true' }, arrow(1, 'up'), arrow(-1, 'down')));
}
// The placeholder says what is searched.
export function searchInput(placeholder, value, oninput, props = {}) {
  const clear = (event) => { const field = event.currentTarget.parentElement.querySelector('input'); oninput(''); field.focus(); };
  return h('div', { class: 'search-box' }, icon('search', { w: 14 }),
    h('input', { type: 'text', role: 'searchbox', class: 'input search', 'aria-label': placeholder, placeholder, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search', value, oninput: (event) => oninput(event.target.value), ...props }),
    value !== '' && value != null && h('button', { type: 'button', class: 'search-clear', 'aria-label': t('Clear the search'), title: t('Clear the search'), onmousedown: (event) => event.preventDefault(), onclick: clear }, icon('x', { w: 13 })));
}
// A box to tick, with its text or other content.
export const check = (content, on, onpick, props = {}) => h('button', { type: 'button', role: 'checkbox', class: 'check', 'aria-checked': on ? 'true' : 'false', onclick: () => { onpick(!on); settle(); }, ...props }, h('span', { class: 'check-box', 'aria-hidden': 'true' }), typeof content === 'string' ? h('span', {}, content) : content);
// Something that opens in place. Whether it is open is kept by the page, as the
// browser would, so that nothing has to be remembered for it.
export function fold(title, content, { open = false, small = false, class: className = '', ...props } = {}) {
  const flip = (event) => { const head = event.currentTarget; const next = head.getAttribute('aria-expanded') !== 'true'; head.setAttribute('aria-expanded', String(next)); head.nextElementSibling.hidden = !next; };
  return h('div', { class: `fold ${className}`, ...props },
    h('button', { type: 'button', class: `fold-head ${small ? 'small' : ''}`, 'aria-expanded': String(!!open), onclick: flip }, icon('chevRight', { w: 14 }), h('span', { class: 'grow' }, title)),
    h('div', { class: 'fold-body', hidden: !open }, content));
}
export const progressBar = (done, total, label) => h('div', { class: 'progress', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done }, h('span', { style: `width:${Math.min(100, Math.round((done / Math.max(1, total)) * 100))}%` }));
export function toggle(label, on, onclick, { hint, disabled } = {}) {
  const id = `s-${slug(label)}`;
  return h('div', { class: 'setting' },
    h('div', { class: 'grow label-row' }, h('div', { id, class: 'strong' }, label), typeof hint === 'string' ? [tip(hint), h('div', { id: `${id}-note`, class: 'sr-only' }, hint)] : hint && h('div', { class: 'hint' }, hint)),
    h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': on ? 'true' : 'false', 'aria-labelledby': id, 'aria-describedby': typeof hint === 'string' ? `${id}-note` : undefined, disabled, onclick }));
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
