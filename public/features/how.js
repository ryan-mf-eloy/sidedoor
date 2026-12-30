// How things work, told with the person's own setup where there is one.
import { h } from '../core/vdom.js';
import { number, plural, relative, t } from '../core/i18n.js';
import { state } from '../core/store.js';
import { href } from '../core/data.js';
import { icon, linkButton, tip } from '../components/base.js';
import { flow } from '../components/flow.js';

const bare = (url) => String(url || '').replace(/^\w+:\/\//, '');
const PROVIDER_NAMES = { stripe: 'Stripe', github: 'GitHub', shopify: 'Shopify', slack: 'Slack', twilio: 'Twilio', meta: 'Meta', mercadopago: 'Mercado Pago', pagbank: 'PagBank', woovi: 'Woovi', discord: 'Discord', standard: 'Standard Webhooks' };
const METHOD_NAMES = { bearer: 'Bearer token', apikey: 'API key', basic: 'Basic' };

// ---------------- one endpoint ----------------
function guard({ auth, hmac, rate }) {
  return [
    auth.enabled && (METHOD_NAMES[auth.method] || t('Authentication')),
    hmac.enabled && (hmac.reject ? t('{provider} signature', { provider: PROVIDER_NAMES[hmac.provider] || t('Own') }) : t('{provider} signature, only marked', { provider: PROVIDER_NAMES[hmac.provider] || t('Own') })),
    rate.enabled && t('{n} per {window}', { n: number(rate.limit), window: t(rate.window) }),
  ].filter(Boolean).join(', ');
}
// Turned on, but with nothing to check against: then nobody gets in.
export const missingCredential = ({ auth, hmac }) => (hmac.enabled && !hmac.secret ? t('Add the signing secret') : auth.enabled && !(auth.method === 'basic' ? auth.user && auth.pass : auth.token) ? t('Add the credentials') : null);
// Only noted, not refused, when the signature is checked without rejecting.
const refusesAll = ({ config }) => !!missingCredential(config) && !(config.hmac.enabled && !config.hmac.secret && !config.hmac.reject);
const checkStop = (endpoint, to) => { const missing = missingCredential(endpoint.config); if (missing) return { id: 'check', icon: 'warning', tone: 'warning', to, title: refusesAll(endpoint) ? t('Everything is refused') : t('Nothing can be checked'), text: missing }; const rules = guard(endpoint.config); return { id: 'check', icon: 'shield', to, off: !rules, title: rules ? t('It is checked') : t('Everyone is let in'), text: rules || t('Ask for a token or a signature') }; };
const traffic = (endpoint) => (endpoint.requestCount ? `${plural(endpoint.requestCount, '{n} request', '{n} requests')} · ${relative(endpoint.lastActivity)}` : t('Nothing came yet'));

function webhookStops(endpoint, at) {
  const rules = (endpoint.config.rules || []).filter((rule) => rule.enabled !== false).length;
  const target = endpoint.forwardTarget;
  const refused = refusesAll(endpoint);
  return [
    { id: 'call', icon: 'globe', title: t('A provider calls'), text: `/${endpoint.slug}` },
    checkStop(endpoint, at('settings')),
    { id: 'keep', icon: 'inbox', to: at('traffic'), title: t('You see it here'), text: traffic(endpoint) },
    rules > 0 && { id: 'rules', icon: 'compare', to: at('behavior'), title: t('Rules decide'), text: plural(rules, '{n} rule', '{n} rules') },
    { id: 'forward', icon: 'send', to: at('behavior'), off: !target, ...(refused && target ? { off: true, title: t('Your app gets nothing'), text: bare(target) } : { title: target ? t('Your app gets it too') : t('It stops here'), text: target ? bare(target) : t('Pass it on to your app') }) },
    { id: 'answer', icon: 'replay', to: at('behavior'), title: t('The provider gets an answer'), text: refused ? t('Status 401, refused') : target ? t('The one of your app') : endpoint.answer ? t('Yours: status {status}', { status: endpoint.answer.status || 200 }) : t('Status 200') },
  ];
}
export function answerText(route) {
  const list = route.scenarios || [];
  const active = list.find((item) => item.active) || list[0];
  if (!active) return t('Nothing yet');
  if (route.mode === 'sequence') return t('{n} in turn, first {status}', { n: list.length, status: list[0].status });
  if (route.selection && route.selection.random) return t('One of {n}, at random', { n: list.length });
  return `${active.status} ${active.name}`;
}
const callbacksOf = (routes) => routes.flatMap((route) => route.scenarios || []).flatMap((item) => item.events || []).filter((event) => event.enabled);
function mockStops(endpoint, routes, at) {
  const [route] = routes;
  const single = routes.length === 1;
  const rules = routes.reduce((sum, item) => sum + (item.matchRules || []).filter((rule) => rule.enabled).length, 0);
  const calls = callbacksOf(routes);
  const failed = calls.length > 0 && state.runs[0] && state.runs[0].endpointId === endpoint.id && ['failed', 'completed_with_failures'].includes(state.runs[0].status);
  return [
    { id: 'call', icon: 'globe', title: t('Your app calls'), text: single ? `${route.methods.join(', ')} /${endpoint.slug}${route.path === '/' ? '' : route.path}` : plural(routes.length, '{n} route', '{n} routes'), to: at('behavior') },
    checkStop(endpoint, at('settings')),
    rules > 0 && { id: 'rules', icon: 'compare', to: at('behavior', { part: 'rules' }), title: t('Rules pick the answer'), text: plural(rules, '{n} rule', '{n} rules') },
    { id: 'answer', icon: 'replay', to: at('behavior'), title: t('It gets an answer'), text: refusesAll(endpoint) ? t('Status 401, refused') : single ? answerText(route) : t('The one of its route') },
    { id: 'callbacks', icon: 'send', to: failed ? at('deliveries') : at('behavior', { part: 'callbacks' }), off: !calls.length, tone: failed ? 'danger' : undefined, title: failed ? t('The last callback failed') : calls.length ? t('Your app is called back') : t('No callback'), text: failed ? t('See what happened') : calls.length ? (calls.length === 1 ? bare(calls[0].request.url) : plural(calls.length, '{n} callback', '{n} callbacks')) : t('Send one after the answer') },
    { id: 'keep', icon: 'inbox', to: at('traffic'), title: t('You see it here'), text: traffic(endpoint) },
  ];
}
function liveStops(endpoint, at) {
  const graph = endpoint.protocol === 'graphql';
  return [
    { id: 'call', icon: 'globe', title: graph ? t('Your app asks') : t('Your app connects'), text: `/${endpoint.slug}` },
    checkStop(endpoint, at('settings')),
    { id: 'answer', icon: graph ? 'replay' : 'chat', to: at('behavior'), title: graph ? t('The schema answers') : endpoint.type === 'mock' ? t('A conversation answers') : t('Messages are only kept'), text: graph ? t('With the example answers you write') : endpoint.type === 'mock' ? t('The steps you write') : null },
    { id: 'keep', icon: 'inbox', to: at('traffic'), title: t('You see it here'), text: traffic(endpoint) },
  ];
}
export function endpointFlow(endpoint, routes) {
  const at = (tab, query) => href('endpoint', { id: endpoint.id, tab }, query);
  const stops = endpoint.protocol !== 'http' ? liveStops(endpoint, at) : endpoint.type === 'mock' ? mockStops(endpoint, routes.filter((route) => route.enabled), at) : webhookStops(endpoint, at);
  return h('section', { class: 'card stack' }, h('div', { class: 'label-row' }, h('h2', {}, t('What happens to a call')), tip(t('Click a part to change it.'))), flow(stops));
}

// ---------------- one that is being created ----------------
export function newFlow(value, mock, address) {
  if (!mock) return flow([
    { icon: 'globe', title: t('A provider calls'), text: bare(address) },
    { icon: 'shield', off: !value.validate, title: value.validate ? t('Its signature is checked') : t('Everyone is let in'), text: value.validate ? PROVIDER_NAMES[value.provider] || t('Own') : null },
    { icon: 'inbox', title: t('You see it here'), text: t('With its headers and body') },
    { icon: 'send', off: !value.forwardTarget, title: value.forwardTarget ? t('Your app gets it too') : t('It stops here'), text: bare(value.forwardTarget) || t('Fill in “Forward to” to pass it on') },
  ]);
  if (value.protocol !== 'http') return flow([{ icon: 'globe', title: value.protocol === 'graphql' ? t('Your app asks') : t('Your app connects'), text: bare(address) }, { icon: 'replay', title: value.protocol === 'graphql' ? t('The schema answers') : t('A conversation answers'), text: value.protocol === 'graphql' ? t('With the example answers you write next') : t('You write its steps next') }, { icon: 'inbox', title: t('You see it here') }]);
  return flow([
    { icon: 'globe', title: t('Your app calls'), text: `${value.method} ${bare(address)}` },
    { icon: 'shield', off: value.auth === 'none', title: value.auth === 'none' ? t('Everyone is let in') : t('It is checked'), text: METHOD_NAMES[value.auth] },
    { icon: 'replay', title: t('It gets an answer'), text: t('Status {status} with the body you write', { status: value.status || '…' }) },
    { icon: 'inbox', title: t('You see it here'), text: t('Errors, delays and webhooks can be added next') },
  ]);
}

// ---------------- the things Sidegate does ----------------
export const WAYS = () => ({
  webhook: {
    icon: 'webhook', title: t('Receive webhooks'), text: t('Get an address for Stripe, GitHub or any other service, and see everything it sends.'),
    stops: [{ icon: 'globe', title: t('A service sends an event') }, { icon: 'inbox', title: t('You see it here') }, { icon: 'send', title: t('Your app gets it too') }],
    action: [t('Create a webhook'), 'new', { kind: 'webhook' }],
  },
  mock: {
    icon: 'mock', title: t('Imitate an API'), text: t('Give your app a stand-in for a service that is not ready, costs money or never fails when you need it to.'),
    stops: [{ icon: 'globe', title: t('Your app calls the API') }, { icon: 'mock', title: t('Sidegate answers for it') }, { icon: 'warning', title: t('With errors when you want') }],
    action: [t('Create a mock'), 'new', { kind: 'mock' }],
  },
  test: {
    icon: 'flask', title: t('Test your app'), text: t('Write down what should happen once, and check it again with one click, on a schedule or in CI.'),
    stops: [{ icon: 'play', title: t('A test calls your app') }, { icon: 'mock', title: t('Your app calls the mock') }, { icon: 'check', title: t('All of it is checked') }],
    action: [t('Create a test'), 'tests', {}],
  },
  flow: {
    icon: 'flow', title: t('See the whole flow'), text: t('Put tests, mocks and webhooks on a canvas, connect them in the order they run, and watch every step.'),
    stops: [{ icon: 'flask', title: t('One test passes') }, { icon: 'link', title: t('The next one gets its values') }, { icon: 'warning', title: t('Another way when one fails') }],
    action: [t('Create a workflow'), 'workflows', {}],
  },
});
export const wayFlow = (id) => flow(WAYS()[id].stops, { plain: true });
export function wayCard(id) {
  const { icon: name, title, text, stops, action: [label, screen, params] } = WAYS()[id];
  return h('section', { key: id, class: 'card stack way' }, h('div', { class: 'row top' }, h('span', { class: 'flow-icon' }, icon(name, { w: 18 })), h('div', { class: 'grow' }, h('h2', {}, title), h('p', { class: 'small muted' }, text))),
    flow(stops, { plain: true, label: title }), h('div', { class: 'way-action' }, linkButton(label, href(screen, params), { kind: 'primary', icon: 'plus' })));
}
// A page with nothing in it yet says what it is for.
export function emptyWay(id, title, text, ...actions) {
  return h('section', { class: 'card stack way-empty' }, h('div', {}, h('h2', {}, title), h('p', { class: 'muted' }, text)), wayFlow(id), h('div', { class: 'row wrap' }, actions));
}

// ---------------- help ----------------
const WORDS = () => [
  [t('Endpoint'), t('An address on this computer that Sidegate answers: a webhook or a mock server.')],
  [t('Webhook'), t('An endpoint that receives what another service sends. It keeps every request, and can pass it on to your app.')],
  [t('Mock server'), t('An endpoint that answers like a real API. It has routes, and every route has one or more responses.')],
  [t('Route'), t('A method and a path of a mock, such as GET /orders/:id.')],
  [t('Response'), t('What a route answers. Keep several, such as success and error, and choose which one is active.')],
  [t('Rule'), t('Decides by the content of a request: which response a mock gives, or what a webhook does with it.')],
  [t('Callback'), t('A request that a mock sends to your app after its answer, as a payment provider would.')],
  [t('Traffic'), t('Every request that came in, with its content, its answer and what happened to it. Any of them can be sent again.')],
  [t('Test'), t('Steps that call your app and check what happens, one after the other.')],
  [t('Workflow'), t('Tests in an order of their own on a canvas, with what they call. Each can wait for another one and gets the values it saved.')],
  [t('Environment'), t('Addresses and secrets that tests use, so that the same test runs on your computer and on a server.')],
  [t('Project, suite'), t('Headings in a list. A project groups webhooks and mocks, a suite groups tests, which can then run together.')],
  [t('Workspace'), t('A separate place with its own endpoints and tests, for example one for each client.')],
  [t('Public access'), t('A tunnel that lets services on the internet reach your endpoints. This window stays private.')],
  [t('Agent'), t('A program such as Claude or Cursor that may work here, within limits you set.')],
];
export const SHORTCUTS = () => [
  [t('Anywhere'), [[['Ctrl', 'K'], t('Search anything')], [['?'], t('Shortcuts')], [['Esc'], t('Close')]]],
  [t('In a list of requests'), [[['/'], t('Search the requests')], [['J'], t('Next request')], [['K'], t('Previous request')], [['Enter'], t('Open the selected request')], [['X'], t('Choose a request to compare')], [['P'], t('Pause or resume')]]],
  [t('In a test'), [[['Ctrl', 'Enter'], t('Run the open test')], [['Ctrl', 'S'], t('Save the open test')], [['↑', '↓', '←', '→'], t('Go from step to step')], [['Alt', '↑'], t('Move the chosen step')], [['Alt', '→'], t('Run it together with the one above')]]],
  [t('On a canvas'), [[['Ctrl', 'Enter'], t('Run the workflow')], [['←', '→'], t('Move the chosen cards, further with Shift')], [['Delete'], t('Take them off the canvas')], [['Ctrl', 'Z'], t('Undo, and with Shift redo')], [['Ctrl', 'A'], t('Choose all cards')], [['+', '−'], t('Zoom')], [['1'], t('Show everything')]]],
];
export const shortcutList = () => h('div', { class: 'stack' }, SHORTCUTS().map(([title, rows]) => h('div', { key: title, class: 'stack tight' }, h('h3', {}, title), h('dl', { class: 'keys' }, rows.map(([keys, text]) => h('div', { key: text, class: 'row' }, h('dt', { style: 'width:130px' }, keys.map((key) => h('kbd', { key, class: 'badge', style: 'margin-right:4px' }, key))), h('dd', {}, text)))))));
const DOCS = 'https://github.com/ryan-mf-eloy/sidegate/tree/main/docs';
export function helpScreen() {
  const local = String(state.baseUrls.local || '');
  return h('div', { class: 'page' }, h('div', { class: 'page-head' }, h('div', { class: 'grow label-row' }, h('h1', {}, t('How Sidegate works')), tip(t('Sidegate runs on this computer and stands between your app and the services it talks to. Your endpoints answer at {address}.', { address: local }))),
    h('a', { class: 'btn', href: DOCS, target: '_blank', rel: 'noreferrer' }, t('Documentation'), icon('arrowRight', { w: 14 }))),
  h('div', { class: 'ways' }, ['webhook', 'mock', 'test', 'flow'].map(wayCard)),
  h('div', { class: 'help-split' },
    h('section', { class: 'card stack' }, h('h2', {}, t('Words used here')), h('dl', { class: 'words' }, WORDS().map(([word, text]) => h('div', { key: word }, h('dt', {}, word), h('dd', {}, text))))),
    h('section', { class: 'card stack' }, h('h2', {}, t('Shortcuts')), shortcutList())));
}
