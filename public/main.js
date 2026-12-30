// Starts the UI: frame, routing, keyboard and live updates.
import './sd-json-editor.js';
import { beforeAction, h, render } from './core/vdom.js';
import * as api from './core/api.js';
import { connect } from './core/live.js';
import { parseHash } from './core/router.js';
import { syncPopup } from './core/popup.js';
import { number, plural, relative, t } from './core/i18n.js';
import { anyDirty, closeDialog, copyText, describe, flushDeletes, forgetForms, isDirty, onUpdate, openDialog, set, settle, state, update } from './core/store.js';
import { enter, go, href, loadAgents, loadApprovals, loadEndpoints, loadState, onLive, reloadEverything } from './core/data.js';
import { button, callName, confirm, dialogView, empty, icon, input, linkButton, loading, menu, note, protocolName, toasts } from './components/base.js';
import { createScreen, dashboard, deleteWorkspace, editWorkspace, endpointHref, endpointList, switchWorkspace, workspaceBadge } from './features/lists.js';
import { endpointScreen } from './features/endpoint.js';
import { compareScreen, requestScreen } from './features/traffic.js';
import { accessScreen, agentsScreen, settingsScreen } from './features/system.js';
import { environmentsScreen, newTest, testRunScreen, testRunsScreen, testsScreen } from './features/tests.js';
import { runTests } from './core/tests.js';
import { testScreen } from './features/test-editor.js';
import { helpScreen, shortcutList } from './features/how.js';

const root = document.getElementById('app');

// ---------------- frame ----------------
// Requests to decide on, and agents asking to be let in.
const newcomers = () => (state.agents ? state.agents.agents.filter((item) => item.status === 'pending').length : 0);
const waiting = () => state.approvals.length + newcomers();
const waitingTab = () => (state.approvals.length ? 'approvals' : 'list');
const failingTests = () => (state.tests ? state.tests.tests.filter((test) => test.enabled && test.last && test.last.status === 'failed').length : 0);
const NAV = () => [
  ['dashboard', t('Dashboard'), 'dashboard', href('dashboard')],
  ['webhooks', t('Webhooks'), 'webhook', href('webhooks'), state.counts.webhooks],
  ['mocks', t('Mock servers'), 'mock', href('mocks'), state.counts.mocks],
  ['tests', t('Tests'), 'flask', href('tests'), failingTests() || (state.tests ? state.tests.tests.length : 0), failingTests() > 0, t('failing')],
  null,
  ['access', t('Public access'), 'globe', href('access')],
  ['agents', t('AI agents'), 'mcp', href('agents', { tab: waitingTab() }), waiting(), true],
  ['settings', t('Settings'), 'gear', href('settings')],
];
const HELP = () => ['help', t('How it works'), 'help', href('help')];
function section() {
  const { route, endpoint } = state;
  if (route.name === 'new') return route.params.kind === 'webhook' ? 'webhooks' : 'mocks';
  if (route.name.startsWith('test')) return 'tests';
  if (!route.params.id) return route.name;
  return endpoint && (endpoint.type === 'mock' || endpoint.protocol !== 'http') ? 'mocks' : 'webhooks';
}
function navLink([id, label, name, to, count, alert, why = t('waiting for you')], current) {
  return h('a', { key: id, class: 'nav-link', href: to, title: label, 'aria-current': id === current ? 'page' : undefined }, icon(name, { w: 18 }), h('span', { class: 'text' }, label), count > 0 && h('span', { class: `count ${alert ? 'alert' : ''}` }, number(count), alert && h('span', { class: 'sr-only' }, ` ${why}`)));
}
function workspaceMenu() {
  const current = state.workspaces.find((item) => item.id === state.workspace);
  if (!current) return null;
  return menu((props) => h('button', { type: 'button', class: 'ws-button', ...props, title: current.name }, workspaceBadge(current), h('span', { class: 'ws-text grow ellipsis' }, h('span', { class: 'small muted' }, t('Workspace')), h('br', {}), h('span', { class: 'strong' }, current.name)), h('span', { class: 'ws-text' }, icon('down', { w: 14 }))), [
    ...state.workspaces.map((item) => ({ label: item.name, node: workspaceBadge(item), checked: item.id === state.workspace, run: () => switchWorkspace(item.id) })), null,
    { label: t('New workspace'), icon: 'plus', run: () => editWorkspace() }, { label: t('Edit {name}', { name: current.name }), icon: 'edit', run: () => editWorkspace(current) },
    ...(state.workspaces.length > 1 ? [{ label: t('Delete…'), icon: 'trash', danger: true, run: () => deleteWorkspace(current) }] : []),
  ]);
}
function sidebar(current) {
  const items = NAV();
  const at = items.indexOf(null);
  return h('aside', { class: 'sidebar' }, workspaceMenu(),
    h('nav', { 'aria-label': t('Main') }, items.slice(0, at).map((item) => navLink(item, current))),
    h('div', { class: 'nav-title' }, t('System')), h('nav', { 'aria-label': t('System') }, items.slice(at + 1).map((item) => navLink(item, current))),
    h('div', { class: 'grow' }),
    h('button', { type: 'button', class: 'nav-link', onclick: openPalette, title: t('Search') }, icon('search', { w: 18 }), h('span', { class: 'text grow' }, t('Search')), h('kbd', { class: 'text muted small' }, /Mac/.test(navigator.platform) ? '⌘K' : 'Ctrl K')),
    navLink(HELP(), current),
    h('button', { type: 'button', class: 'nav-link collapse', 'aria-expanded': String(!state.sidebarCollapsed), title: state.sidebarCollapsed ? t('Expand') : t('Collapse'), onclick: () => { state.sidebarCollapsed = !state.sidebarCollapsed; update(); api.post('/prefs/sidebar', { collapsed: state.sidebarCollapsed }).catch(() => {}); } }, icon(state.sidebarCollapsed ? 'chevRight' : 'chevLeft', { w: 18 }), h('span', { class: 'text' }, t('Collapse'))));
}
function crumbs() {
  const { route, endpoint } = state;
  const current = (text) => h('span', { 'aria-current': 'page', class: 'ellipsis' }, text);
  const single = { dashboard: t('Dashboard'), webhooks: t('Webhooks'), mocks: t('Mock servers'), access: t('Public access'), agents: t('AI agents'), settings: t('Settings'), help: t('How it works'), 'not-found': t('Not found') }[route.name];
  if (single) return current(single);
  if (section() === 'tests') {
    const tests = h('a', { href: href('tests') }, t('Tests'));
    if (route.name === 'test') return [tests, '/', current(state.test ? state.test.name : '…')];
    if (route.name === 'test-run') return [tests, '/', h('a', { href: href('test-runs') }, t('Runs')), '/', current(state.testRun ? state.testRun.label || t('All tests') : '…')];
    return route.name === 'tests' ? current(t('Tests')) : [tests, '/', current(route.name === 'test-runs' ? t('Runs') : t('Environments'))];
  }
  const mock = section() === 'mocks';
  const list = h('a', { href: href(mock ? 'mocks' : 'webhooks') }, mock ? t('Mock servers') : t('Webhooks'));
  if (route.name === 'new') return [list, '/', current(mock ? t('New mock') : t('New webhook'))];
  if (!endpoint) return list;
  if (route.name === 'endpoint') return [list, '/', current(endpoint.name)];
  return [list, '/', h('a', { class: 'ellipsis', href: endpointHref(endpoint) }, endpoint.name), '/', current(route.name === 'compare' ? t('Compare') : t('Request'))];
}
function topbar() {
  const online = state.connection === 'online';
  const isPublic = !!state.funnel.active;
  const local = String(state.baseUrls.local || '');
  return h('header', { class: 'topbar' }, h('nav', { class: 'crumbs', 'aria-label': t('You are here') }, crumbs()),
    h('button', { type: 'button', class: 'signal local', onclick: () => copyText(local, 'local'), title: t('Copy local address'), 'aria-label': `${t('Local')}: ${local}` }, h('span', { class: `dot ${online ? 'success' : 'danger'}` }), h('span', { class: 'text' }, state.copied === 'local' ? t('Copied') : `${t('Local')}: ${local.replace(/^https?:\/\//, '')}`)),
    h('a', { class: 'signal', href: href('access'), 'aria-label': isPublic ? t('Public access is on') : t('Public access is off') }, h('span', { class: `dot ${isPublic ? 'warning' : ''}` }), h('span', { class: 'text' }, isPublic ? t('Public: on') : t('Public: off'))));
}
function banners() {
  return [
    ['reconnecting', 'offline'].includes(state.connection) && h('div', { key: 'offline', class: 'banner danger', role: 'alert' }, icon('warning'), h('span', { class: 'grow' }, t('No connection to Sidegate. Trying again by itself. What you see may be out of date.')), button(t('Try now'), () => reloadEverything().then(() => set({ connection: 'online' }), () => {}), { small: true })),
    state.captureError && h('div', { key: 'capture', class: 'banner danger', role: 'alert' }, icon('warning'), h('span', { class: 'grow' }, t('A request could not be stored: {reason}', { reason: state.captureError })), linkButton(t('Open Settings'), href('settings'), { small: true }), button(t('Dismiss'), () => set({ captureError: null }), { small: true, kind: 'ghost' })),
    waiting() > 0 && state.route.name !== 'agents' && h('div', { key: 'approvals', class: 'banner', role: 'status' }, icon('mcp'), h('span', { class: 'grow' }, plural(waiting(), '{n} agent request is waiting for your decision.', '{n} agent requests are waiting for your decision.')), linkButton(t('Review'), href('agents', { tab: waitingTab() }), { small: true })),
  ];
}
function bottomNav(current) {
  const [home, hooks, mocks, tests] = NAV();
  const item = ([id, label, name, to]) => h('a', { key: id, href: to, 'aria-current': id === current ? 'page' : undefined }, icon(name, { w: 20 }), h('span', {}, label.split(' ')[0]));
  return h('nav', { class: 'bottom-nav', 'aria-label': t('Main') }, item(home), item(hooks), item(mocks), item(tests), h('a', { href: href('agents', { tab: waitingTab() }), 'aria-current': current === 'agents' ? 'page' : undefined }, icon('mcp', { w: 20 }), h('span', {}, t('Agents')), waiting() > 0 && h('span', { class: 'count small' }, waiting())), h('button', { type: 'button', onclick: openMore }, icon('kebab', { w: 20 }), h('span', {}, t('More'))));
}
function openMore() {
  openDialog({ render: (id) => dialogView({ id, title: t('More'), body: [workspaceSwitcher(id), h('nav', { class: 'stack tight' }, [['search', t('Search'), 'search', '#']].map(([key, label, name]) => h('button', { key, type: 'button', class: 'nav-link', onclick: () => { closeDialog(id); requestAnimationFrame(openPalette); } }, icon(name, { w: 18 }), h('span', { class: 'text' }, label))), [...NAV().filter(Boolean).slice(4), HELP()].map((item) => h('div', { key: item[0], onclick: () => closeDialog(id) }, navLink(item))))] }) });
}
function workspaceSwitcher(id) {
  return h('div', { class: 'stack tight' }, h('h3', {}, t('Workspace')), state.workspaces.map((item) => h('button', { key: item.id, type: 'button', class: 'ws-button', 'aria-pressed': String(item.id === state.workspace), onclick: () => { closeDialog(id); switchWorkspace(item.id); } }, workspaceBadge(item), h('span', { class: 'grow' }, item.name), item.id === state.workspace && icon('check'))));
}

// ---------------- screens ----------------
function notFound() {
  const { params } = state.route;
  const title = params.test ? t('This test no longer exists') : params.run ? t('This run no longer exists') : params.request ? t('This request no longer exists') : params.id ? t('This endpoint no longer exists') : t('This page does not exist');
  return h('div', { class: 'page' }, h('div', { class: 'card' }, empty(title, params.id ? t('It may have been deleted, or cleaned up by the history limits.') : null, params.request && state.endpoint && linkButton(t('Open its endpoint'), endpointHref(state.endpoint)), linkButton(t('Go to dashboard'), href('dashboard'), { kind: 'primary' }))));
}
function screen() {
  if (state.missing) return notFound();
  switch (state.route.name) {
    case 'dashboard': return dashboard();
    case 'webhooks': case 'mocks': return endpointList(state.route.name);
    case 'new': return createScreen();
    case 'endpoint': return endpointScreen(state.endpoint);
    case 'request': return requestScreen(state.endpoint);
    case 'compare': return compareScreen(state.endpoint);
    case 'access': return accessScreen();
    case 'agents': return agentsScreen();
    case 'settings': return settingsScreen();
    case 'help': return helpScreen();
    case 'tests': return testsScreen();
    case 'test-runs': return testRunsScreen();
    case 'test-environments': return environmentsScreen();
    case 'test': return testScreen();
    case 'test-run': return testRunScreen();
    default: return notFound();
  }
}
// One broken record must not take the whole page down.
function guarded(build) {
  try { return build(); }
  catch (error) {
    console.error(error);
    return h('div', { class: 'page', key: 'error' }, h('div', { class: 'card' }, empty(t('This screen could not be displayed'), error.message, button(t('Reload'), () => location.reload()), linkButton(t('Go to dashboard'), href('dashboard'), { kind: 'primary' }))));
  }
}
function signIn() {
  const send = async (event) => {
    event.preventDefault();
    api.setToken(state.signIn.value.trim());
    state.signIn = { value: '', busy: true };
    update();
    await start();
    if (state.signIn) { state.signIn.failed = true; update(); }
  };
  return h('main', { class: 'page narrow', style: 'padding-top:14vh' }, h('form', { class: 'card stack', onsubmit: send }, h('h1', {}, t('Sign in to Sidegate')), h('p', { class: 'muted' }, t('This Sidegate asks for the admin token. It is the value of SIDEGATE_ADMIN_TOKEN on the computer where it runs.')),
    h('div', { class: 'field' }, h('label', { for: 'token' }, t('Admin token')), input(state.signIn.value, (v) => { state.signIn.value = v; }, { type: 'password', autocomplete: 'current-password', mount: (el) => el.focus() })({ id: 'token', 'aria-invalid': state.signIn.failed ? 'true' : undefined })), state.signIn.failed && h('div', { class: 'error', role: 'alert' }, t('This token was not accepted.')), h('div', {}, h('button', { type: 'submit', class: 'btn primary', disabled: state.signIn.busy }, t('Sign in')))));
}

function app() {
  if (state.signIn) return signIn();
  if (state.bootError) return h('main', { class: 'page narrow', style: 'padding-top:14vh' }, h('div', { class: 'card' }, empty(t('Sidegate is not answering'), state.bootError, button(t('Try again'), () => start(), { kind: 'primary' }))));
  if (!state.ready) return loading();
  const current = section();
  return h('div', { class: `shell ${state.sidebarCollapsed ? 'collapsed' : ''}` },
    h('a', { class: 'skip', href: '#main', onclick: (event) => { event.preventDefault(); document.getElementById('main').focus(); } }, t('Skip to content')),
    sidebar(current),
    h('div', { class: 'main' }, topbar(), banners(), h('main', { id: 'main', tabindex: '-1', key: 'main' }, h('div', { key: `${state.route.name}|${state.route.params.id || state.route.params.test || state.route.params.run || state.route.params.kind || ''}|${state.route.params.request || ''}`, style: 'height:100%' }, guarded(screen)))),
    bottomNav(current));
}
function title() {
  const { endpoint, route } = state;
  const place = { dashboard: t('Dashboard'), webhooks: t('Webhooks'), mocks: t('Mock servers'), new: t('New'), access: t('Public access'), agents: t('AI agents'), settings: t('Settings'), help: t('How it works'), tests: t('Tests'), 'test-runs': t('Test runs'), 'test-environments': t('Environments'), test: state.test && state.test.name, 'test-run': state.testRun && state.testRun.label }[route.name] || (endpoint && endpoint.name) || '';
  return `${waiting() ? `(${waiting()}) ` : ''}${place ? `${place} · ` : ''}Sidegate`;
}
function paint() {
  render([app(), ...state.dialogs.map((dialog) => guardedDialog(dialog)), toasts()], root);
  document.title = title();
  syncPopup();
}
function guardedDialog(dialog) {
  try { return dialog.render(dialog.id); } catch (error) { console.error(error); return dialogView({ id: dialog.id, title: t('This screen could not be displayed'), body: note('danger', error.message) }); }
}

// ---------------- search and help ----------------
function openPalette() {
  if (state.dialogs.length) return;
  const view = { text: '', at: 0, endpoints: state.endpoints, requests: [] };
  let timer;
  const search = () => { clearTimeout(timer); const text = view.text.trim(); if (text.length < 2) { view.requests = []; return; } timer = setTimeout(() => api.get(`/search?q=${encodeURIComponent(text)}&limit=8`).then((found) => { if (view.text.trim() === text) { view.requests = found.requests; update(); } }, () => {}), 200); };
  // Endpoints of the other workspaces too: that is what a search is for.
  Promise.all(state.workspaces.map((item) => api.get(`/endpoints?workspace=${item.id}`))).then((lists) => { view.endpoints = lists.flat(); update(); }, () => {});
  openDialog({ render: (id) => {
    const leave = (run) => () => { closeDialog(id); run(); };
    const workspace = (item) => (state.workspaces.length > 1 ? (state.workspaces.find((w) => w.id === item.workspaceId) || {}).name : '');
    const all = [
      ...view.endpoints.map((item) => ({ key: item.id, icon: item.type === 'mock' ? 'mock' : 'webhook', label: item.name, detail: [protocolName(item), `/${item.slug}`, ...(view.text ? (item.routes || []).map((route) => route.path).filter((path) => path.includes(view.text.trim())).slice(0, 1) : []), workspace(item)].filter(Boolean).join(' · '), run: leave(() => { location.hash = `#/w/${encodeURIComponent(item.workspaceId)}/endpoints/${encodeURIComponent(item.id)}`; }) })),
      ...[...NAV().filter(Boolean), HELP()].map(([key, label, name, to]) => ({ key, icon: name, label, detail: t('Go to'), run: leave(() => { location.hash = to; }) })),
      ...(state.tests ? state.tests.tests : []).map((test) => ({ key: test.id, icon: 'flask', label: test.name, detail: [t('Test'), test.suite, ...test.tags.map((tag) => `#${tag}`)].filter(Boolean).join(' · '), run: leave(() => go('test', { test: test.id, part: '' })) })),
      { key: 'nt', icon: 'plus', label: t('New test'), detail: t('Create'), run: leave(() => newTest()) }, { key: 'rt', icon: 'play', label: t('Run all tests'), detail: t('Tests'), run: leave(() => runTests({}, { open: true })) },
      { key: 'nw', icon: 'plus', label: t('New webhook'), detail: t('Create'), run: leave(() => go('new', { kind: 'webhook' })) }, { key: 'nm', icon: 'plus', label: t('New mock'), detail: t('Create'), run: leave(() => go('new', { kind: 'mock' })) }, { key: 'na', icon: 'mcp', label: t('Connect an agent'), detail: t('Create'), run: leave(() => go('agents', { tab: 'connect' })) },
      { key: 'help', icon: 'keyboard', label: t('Shortcuts'), detail: t('Help'), run: leave(openHelp) },
    ];
    const hits = view.requests.map((item) => ({ key: item.id, found: item.excerpt && `…${item.excerpt.replace(/\s+/g, ' ').trim()}…`, icon: 'arrowRight', label: item.annotation || callName(item), detail: `${item.method} ${item.status} · ${item.endpointName} · ${relative(item.receivedAt)}`, run: leave(() => go('request', { id: item.endpointId, request: item.id })) }));
    const words = view.text.trim().toLowerCase().split(/\s+/);
    const found = all.filter((item) => words.every((word) => `${item.label} ${item.detail}`.toLowerCase().includes(word))).slice(0, 12).concat(hits);
    view.at = Math.max(0, Math.min(view.at, found.length - 1));
    const keys = (event) => { const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]; if (step) { event.preventDefault(); view.at = (view.at + step + found.length) % (found.length || 1); update(); } else if (event.key === 'Enter' && found[view.at]) { event.preventDefault(); found[view.at].run(); } };
    return dialogView({ id, title: t('Search'), className: 'palette', body: [
      h('input', { type: 'text', class: 'input', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette', 'aria-activedescendant': found[view.at] && `p-${found[view.at].key}`, 'aria-label': t('Search'), placeholder: t('Endpoint, page, action or text in a request'), value: view.text, oninput: (event) => { view.text = event.target.value; view.at = 0; search(); update(); }, onkeydown: keys }),
      h('div', { id: 'palette', role: 'listbox', 'aria-label': t('Results') }, found.map((item, i) => h('div', { key: item.key, id: `p-${item.key}`, role: 'option', class: 'list-row palette-item', style: 'cursor:pointer', 'aria-selected': String(i === view.at), onclick: item.run }, icon(item.icon), h('span', { class: 'name grow' }, h('span', { class: 'ellipsis', style: 'display:block' }, item.label), item.found && h('span', { class: 'ellipsis small muted mono', style: 'display:block' }, item.found)), h('span', { class: 'detail small muted ellipsis' }, item.detail)))), !found.length && h('p', { class: 'muted small', role: 'status' }, t('Nothing found'))] });
  } });
}
function openHelp() {
  if (state.dialogs.length) return;
  openDialog({ render: (id) => dialogView({ id, size: 'narrow', title: t('Shortcuts'), body: shortcutList() }) });
}
// Enter does not submit a form whose button is still painted as disabled.
document.addEventListener('keydown', settle, true);
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !event.shiftKey && !event.altKey) { event.preventDefault(); openPalette(); return; }
  if (event.ctrlKey || event.metaKey || event.altKey || state.dialogs.length || event.defaultPrevented) return;
  if (event.target.closest && event.target.closest('input, textarea, [role=combobox], [role=menu], [contenteditable]')) return;
  if (event.key === '?') { event.preventDefault(); openHelp(); return; }
  const list = document.getElementById('feed');
  if (!list) return;
  if (event.key === '/') { event.preventDefault(); document.getElementById('feed-search').focus(); }
  else if (event.key === 'p') { state.feed.paused = !state.feed.paused; if (!state.feed.paused) reloadEverything().catch(() => {}); update(); }
  else if (['j', 'k', 'x'].includes(event.key) && !list.contains(event.target)) { list.focus({ preventScroll: true }); list.dispatchEvent(new KeyboardEvent('keydown', { key: event.key })); }
});

// ---------------- navigation ----------------
let shownHash = location.hash;
let returning = false;
async function navigate() {
  if (returning) { returning = false; return; }
  const route = parseHash(location.hash);
  const own = ({ params }) => (params.id ? `ep-${params.id}-` : params.test ? `test-${params.test}-` : null);
  const leaving = own(state.route) && own(state.route) !== own(route) ? own(state.route) : null;
  const dirty = leaving && Object.entries(state.forms).some(([key, entry]) => key.startsWith(leaving) && isDirty(entry));
  if (dirty) {
    const target = location.hash;
    returning = true;
    location.hash = shownHash;
    confirm({ title: t('Leave without saving?'), text: t('Your changes to {name} have not been saved.', { name: state.endpoint ? state.endpoint.name : state.test ? state.test.name : '' }), action: t('Leave'), danger: true, run: () => { forgetForms(leaving); location.hash = target; } });
    return;
  }
  if (leaving) forgetForms(leaving);
  shownHash = location.hash;
  const moved = state.route.name !== route.name || state.route.params.id !== route.params.id || state.route.params.test !== route.params.test;
  await enter(route);
  shownHash = location.hash;
  if (moved && !state.dialogs.length) { const main = document.getElementById('main'); if (main) main.scrollTop = 0; if (main && !main.contains(document.activeElement)) main.focus({ preventScroll: true }); }
}
addEventListener('hashchange', navigate);
addEventListener('beforeunload', (event) => { if (anyDirty()) event.preventDefault(); });
addEventListener('pagehide', () => { flushDeletes(); });
setInterval(() => { if (!document.hidden && state.ready) update(); }, 30_000); // relative times

// ---------------- start ----------------
api.onOutcome((error) => {
  if (error && error.code === 'unauthenticated') { if (!state.signIn) set({ signIn: { value: '' } }); }
  else if (error && error.code === 'offline' && state.connection === 'online') set({ connection: 'offline' });
  else if (state.connection === 'offline' && (!error || error.status)) set({ connection: 'online' });
});
let connected = false;
async function start() {
  try {
    const route = parseHash(location.hash);
    if (route.workspace) state.workspace = route.workspace;
    await loadState();
    await Promise.all([loadEndpoints(), loadApprovals(), loadAgents()]);
    Object.assign(state, { ready: true, signIn: null, bootError: null });
    if (!connected) {
      connected = true;
      let before = '';
      connect({ onEvent: onLive, onStatus: (status) => { const back = before === 'reconnecting' && status === 'online'; before = status; set({ connection: status }); if (back) reloadEverything().catch(() => {}); } });
    }
    await navigate();
  } catch (error) {
    if (error.code !== 'unauthenticated') state.bootError = describe(error);
    else if (state.signIn) state.signIn.busy = false;
  }
  update();
}
onUpdate(paint);
beforeAction(settle);
update();
start();
