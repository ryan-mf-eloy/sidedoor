// Choosing tests, or webhooks and mocks, for a canvas.
import { h } from '../core/vdom.js';
import { plural, t } from '../core/i18n.js';
import { closeDialog, openDialog, state, update } from '../core/store.js';
import { href } from '../core/data.js';
import { button, check, dialogView, icon, linkButton, protocolName, searchInput } from '../components/base.js';
import { statusSign } from './test-result.js';

// onpick(cards, uses): cards as they stand on a canvas.
export function chooseThings(kind, onpick, { title, action } = {}) {
  const view = { search: '', chosen: new Set(), uses: true };
  const isTest = kind === 'test';
  openDialog({ render: (id) => {
    const there = new Set((state.board ? state.board.draft.nodes : []).filter((node) => node.kind === kind).map((node) => node.ref));
    const all = isTest ? state.tests.tests : state.endpoints;
    const words = view.search.trim().toLowerCase();
    const shown = all.filter((item) => !words || `${item.name} ${item.suite || ''} ${item.slug || ''} ${(item.tags || []).join(' ')}`.toLowerCase().includes(words));
    const flip = (item) => { if (view.chosen.has(item.id)) view.chosen.delete(item.id); else view.chosen.add(item.id); update(); };
    const every = shown.length > 0 && shown.every((item) => view.chosen.has(item.id));
    const finish = () => { closeDialog(id); onpick(all.filter((item) => view.chosen.has(item.id)).map((item) => ({ kind, ref: item.id, name: item.name })), view.uses); };
    return dialogView({
      id, title: title || (isTest ? t('Choose tests') : t('Choose webhooks and mocks')),
      body: all.length ? [
        h('div', { class: 'row' }, h('div', { class: 'grow' }, searchInput(t('Search'), view.search, (value) => { view.search = value; update(); })), shown.length > 1 && button(every ? t('None') : t('All'), () => { for (const item of shown) if (every) view.chosen.delete(item.id); else view.chosen.add(item.id); update(); }, { small: true })),
        h('ul', { class: 'card flush picker' }, shown.map((item) => h('li', { key: item.id, class: 'list-row' }, check(h('span', { class: 'row grow' }, isTest ? statusSign(item.last ? item.last.status : 'not_run') : h('span', { class: 'sign muted' }, icon(item.type === 'mock' ? 'mock' : 'webhook')), h('span', { class: 'grow' }, h('span', { class: 'strong break' }, item.name), h('span', { class: 'small muted', style: 'display:block' }, [isTest ? item.suite : `${protocolName(item)} · /${item.slug}`, isTest && plural(item.steps, '{n} step', '{n} steps'), there.has(item.id) && t('on the canvas already')].filter(Boolean).join(' · ')))), view.chosen.has(item.id), () => flip(item), { 'aria-label': item.name })))),
        !shown.length && h('p', { class: 'muted' }, t('Nothing matches')),
        isTest && check(t('Also show what they call: webhooks, mocks and your app'), view.uses, (on) => { view.uses = on; update(); }),
      ] : h('p', { class: 'muted' }, isTest ? t('There are no tests yet.') : t('There are no webhooks or mocks yet.')),
      footer: (close) => [button(t('Cancel'), close), !isTest && linkButton(t('Create one'), href('new', { kind: 'mock' })), all.length > 0 && button(action || (view.chosen.size ? plural(view.chosen.size, 'Add this one', 'Add these {n}') : t('Add')), finish, { kind: 'primary', disabled: !view.chosen.size })],
    });
  } });
}
