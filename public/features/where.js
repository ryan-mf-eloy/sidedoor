// Where one is and how one got there: the way back, the path to this screen with every
// level a link, and the other endpoints or tests one may want to look at instead.
import { h } from '../core/vdom.js';
import { t } from '../core/i18n.js';
import { state } from '../core/store.js';
import { href } from '../core/data.js';
import { cameFrom, entitle, lastHashOf } from '../core/trail.js';
import { button, callName, icon, menu, protocolName } from '../components/base.js';
import { currentTab, endpointTabs } from './endpoint.js';

const isMock = (endpoint) => endpoint.type === 'mock' || endpoint.protocol !== 'http';
export function section() {
  const { route, endpoint } = state;
  if (route.name === 'new') return route.params.kind === 'webhook' ? 'webhooks' : 'mocks';
  if (route.name.startsWith('test')) return 'tests';
  if (route.name.startsWith('workflow')) return 'workflows';
  if (!route.params.id) return route.name;
  return endpoint && isMock(endpoint) ? 'mocks' : 'webhooks';
}
const ROOTS = () => ({ dashboard: t('Dashboard'), webhooks: t('Webhooks'), mocks: t('Mock servers'), tests: t('Tests'), workflows: t('Workflows'), access: t('Public access'), agents: t('AI agents'), settings: t('Settings'), help: t('How it works') });
const TEST_PARTS = () => ({ '': t('Steps'), data: t('Variables and data'), settings: t('Settings'), runs: t('Runs') });
const byName = (a, b) => a.name.localeCompare(b.name);

// The levels from the menu down to this screen: { label, to, others }.
export function levels() {
  const { route, endpoint } = state;
  const { params } = route;
  const at = section();
  const root = { label: ROOTS()[at] || t('Not found'), to: at === 'agents' ? href('agents', { tab: 'list' }) : ROOTS()[at] ? href(at) : undefined };
  if (state.missing) return [root];
  if (at === 'agents') return params.tab === 'connect' ? [root, { label: t('Connect an agent') }] : params.tab === 'approvals' ? [root, { label: t('Approvals') }] : params.tab === 'activity' ? [root, { label: t('Activity') }] : [root];
  if (at === 'workflows') return route.name === 'workflow' ? [root, { label: state.workflow ? state.workflow.name : '…', others: (state.workflows || []).map((item) => ({ id: item.id, name: item.name, icon: 'flow', href: href('workflow', { workflow: item.id }) })), id: params.workflow, what: t('Another workflow') }] : [root];
  if (at === 'tests') {
    if (route.name === 'test') return [root, { label: state.test ? state.test.name : '…', to: href('test', { test: params.test, part: '' }), id: params.test, what: t('Another test'), others: (state.tests ? state.tests.tests : []).map((test) => ({ id: test.id, name: test.name, icon: 'flask', href: href('test', { test: test.id, part: params.part }) })) }, { label: TEST_PARTS()[params.part] || '…' }];
    if (route.name === 'test-run') return [root, { label: t('Runs'), to: href('test-runs') }, { label: state.testRun ? state.testRun.label || t('All tests') : '…' }];
    return route.name === 'tests' ? [root] : [root, { label: route.name === 'test-runs' ? t('Runs') : t('Environments') }];
  }
  if (route.name === 'new') return [root, { label: at === 'mocks' ? t('New mock') : t('New webhook') }];
  if (!params.id) return [root];
  if (!endpoint) return [root, { label: '…' }];
  const siblings = state.endpoints.filter((item) => isMock(item) === isMock(endpoint));
  const own = { label: endpoint.name, to: href('endpoint', { id: endpoint.id, tab: 'overview' }), id: endpoint.id, what: isMock(endpoint) ? t('Another mock') : t('Another webhook'), others: siblings.map((item) => ({ id: item.id, name: item.name, hint: `${protocolName(item)} · /${item.slug}`, icon: isMock(item) ? 'mock' : 'webhook', href: href('endpoint', { id: item.id, tab: route.name === 'endpoint' ? params.tab : 'traffic' }) })) };
  const tab = (id) => (endpointTabs(endpoint).find(([name]) => name === id) || [])[1];
  if (route.name === 'endpoint') return [root, own, { label: tab(currentTab(endpoint)) || '…' }];
  // The list as it was left: with its filters, and this request selected.
  const list = { label: t('Traffic'), to: lastHashOf({ name: 'endpoint', params: { id: endpoint.id } }, (hash) => /\/traffic(\?|$)/.test(hash)) || href('endpoint', { id: endpoint.id, tab: 'traffic' }, params.request && window.innerWidth > 900 ? { selected: params.request } : {}) };
  return [root, own, list, { label: route.name === 'compare' ? t('Compare') : state.request ? callName(state.request) : '…' }];
}

// Named like the screen it leads to. Without one that was seen before, the level above.
export function backLink(path = levels()) {
  const from = cameFrom();
  // Its tabs belong to an endpoint or a test: above them is the list.
  const above = ['endpoint', 'test'].includes(state.route.name) ? path[0] : path.slice(0, -1).findLast((level) => level.to);
  const to = from ? { label: from.title, href: from.hash } : above && path.length > 1 ? { label: above.label, href: above.to } : null;
  if (!to) return null;
  const go = (event) => { if (!from || history.length <= from.steps || event.ctrlKey || event.metaKey || event.shiftKey) return; event.preventDefault(); history.go(-from.steps); };
  const label = t('Back to {name}', { name: to.label });
  return h('a', { class: 'btn sm ghost back-link', key: 'back', href: to.href, onclick: go, title: label, 'aria-label': label }, icon('chevLeft'), h('span', { class: 'ellipsis' }, to.label));
}
function switcher({ others, id, what }) {
  if (!others || others.length < 2) return null;
  const items = [...others].sort(byName).slice(0, 60).map((item) => ({ label: item.name, hint: item.hint, icon: item.icon, href: item.href, checked: item.id === id }));
  return menu((props) => button('', props.onclick, { ...props, small: true, kind: 'ghost crumb-more', icon: 'chevDown', label: what }), items);
}
export function crumbs(path = levels()) {
  return h('ol', {}, path.map((level, i) => h('li', { key: `${i}-${level.label}`, class: i < path.length - 2 ? 'far' : '' },
    i > 0 && h('span', { class: 'slash', 'aria-hidden': 'true' }, '/'),
    i === path.length - 1 || !level.to ? h('span', { class: 'ellipsis', 'aria-current': i === path.length - 1 ? 'page' : undefined }, level.label) : h('a', { class: 'ellipsis', href: level.to }, level.label),
    switcher(level))));
}
// Title of the window, and the name this screen has in "Back to …".
export function screenTitle(path = levels()) {
  const { route } = state;
  const words = path.map((level) => level.label).filter((label) => label !== '…');
  const complete = words.length === path.length;
  const deep = ['endpoint', 'test'].includes(route.name) ? path[1] && path[1].label : words.at(-1);
  if (complete) entitle(route.name === 'compare' ? t('the comparison') : deep);
  return ['endpoint', 'test'].includes(route.name) ? [path[2] && path[2].label, path[1] && path[1].label].filter((word) => word && word !== '…').join(' · ') : [...new Set(words.slice(route.name === 'test-run' ? 1 : -2).reverse())].join(' · ');
}
