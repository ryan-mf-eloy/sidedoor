// Dashboard, webhook and mock lists, and creating endpoints and workspaces.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { number, plural, relative, t } from '../core/i18n.js';
import { edit, form, forgetForms, isDirty, mutate, openDialog, set, state, submit, toast, update } from '../core/store.js';
import { go, href, loadDashboard, loadEndpoints, loadState } from '../core/data.js';
import { loadTests } from '../core/tests.js';
import { badge, button, callName, code, codeEditor, confirm, copyButton, copyIcon, dialogView, empty, field, fold, icon, input, isCall, linkButton, method, METHODS, moreMenu, originBadge, outcome, protocolName, saveBar, searchInput, segmented, select, status, suggest, toggle } from '../components/base.js';
import { importScreen, mockStart, packScreen } from './import.js';
import { sdlCheck } from './realtime.js';
import { emptyWay, newFlow, wayCard } from './how.js';
import { bareName, exampleBody, examplePath, paramsOf, pathHint, routesOf, suggestionsFor } from './mock.js';
import { freeWorkflowName } from '../core/workflows.js';
import { WORKSPACE_COLORS, WORKSPACE_ICONS, workspaceColor, workspaceIcon } from '../components/icons.js';

export const endpointHref = (endpoint) => href('endpoint', { id: endpoint.id, tab: '' });
export function endpointUrl(endpoint) {
  const { urls } = endpoint;
  if (endpoint.protocol === 'websocket') return urls.websocket.public || urls.websocket.local;
  return urls.public || urls.local;
}

export const PROVIDERS = [['custom', 'Custom'], ['stripe', 'Stripe'], ['github', 'GitHub'], ['shopify', 'Shopify'], ['slack', 'Slack'], ['twilio', 'Twilio'], ['meta', 'Meta / WhatsApp'], ['mercadopago', 'Mercado Pago'], ['pagbank', 'PagBank'], ['woovi', 'Woovi'], ['discord', 'Discord'], ['standard', 'Standard Webhooks']];
// Same rule as the server, without turning "ção" into "o".
export const slugify = (text) => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// ---------------- dashboard ----------------
// A mock that answers and calls back, the webhook it calls, and a test of both: one
// call goes through all of it. What was added is remembered, to be taken out again.
const SAMPLE = 'sidegate.sample';
const sampleOf = () => { try { const found = JSON.parse(localStorage.getItem(SAMPLE)); return found && found.workspace === state.workspace && state.endpoints.some((item) => item.id === found.mock) ? found : null; } catch { return null; } };
async function loadSample() {
  const done = await mutate(async () => {
    const hook = await api.post('/endpoints', { type: 'inspector', name: t('Shop webhook (sample)'), slug: 'sample-shop', workspaceId: state.workspace });
    const mock = await api.post('/endpoints', { type: 'mock', name: t('Payments API (sample)'), slug: 'sample-payments', workspaceId: state.workspace, method: 'POST', path: '/charges', scenarios: [{ name: 'Approved', status: 201, body: '{\n  "id": "ch_{{randomInt 1000 9999}}",\n  "status": "paid",\n  "amount": {{request.body.amount}}\n}' }, { name: 'Declined', status: 402, body: '{\n  "error": "card_declined"\n}' }] });
    await api.post(`/scenarios/${mock.scenarios[0].id}/events`, { name: 'payment.confirmed', request: { method: 'POST', url: hook.urls.local, payload: '{\n  "type": "payment.confirmed",\n  "charge": "{{response.body.id}}"\n}', contentType: 'application/json' }, schedule: { delayMs: 300 } });
    const call = await api.post('/events/send', { endpointId: mock.id, method: 'POST', path: '/charges', body: '{"amount": 4990, "currency": "usd"}' });
    const test = await api.post('/tests', { workspaceId: state.workspace, name: t('A payment is approved and confirmed (sample)'), steps: [
      { name: t('Pay'), request: `POST {{sidegate}}/${mock.slug}/charges`, body: { amount: 4990 }, checks: [{ status: 201 }, { 'body.status': 'paid' }], save: { chargeId: 'body.id' } },
      { name: t('The shop is told'), expect: hook.slug, where: [{ when: 'body', key: 'charge', value: '{{chargeId}}' }], exactly: 1, watch: '200ms' },
    ] });
    const workflow = await api.post('/workflows', { workspaceId: state.workspace, name: freeWorkflowName(t('Payment, from charge to webhook (sample)')), testIds: [test.id] });
    localStorage.setItem(SAMPLE, JSON.stringify({ workspace: state.workspace, mock: mock.id, hook: hook.id, test: test.id, workflow: workflow.id, call: call.requestId }));
    return true;
  }, { busy: 'sample', done: t('Sample data added.') });
  if (done) await Promise.all([loadEndpoints(), loadState(), loadDashboard(), loadTests()]);
}
const removeSample = (sample) => mutate(async () => {
  for (const path of [...(sample.workflow ? [`/workflows/${sample.workflow}`] : []), `/tests/${sample.test}`, `/endpoints/${sample.mock}`, `/endpoints/${sample.hook}`]) await api.del(path).catch((error) => { if (error.status !== 404) throw error; });
  localStorage.removeItem(SAMPLE);
  await Promise.all([loadEndpoints(), loadState(), loadDashboard(), loadTests()]);
}, { busy: 'sample', done: t('Sample data removed') });
function sampleCard(sample) {
  const look = (icon_, title, text, to) => h('a', { class: 'choice', href: to }, icon(icon_, { w: 20 }), h('span', {}, h('span', { class: 'strong' }, title), h('br', {}), h('span', { class: 'muted small' }, text)));
  return h('section', { class: 'card stack' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('Look around in the sample')), h('p', { class: 'small muted' }, t('A shop pays through a payments API that does not exist, and is told when the payment is confirmed.'))), button(t('Remove sample data'), () => confirm({ title: t('Remove the sample data?'), text: t('The mock, the webhook and the test of the sample are deleted, with their requests and everything you changed in them.'), action: t('Remove'), danger: true, run: () => removeSample(sample) }), { small: true, icon: 'trash', disabled: state.busy.sample })),
    h('div', { class: 'ways' }, look('mock', t('See a mock answer'), t('A call to the payments API, and what it answered.'), sample.call ? href('request', { id: sample.mock, request: sample.call }, { tab: 'response' }) : href('endpoint', { id: sample.mock, tab: 'overview' })),
      look('webhook', t('See a webhook that came in'), t('The confirmation the shop received afterwards.'), href('endpoint', { id: sample.hook, tab: 'traffic' })),
      look('flask', t('Run a test'), t('It pays, and checks that the shop was told once.'), href('test', { test: sample.test, part: '' })),
      sample.workflow && look('flow', t('See the whole flow'), t('The test and what it calls, on one canvas.'), href('workflow', { workflow: sample.workflow }))));
}
// First what one can do here; then, with an endpoint, the way to its first request.
function onboarding() {
  const { endpoints, activity } = state;
  const [first] = endpoints;
  if (!first) return [
    h('div', { class: 'row wrap' }, h('p', { class: 'muted grow', style: 'flex-basis:320px;padding-right:8%' }, t('Sidegate stands between your app and the services it talks to, so that you can build and test an integration before the real service is ready. Everything stays on this computer.')), button(state.busy.sample ? t('Adding…') : t('Load sample data'), loadSample, { disabled: state.busy.sample })),
    h('div', { class: 'ways' }, ['webhook', 'mock', 'test'].map(wayCard)),
  ];
  const step = (done, title, ...content) => h('li', { class: done ? 'done' : '' }, h('div', { class: 'stack tight grow' }, h('h3', {}, title), content));
  return h('section', { class: 'card stack' },
    h('h2', {}, t('Next: a first request')),
    h('ol', { class: 'steps' },
      step(true, t('{name} is ready', { name: first.name })),
      step(activity.length > 0, t('Send it a request'), !activity.length && needsSignature(first) && h('div', {}, linkButton(t('Open {name}', { name: first.name }), endpointHref(first), { small: true })), !activity.length && !needsSignature(first) && [code(sampleCurl(first), { language: 'shell', id: 'onboarding', copy: false }), h('div', {}, copyButton(sampleCurl(first), 'onb', { label: t('Copy command') }))]),
      step(false, t('Look at the result'), h('p', { class: 'muted small' }, t('It appears here at once, with its content and what happened to it.')), h('div', {}, linkButton(t('Open {name}', { name: first.name }), endpointHref(first), { small: true })))));
}
// A command typed by hand cannot sign a request.
export const needsSignature = (endpoint) => !!(endpoint.config.hmac.enabled && endpoint.config.hmac.reject);
// What the mock reads from a request, if it does.
const sampleBody = (endpoint) => { const body = endpoint.type === 'mock' && endpoint.protocol === 'http' && routesOf(endpoint)[0] && exampleBody(routesOf(endpoint)[0]); try { return body ? JSON.stringify(JSON.parse(body)) : '{"type":"test.event","id":"evt_1"}'; } catch { return '{"type":"test.event","id":"evt_1"}'; } };
export function sampleCurl(endpoint) {
  const url = endpoint.type === 'mock' && endpoint.protocol === 'http' ? `${endpoint.urls.local}${endpoint.path === '/' ? '' : examplePath(endpoint.path)}` : endpoint.urls.local;
  if (endpoint.protocol === 'graphql') return `curl -X POST ${url} \\\n  -H 'content-type: application/json' \\\n  -d '{"query":"{ __typename }"}'`;
  if (endpoint.protocol === 'websocket') return `npx wscat -c ${endpoint.urls.websocket.local}`;
  if (endpoint.protocol === 'socketio') return `// npm install socket.io-client\nio('${endpoint.urls.socketio.local}${endpoint.urls.socketio.namespace}', { path: '${endpoint.urls.socketio.path}' })`;
  const verb = endpoint.type === 'mock' ? endpoint.method || 'POST' : 'POST';
  const auth = endpoint.config.auth.enabled && endpoint.config.auth.method === 'bearer' ? ` \\\n  -H 'authorization: Bearer <token>'` : '';
  return `curl -X ${verb} ${url}${auth}${['GET', 'HEAD'].includes(verb) ? '' : ` \\\n  -H 'content-type: application/json' \\\n  -d '${sampleBody(endpoint).replaceAll("'", "'\\''")}'`}`;
}

function chart(series, period) {
  const max = Math.max(1, ...series);
  const width = 600 / series.length;
  return h('svg', { class: 'chart', viewBox: '0 0 600 130', preserveAspectRatio: 'none', role: 'img', 'aria-label': t('Requests over time: {total} in the period, at most {max} per bar', { total: number(series.reduce((a, b) => a + b, 0)), max: number(max) }) },
    series.map((value, i) => { const size = value ? Math.max(3, (value / max) * 124) : 1; return h('rect', { key: `${period}${i}`, x: i * width + 1, y: 130 - size, width: Math.max(1, width - 3), height: size }, h('title', {}, plural(value, '{n} request', '{n} requests'))); }));
}
export function dashboard() {
  const { counts, overview, activity, endpoints } = state;
  const stat = (label, value, to, aside) => h('a', { class: 'card card-link', href: to }, h('div', { class: 'row small' }, h('span', { class: 'muted grow' }, label), aside), h('div', { class: 'stat' }, number(value || 0)));
  const tests = state.tests ? state.tests.tests : [];
  const failing = tests.filter((test) => test.last && test.last.status === 'failed').length;
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', { class: 'grow' }, t('Dashboard')), endpoints.length > 0 && [linkButton(t('New webhook'), href('new', { kind: 'webhook' }), { icon: 'plus' }), linkButton(t('New mock'), href('new', { kind: 'mock' }), { icon: 'plus' }), linkButton(t('Tests'), href('tests'), { icon: 'flask' })]),
    (!endpoints.length || !activity.length) && onboarding(), sampleOf() && sampleCard(sampleOf()),
    endpoints.length > 0 && h('div', { class: 'grid3' }, stat(t('Webhooks'), counts.webhooks, href('webhooks')), stat(t('Mock servers'), counts.mocks, href('mocks')), tests.length > 0 && stat(t('Tests'), tests.length, href('tests'), failing > 0 && badge(t('{n} failing', { n: number(failing) }), 'danger')), stat(t('Requests stored'), counts.totalRequests, href('settings'))),
    overview && (overview.total > 0 || activity.length > 0) && h('section', { class: 'card stack' },
      h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, t('Traffic')), segmented(t('Period'), state.overviewPeriod, [['24h', '24h'], ['7d', t('7 days')], ['30d', t('30 days')]], (period) => { state.overviewPeriod = period; loadDashboard(); update(); })),
      chart(overview.series, overview.period),
      h('div', { class: 'chart-axis small muted', 'aria-hidden': 'true' }, h('span', {}, { '24h': t('24 hours ago'), '7d': t('7 days ago'), '30d': t('30 days ago') }[overview.period]), h('span', {}, t('now'))),
      h('div', { class: 'row wrap small' }, h('span', { class: 'strong' }, plural(overview.total, '{n} request', '{n} requests')), badge(`2xx ${number(overview.statusBreakdown.ok)}`, 'success'), badge(`4xx ${number(overview.statusBreakdown.clientError)}`, overview.statusBreakdown.clientError ? 'warning' : ''), badge(`5xx ${number(overview.statusBreakdown.serverError)}`, overview.statusBreakdown.serverError ? 'danger' : ''))),
    activity.length > 0 && h('section', { class: 'stack tight' }, h('h2', {}, t('Latest requests')),
      h('div', { class: 'card flush' }, activity.map((item) => h('a', { key: item.id, class: 'list-row', href: href('request', { id: item.endpointId, request: item.id }) },
        method(item.method), h('span', { class: 'grow ellipsis' }, callName(item), isCall(item) && item.event && h('span', { class: 'muted' }, ` · ${item.event}`)), originBadge(item), h('span', { class: 'muted small ellipsis wide-only', style: 'max-width:28%' }, item.epName), outcome(item), status(item.status), h('span', { class: 'muted small nowrap wide-only' }, relative(item.receivedAt)))))));
}

// ---------------- lists ----------------
export function endpointMenu(endpoint, extra = []) {
  return moreMenu(t('More actions for {name}', { name: endpoint.name }), [
    { label: t('Edit name and address'), icon: 'edit', run: () => editEndpoint(endpoint) },
    { label: t('Download its configuration'), icon: 'download', run: () => mutate(() => api.download(`/config?workspace=${endpoint.workspaceId}&endpoint=${endpoint.slug}`, `${endpoint.slug}.yaml`), { done: t('Downloaded') }) },
    ...extra, null,
    { label: endpoint.type === 'mock' ? t('Delete this mock…') : t('Delete this webhook…'), icon: 'trash', danger: true, run: () => deleteEndpoint(endpoint) },
  ]);
}
function deleteEndpoint(endpoint) {
  confirm({
    title: t('Delete {name}?', { name: endpoint.name }), danger: true, action: t('Delete endpoint'),
    text: endpoint.requestCount ? t('Its address stops answering and {n} stored requests are deleted. This cannot be undone.', { n: number(endpoint.requestCount) }) : t('Its address stops answering. This cannot be undone.'),
    run: async () => { if (await mutate(() => api.del(`/endpoints/${endpoint.id}`), { done: t('Endpoint deleted') })) { forgetForms(`ep-${endpoint.id}`); await Promise.all([loadEndpoints(), loadState()]); if (state.route.params.id === endpoint.id) go(endpoint.type === 'mock' ? 'mocks' : 'webhooks'); } },
  });
}
function projectSelect(value, onpick) {
  return field(t('Project'), suggest(value || '', onpick, state.projects.map((item) => item.name), { placeholder: t('Optional. Pick one or type a new name') }), { hint: t('Only a heading in the list.') });
}
function editEndpoint(endpoint) {
  const key = `ep-${endpoint.id}-identity`;
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, { name: endpoint.name, slug: endpoint.slug, projectName: endpoint.project ? endpoint.project.name : '' });
    const { value, errors } = entry;
    const save = async () => {
      if (await submit(entry, () => api.patch(`/endpoints/${endpoint.id}`, { name: value.name, slug: value.slug, ...(value.projectName.trim() ? { projectName: value.projectName } : { projectId: null }) }).then(() => undefined))) {
        state.dialogs = state.dialogs.filter((item) => item.id !== id);
        await Promise.all([loadEndpoints(), state.endpoint && api.get(`/endpoints/${endpoint.id}`).then((fresh) => set({ endpoint: state.endpoint && fresh }))]);
        toast(t('Saved'), { kind: 'success' });
      }
    };
    return dialogView({ id, title: t('Edit {name}', { name: endpoint.name }), dirty: () => isDirty(entry), body: h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); } },
      field(t('Name'), input(value.name, (v) => edit(entry, (f) => { f.name = v; })), { error: errors.name }),
      field(t('Address'), input(value.slug, (v) => edit(entry, (f) => { f.slug = v; }), { mono: true, onblur: () => edit(entry, (f) => { f.slug = slugify(f.slug); }) }), { error: errors.slug, hint: `${state.baseUrls.local}/${slugify(value.slug)}` }),
      value.slug !== endpoint.slug && h('p', { class: 'small t-warning' }, t('The old address stops working as soon as you save.')),
      projectSelect(value.projectName, (v) => edit(entry, (f) => { f.projectName = v; })),
      saveBar(entry, save, { always: true })) });
  } });
}

function endpointCard(endpoint) {
  const url = endpointUrl(endpoint);
  return h('li', { key: endpoint.id, class: 'card endpoint-card' },
    h('div', { class: 'row' }, h('a', { class: 'title grow ellipsis', href: endpointHref(endpoint) }, endpoint.name), h('span', { class: 'above' }, endpointMenu(endpoint))),
    h('div', { class: 'row above' }, h('code', { class: 'grow ellipsis small muted' }, url.replace(/^https?:\/\//, '')), copyIcon(url, `card-${endpoint.id}`, t('Copy URL of {name}', { name: endpoint.name }))),
    h('div', { class: 'row wrap' },
      endpoint.type === 'mock' && badge(protocolName(endpoint)),
      endpoint.type === 'mock' && endpoint.protocol === 'http' && badge(endpoint.routes && endpoint.routes.length ? plural(endpoint.routes.length + 1, '{n} route', '{n} routes') : `${endpoint.method} ${endpoint.path}`),
      endpoint.config.auth.enabled && badge(t('Authentication'), 'success'), endpoint.signed && badge(t('Signature · {provider}', { provider: t((PROVIDERS.find(([id]) => id === endpoint.provider) || [0, endpoint.provider])[1]) }), 'success'),
      endpoint.forwardTarget && badge(t('Forwards'), 'info')),
    h('div', { class: 'small muted' }, endpoint.requestCount ? `${plural(endpoint.requestCount, '{n} request', '{n} requests')} · ${relative(endpoint.lastActivity)}` : endpoint.lastActivity ? relative(endpoint.lastActivity) : t('No traffic yet')));
}
export function endpointList(kind) {
  const mocks = kind === 'mocks';
  const all = state.endpoints.filter((item) => (mocks ? item.type === 'mock' || item.protocol !== 'http' : item.type === 'inspector' && item.protocol === 'http'));
  const search = state.listSearch.trim().toLowerCase();
  const shown = all.filter((item) => (!search || `${item.name} ${item.slug} ${item.path || ''} ${(item.routes || []).map((route) => route.path).join(' ')} ${item.project ? item.project.name : ''}`.toLowerCase().includes(search)) && (!mocks || state.protocolFilter === 'all' || item.protocol === state.protocolFilter));
  const groups = Map.groupBy(shown, (item) => (item.project ? item.project.name : ''));
  const title = mocks ? t('Mock servers') : t('Webhooks');
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', { class: 'grow' }, title), linkButton(mocks ? t('New mock') : t('New webhook'), href('new', { kind: mocks ? 'mock' : 'webhook' }), { kind: 'primary', icon: 'plus' })),
    all.length > 0 && h('div', { class: 'row wrap' },
      h('div', { style: 'flex:1 1 220px;max-width:360px' }, searchInput(t('Search by name, address or project'), state.listSearch, (v) => set({ listSearch: v }), { 'aria-label': t('Search') })),
      mocks && segmented(t('Protocol'), state.protocolFilter, [['all', t('All')], ['http', 'HTTP'], ['websocket', 'WebSocket'], ['socketio', 'Socket.IO'], ['graphql', 'GraphQL']], (value) => set({ protocolFilter: value }))),
    !all.length && (mocks
      ? emptyWay('mock', t('Your app needs an API? Imitate it'), t('A mock answers like the API you depend on, so you can build and test without it. You decide what it says, and when it fails.'), linkButton(t('Create a mock'), href('new', { kind: 'mock' }), { kind: 'primary', icon: 'plus' }), linkButton(t('Import OpenAPI, Postman or HAR'), href('new', { kind: 'import' }), { icon: 'upload' }), linkButton(t('Take a ready-made one'), href('new', { kind: 'pack' })))
      : emptyWay('webhook', t('See what a service sends you'), t('A webhook gives you an address to register with a provider. Everything it sends appears here, and can go on to your app.'), linkButton(t('Create a webhook'), href('new', { kind: 'webhook' }), { kind: 'primary', icon: 'plus' }))),
    all.length > 0 && !shown.length && empty(t('Nothing matches your search'), null, button(t('Clear filters'), () => set({ listSearch: '', protocolFilter: 'all' }))),
    [...groups].sort(([a], [b]) => (a === '') - (b === '') || a.localeCompare(b)).map(([name, items]) => h('section', { key: name || '-', class: 'stack tight' },
      (groups.size > 1 || name) && h('div', { class: 'row' }, h('h2', {}, name || t('No project')), name && projectMenu(items[0].project)),
      h('ul', { class: 'cards' }, items.map(endpointCard)))));
}
function projectMenu(project) {
  return moreMenu(t('More actions for {name}', { name: project.name }), [
    { label: t('Rename'), icon: 'edit', run: () => {
      const key = `project-${project.id}`;
      delete state.forms[key];
      openDialog({ render: (id) => {
        const entry = form(key, { name: project.name });
        const save = async () => { if (await submit(entry, (value) => api.patch(`/projects/${project.id}`, value).then(() => undefined))) { state.dialogs = state.dialogs.filter((d) => d.id !== id); await loadEndpoints(); } };
        return dialogView({ id, size: 'narrow', title: t('Rename project'), dirty: () => isDirty(entry), body: h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); save(); } }, field(t('Name'), input(entry.value.name, (v) => edit(entry, (f) => { f.name = v; })), { error: entry.errors.name }), saveBar(entry, save, { always: true })) });
      } });
    } },
    { label: t('Delete…'), icon: 'trash', danger: true, run: () => confirm({ title: t('Delete the project {name}?', { name: project.name }), text: t('Its endpoints are kept, without a project.'), action: t('Delete project'), danger: true, run: async () => { if (await mutate(() => api.del(`/projects/${project.id}`))) await loadEndpoints(); } }) },
  ]);
}

// ---------------- create ----------------
const DEFAULT_SDL = 'type Query {\n  health: String\n}';
export function createScreen() {
  if (state.route.params.kind === 'import') return importScreen();
  if (state.route.params.kind === 'pack') return packScreen();
  const mock = state.route.params.kind === 'mock';
  const entry = form(`new-${mock ? 'mock' : 'webhook'}`, { name: '', slug: '', touched: false, projectName: '', protocol: 'http', method: 'GET', path: '/', pathMode: 'exact', status: 200, body: '{\n  "ok": true\n}', auth: 'none', authToken: '', authUser: '', authPass: '', validate: false, provider: 'stripe', hmacSecret: '', forwardTarget: '', sdl: DEFAULT_SDL });
  const { value, errors } = entry;
  const change = (key) => (v) => edit(entry, (f) => { f[key] = v; });
  const http = value.protocol === 'http';
  const slug = value.touched ? slugify(value.slug) : slugify(value.name);
  const save = async (event) => {
    if (event) event.preventDefault();
    const common = { name: value.name, slug: slug || undefined, workspaceId: state.workspace, projectName: value.projectName || undefined };
    const body = !mock
      ? { ...common, type: 'inspector', validate: value.validate, ...(value.validate ? { provider: value.provider, hmacSecret: value.hmacSecret || undefined } : {}), forwardTarget: value.forwardTarget || undefined }
      : http ? { ...common, type: 'mock', method: value.method, path: value.path, pathMode: value.pathMode, status: value.status, body: value.body, auth: value.auth, authToken: value.authToken, authUser: value.authUser, authPass: value.authPass }
        : { ...common, type: 'mock', protocol: value.protocol, sdl: value.protocol === 'graphql' ? value.sdl : undefined };
    let created;
    if (!slug && value.name.trim()) entry.errors = {};
    if (await submit(entry, async () => { created = await api.post('/endpoints', body); return undefined; })) {
      delete state.forms[`new-${mock ? 'mock' : 'webhook'}`];
      await Promise.all([loadEndpoints(), loadState()]);
      go('endpoint', { id: created.id, tab: 'overview' });
    } else requestAnimationFrame(() => { const bad = document.querySelector('[aria-invalid=true]'); if (bad) bad.focus(); });
  };
  const address = `${state.baseUrls.local}/${slug || '…'}${mock && http && value.path !== '/' ? value.path : ''}`;
  const known = new Set(['name', 'slug', 'path', 'body', 'status', 'forwardTarget', 'sdl']);
  const others = Object.entries(errors).filter(([key]) => !known.has(key));
  return h('div', { class: 'page' }, h('h1', {}, mock ? t('New mock') : t('New webhook')), mock && mockStart('mock'), h('div', { class: 'with-aside' },
    h('form', { class: 'stack loose', onsubmit: save },
      mock && h('div', { class: 'field' }, h('span', { class: 'label' }, t('Protocol')), h('div', { class: 'grid2', role: 'radiogroup', 'aria-label': t('Protocol') }, [['http', 'HTTP', t('Fixed answers for a method and path')], ['websocket', 'WebSocket', t('Scripted conversations')], ['socketio', 'Socket.IO', t('Events and acknowledgements')], ['graphql', 'GraphQL', t('A schema with example answers')]].map(([id, label, text]) => h('button', { key: id, type: 'button', role: 'radio', 'aria-checked': value.protocol === id ? 'true' : 'false', class: 'choice', onclick: () => change('protocol')(id) }, h('span', {}, h('span', { class: 'strong' }, label), h('br', {}), h('span', { class: 'muted small' }, text)))))),
      field(t('Name'), input(value.name, change('name'), { autofocus: true, placeholder: mock ? t('e.g. Payments API') : t('e.g. Stripe'), mount: (el) => el.focus() }), { error: errors.name }),
      field(t('Address'), input(value.touched ? value.slug : slug, (v) => edit(entry, (f) => { f.slug = v; f.touched = true; }), { mono: true, onblur: () => edit(entry, (f) => { if (f.touched) f.slug = slugify(f.slug); }) }), { error: errors.slug, hint: address }),
      mock && http && [
        h('div', { class: 'grid2' }, field(t('Method'), select(value.method, METHODS, change('method'))), field(t('Path'), input(value.path, change('path'), { mono: true }), { error: errors.path, hint: pathHint(value.path) })),
        field(t('Status'), input(value.status, change('status'), { type: 'number', min: 200, max: 599 }), { error: errors.status }),
        h('div', { class: 'field' }, h('span', { class: 'label' }, t('Response body')), codeEditor(value.body, change('body'), { key: `nb-${paramsOf(value.path).join()}`, label: t('Response body'), suggestions: suggestionsFor(value.path) }), bareName(value.body), errors.body && h('div', { class: 'error', role: 'alert' }, t(errors.body))),
        fold(t('Authentication and path options'), h('div', { class: 'stack' },
          h('div', { class: 'grid2' }, field(t('Authentication'), select(value.auth, [['none', t('None')], ['bearer', 'Bearer'], ['apikey', 'API key'], ['basic', 'Basic']], change('auth'))),
            field(t('Path matches'), select(value.pathMode, [['exact', t('Exactly this path')], ['prefix', t('This path and everything below it')]], change('pathMode')))),
          ['bearer', 'apikey'].includes(value.auth) && field(t('Token callers must send'), input(value.authToken, change('authToken'), { mono: true })),
          value.auth === 'basic' && h('div', { class: 'grid2' }, field(t('User'), input(value.authUser, change('authUser'))), field(t('Password'), input(value.authPass, change('authPass'))))), { open: value.auth !== 'none' || value.pathMode !== 'exact' }),
      ],
      mock && value.protocol === 'graphql' && h('div', { class: 'field' }, h('span', { class: 'label' }, t('Schema')), codeEditor(value.sdl, (v, editor) => { change('sdl')(v); sdlCheck(v, editor); }, { language: 'graphql', rows: 9, label: t('Schema'), onready: (editor) => sdlCheck(editor.value, editor) }), errors.sdl && h('div', { class: 'error', role: 'alert' }, errors.sdl)),
      !mock && [
        toggle(t('Verify signatures'), value.validate, () => change('validate')(!value.validate), { hint: t('Refuse requests the provider did not sign.') }),
        value.validate && h('div', { class: 'grid2' }, field(t('Provider'), select(value.provider, PROVIDERS, change('provider'))), field(t('Signing secret'), input(value.hmacSecret, change('hmacSecret'), { mono: true, type: 'password', autocomplete: 'new-password' }), { hint: t('You can add it later, once the provider shows it. Until then every request is refused.') })),
        field(t('Forward to'), input(value.forwardTarget, change('forwardTarget'), { mono: true, placeholder: 'http://localhost:3000/webhook' }), { error: errors.forwardTarget, hint: t('Optional. Your app receives every request too.') }),
      ],
      projectSelect(value.projectName, change('projectName')),
      others.length > 0 && h('div', { class: 'error', role: 'alert' }, others.map(([key, message]) => `${key}: ${t(message)}`).join(' · ')),
      entry.failed && !Object.keys(errors).length && h('div', { class: 'error', role: 'alert' }, entry.failed),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn primary', disabled: entry.saving }, entry.saving ? t('Creating…') : mock ? t('Create mock') : t('Create webhook')), linkButton(t('Cancel'), href(mock ? 'mocks' : 'webhooks'), { kind: 'ghost' }))),
    h('aside', { class: 'card inset stack' }, h('h2', {}, t('What will happen')), newFlow(value, mock, address))));
}

// ---------------- workspaces ----------------
export const workspaceBadge = (workspace) => h('span', { class: 'ws-icon', style: `background:${workspaceColor(workspace.color)}`, html: workspaceIcon(workspace.icon), 'aria-hidden': 'true' });
export async function switchWorkspace(id) {
  if (id === state.workspace) return;
  state.workspace = id;
  Object.assign(state, { endpoints: [], workflows: null, links: null, projects: [], activity: [], overview: null, endpoint: null, listSearch: '' });
  go('dashboard');
  // Also the default for new tabs and for tools that name no workspace.
  await mutate(() => api.post(`/workspaces/${id}/activate`));
  await Promise.all([loadEndpoints(), loadState(), loadDashboard()]);
}
export function editWorkspace(workspace = null) {
  const key = `workspace-${workspace ? workspace.id : 'new'}`;
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, workspace ? { name: workspace.name, icon: workspace.icon, color: workspace.color } : { name: '', icon: 'box', color: WORKSPACE_COLORS[0] });
    const { value, errors } = entry;
    const pick = (field_, v) => edit(entry, (f) => { f[field_] = v; });
    const save = async () => {
      let created;
      if (!await submit(entry, async (body) => { created = await (workspace ? api.patch(`/workspaces/${workspace.id}`, body) : api.post('/workspaces', body)); })) return;
      state.dialogs = state.dialogs.filter((item) => item.id !== id);
      await loadState();
      if (!workspace) await switchWorkspace(created.id);
    };
    return dialogView({ id, size: 'narrow', title: workspace ? t('Edit workspace') : t('New workspace'), dirty: () => isDirty(entry), body: h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); } },
      field(t('Name'), input(value.name, (v) => pick('name', v), { placeholder: t('e.g. A client or an environment') }), { error: errors.name }),
      h('div', { class: 'row wrap', role: 'group', 'aria-label': t('Icon') }, WORKSPACE_ICONS.map((name) => h('button', { key: name, type: 'button', class: 'btn icon', 'aria-label': name, 'aria-pressed': String(value.icon === name), style: value.icon === name ? 'border-color:var(--accent)' : '', onclick: () => pick('icon', name), html: workspaceIcon(name, { stroke: 'currentColor' }) }))),
      h('div', { class: 'row wrap', role: 'group', 'aria-label': t('Color') }, WORKSPACE_COLORS.map((color) => h('button', { key: color, type: 'button', class: 'ws-icon', 'aria-label': color, 'aria-pressed': String(value.color === color), style: `background:${color};outline:${value.color === color ? '2px solid var(--accent)' : 'none'};outline-offset:2px`, onclick: () => pick('color', color) }))),
      saveBar(entry, save, { label: workspace ? t('Save changes') : t('Create workspace'), always: true })) });
  } });
}
export function deleteWorkspace(workspace) {
  confirm({ title: t('Delete the workspace {name}?', { name: workspace.name }), text: t('All its endpoints, mocks and stored requests are deleted with it. This cannot be undone.'), action: t('Delete workspace'), danger: true, run: async () => {
    const result = await mutate(() => api.del(`/workspaces/${workspace.id}`), { done: t('Workspace deleted') });
    if (!result) return;
    state.workspace = null;
    await loadState();
    await Promise.all([loadEndpoints(), loadDashboard()]);
    go('dashboard');
  } });
}
