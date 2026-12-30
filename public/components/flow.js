// What happens, in order: boxes with arrows between them. Used to explain, and to
// get to the place where each part is changed.
// stops: [{ icon, title, text, to, onclick, off, tone }]; off: this part does nothing yet.
import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { icon } from './icons.js';

const inside = ({ icon: name, title, text, off, tone }) => [
  h('span', { class: `flow-icon ${tone || ''}` }, icon(name, { w: 18 })),
  h('span', { class: 'flow-words' }, h('span', { class: 'flow-title' }, title), text && h('span', { class: `flow-text ${off ? '' : 'on'}` }, text)),
];
export function flow(stops, { label = t('What happens'), plain = false } = {}) {
  return h('div', { class: `flow-box ${plain ? 'plain' : ''}` }, h('ol', { class: 'flow', 'aria-label': label }, stops.filter(Boolean).map((stop, i) => h('li', { key: stop.id || i, class: stop.off ? 'off' : '' },
    stop.to ? h('a', { class: 'flow-stop', href: stop.to }, inside(stop)) : stop.onclick ? h('button', { type: 'button', class: 'flow-stop', onclick: stop.onclick }, inside(stop)) : h('div', { class: 'flow-stop' }, inside(stop))))));
}
// The same as tabs: one part is open below.
export function flowTabs(stops, current, onpick, label) {
  const keys = (event) => { const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]; if (!step) return; event.preventDefault(); const next = stops[(stops.findIndex(({ id }) => id === current) + step + stops.length) % stops.length].id; onpick(next); requestAnimationFrame(() => { const tab = document.getElementById(`part-${next}`); if (tab) tab.focus(); }); };
  return h('div', { class: 'flow-box' }, h('div', { class: 'flow', role: 'tablist', 'aria-label': label, onkeydown: keys }, stops.map((stop) => h('div', { key: stop.id, class: `flow-item ${stop.off ? 'off' : ''}`, role: 'presentation' },
    h('button', { type: 'button', role: 'tab', id: `part-${stop.id}`, class: 'flow-stop', 'aria-selected': String(stop.id === current), 'aria-controls': 'part-panel', tabindex: stop.id === current ? '0' : '-1', onclick: () => onpick(stop.id) }, inside(stop), stop.mark)))));
}
