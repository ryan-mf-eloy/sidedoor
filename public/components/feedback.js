// Notes, badges and the outcome of a form.
import { h } from '../core/vdom.js';
import { clock, t } from '../core/i18n.js';
import { discard, isDirty, keepMine, state } from '../core/store.js';
import { button } from './controls.js';
import { icon } from './icons.js';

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
export function saveBar(entry, save, { label = t('Save changes'), always = false, failure = t('Not saved. {reason}'), describe = fieldName } = {}) {
  const dirty = isDirty(entry);
  entry.save = save; // so that others can save it, see openSendEvent
  // Nothing to save, nothing to show: the bar appears with the first change.
  if (!dirty && !always && !entry.saving && !entry.failed && !entry.savedAt && !entry.theirs) return null;
  const listed = Object.entries(entry.errors);
  return h('div', { class: 'stack tight' },
    entry.theirs && note('warning', h('div', { class: 'row wrap' },
      h('span', { class: 'grow' }, state.conflict ? t('{name} changed this while you were editing.', { name: state.conflict }) : t('This was changed somewhere else while you were editing.')),
      button(t('Load the new version'), () => discard(entry), { small: true }), button(t('Keep mine'), () => keepMine(entry), { small: true }))),
    listed.length > 0 && note('danger', h('ul', {}, listed.map(([path, message]) => h('li', { key: path }, h('strong', {}, describe(path)), `: ${t(message)}`)))),
    h('div', { class: 'savebar' },
      button(entry.saving ? t('Saving…') : label, (event) => { if (!event.currentTarget.form) save(); }, { kind: 'primary', type: 'submit', waiting: entry.saving || !dirty }),
      dirty && button(t('Discard'), () => discard(entry), { kind: 'ghost' }),
      h('span', { class: `small ${entry.failed ? 't-danger' : 'muted'}`, role: 'status' },
        entry.failed ? t(failure, { reason: listed.length ? t('Check the fields above.') : entry.failed }) : dirty ? t('Unsaved changes') : entry.savedAt ? t('Saved at {time}', { time: clock(entry.savedAt) }) : '')));
}
