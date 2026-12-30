import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { state } from '../core/store.js';
import { href } from '../core/data.js';
import { icon } from '../components/base.js';

// Which tests call this, and on which canvases it stands.
export function usedIn(kind, id) {
  const found = ((state.links || {})[`${kind}s`] || []).find((item) => item.id === id);
  if (!found || !(found.usedBy.length || found.workflows.length)) return null;
  const names = (sign, text, list, to) => list.length > 0 && h('span', { class: 'row wrap' }, icon(sign, { w: 14 }), text, list.slice(0, 5).map((item) => h('a', { key: item.id, class: 'link', href: to(item) }, item.name)), list.length > 5 && t('and {n} more', { n: list.length - 5 }));
  return h('div', { class: 'row wrap small used-in' }, names('flask', t('Used by'), found.usedBy, (item) => href('test', { test: item.id, part: '' })), names('flow', t('On the canvas of'), found.workflows, (item) => href('workflow', { workflow: item.id })));
}
