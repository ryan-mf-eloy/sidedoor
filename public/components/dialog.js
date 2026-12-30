// Dialogs, questions and passing messages.
import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { closeDialog, dismissToast, openDialog, state } from '../core/store.js';
import { button } from './controls.js';
import { icon } from './icons.js';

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
    mount: (el) => { el._opener = document.activeElement; el.showModal(); const first = el.querySelector('[autofocus]') || el.querySelector('.dialog-body input:not([type=hidden]), .dialog-body [role=combobox], .dialog-body textarea'); if (first) first.focus(); },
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
