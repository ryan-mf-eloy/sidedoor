// One endpoint: header, overview, behavior and settings.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { number, plural, relative, t } from '../core/i18n.js';
import { edit, form, mutate, state, submit, update } from '../core/store.js';
import { href, refreshLists } from '../core/data.js';
import { headersFromText, headersToText, numeric } from '../core/drafts.js';
import { badge, button, code, codeEditor, copyButton, empty, field, icon, input, linkButton, loading, miniToggle, note, protocolName, saveBar, secret, segmented, select, templateSuggestions, textarea, toggle, urlBox } from '../components/base.js';
import { endpointMenu, needsSignature, PROVIDERS, sampleCurl } from './lists.js';
import { clearHistory, traffic } from './traffic.js';
import { conversations, openConversationTest, realtimeLimits, schemaAndFixtures, sessions } from './realtime.js';
import { deliveries } from './deliveries.js';
import { condition, languageOf, mockBehavior, routesOf, schemaCheck } from './mock.js';
import { openSendEvent } from './events.js';

const base = (endpoint) => `/endpoints/${endpoint.id}`;
export const isWebhook = (endpoint) => endpoint.type === 'inspector';
const isHttpMock = (endpoint) => endpoint.type === 'mock' && endpoint.protocol === 'http';

// A form over one part of the endpoint, saved with a single PATCH.
function part(endpoint, name, read, write = (value) => value) {
  const entry = form(`ep-${endpoint.id}-${name}`, read(endpoint));
  const save = () => submit(entry, async (value) => { const fresh = await api.patch(base(endpoint), write(value)); if (state.endpoint && state.endpoint.id === fresh.id) state.endpoint = fresh; refreshLists(); return read(fresh); });
  return { entry, value: entry.value, errors: entry.errors, save, change: (key, map = (v) => v) => (v) => edit(entry, (f) => { f[key] = map(v); }) };
}
const errorAt = (errors, ...names) => names.map((name) => errors[name]).find(Boolean);

// ---------------- frame ----------------
export function endpointTabs(endpoint) {
  return [
    ['overview', t('Overview')],
    !(isWebhook(endpoint) && endpoint.protocol !== 'http') && ['behavior', isWebhook(endpoint) ? t('Forward and answer') : t('Behavior')],
    ['traffic', t('Traffic')],
    isHttpMock(endpoint) && ['deliveries', t('Sent callbacks')],
    ['settings', t('Settings')],
  ].filter(Boolean);
}
export const currentTab = (endpoint) => { const { tab } = state.route.params; return tab || (isWebhook(endpoint) ? 'traffic' : endpoint.requestCount || state.sessions.length ? 'traffic' : 'overview'); };

function runTest(endpoint) {
  if (endpoint.protocol === 'http') openSendEvent(endpoint, endpoint.type === 'mock' ? routesOf(endpoint).find((route) => route.id && route.id === state.route.query.route) : null);
  else openConversationTest(endpoint);
}
export function endpointScreen(endpoint) {
  if (!endpoint) return loading();
  const tab = currentTab(endpoint);
  const list = isWebhook(endpoint) && endpoint.protocol === 'http' ? ['webhooks', t('Webhooks')] : ['mocks', t('Mock servers')];
  const testable = endpoint.protocol === 'http' || endpoint.type === 'mock';
  const http = endpoint.protocol === 'http' || endpoint.protocol === 'graphql';
  const head = [
    h('div', { class: 'page-head', key: 'head' },
      h('div', { class: 'grow row wrap' }, h('h1', {}, endpoint.name), badge(protocolName(endpoint)), endpoint.signed && badge(t('Checks signatures'), 'success'), endpoint.config.auth.enabled && badge(t('Authentication'), 'success')),
      testable && button(endpoint.protocol === 'http' ? (isWebhook(endpoint) ? t('Send an event') : t('Call it')) : t('Try it'), () => runTest(endpoint), { kind: 'primary', icon: 'play' }),
      endpointMenu(endpoint, http ? [
        !isHttpMock(endpoint) && endpoint.protocol === 'http' && { label: endpoint.failNext ? t('Cancel the ordered failures') : t('Make the next call fail'), icon: 'warning', run: () => mutate(() => patchOpen(endpoint, { failNext: endpoint.failNext ? 0 : 1 })) },
        { label: t('Download history'), icon: 'download', run: () => mutate(() => api.download(`${base(endpoint)}/requests/export`, `${endpoint.slug}.json`)) },
        { label: t('Clear history…'), icon: 'trash', run: () => clearHistory(endpoint) },
      ].filter(Boolean) : [])),
    h('nav', { class: 'tabs', key: 'tabs', 'aria-label': t('Sections of {name}', { name: endpoint.name }) }, endpointTabs(endpoint).map(([id, label]) => h('a', { key: id, href: href('endpoint', { id: endpoint.id, tab: id }), 'aria-current': id === tab ? 'page' : undefined }, label))),
  ];
  const crumb = h('a', { class: 'sr-only', href: href(list[0]) }, list[1]);
  if (tab === 'traffic') {
    const both = endpoint.protocol === 'graphql';
    const view = both ? state.busy.transport || 'all' : endpoint.protocol === 'http' ? 'http' : 'sessions';
    return h('div', { class: 'traffic-page' }, h('div', { class: 'page' }, crumb, head,
      both && h('div', {}, segmented(t('Transport'), view, [['all', t('Everything')], ['sessions', plural(state.sessions.length, '{n} subscription', '{n} subscriptions')]], (value) => { state.busy.transport = value; update(); })),
      endpoint.protocol === 'http' && h('div', { key: 'url' }, urlBox(endpoint.urls.public || endpoint.urls.local, 'traffic-url', endpoint.urls.public ? t('Public') : t('Local')))),
    view !== 'sessions' ? traffic(endpoint) : h('div', { class: 'page', style: 'overflow:auto;padding-bottom:40px;flex:1' }, sessions(endpoint)));
  }
  const body = { overview, behavior, deliveries, settings }[tab];
  return h('div', { class: 'page' }, crumb, head, body && endpointTabs(endpoint).some(([id]) => id === tab) ? h('div', { key: tab, class: 'stack loose' }, body(endpoint)) : empty(t('This page does not exist'), null, linkButton(t('Open the overview'), href('endpoint', { id: endpoint.id, tab: 'overview' }))));
}

// ---------------- overview ----------------
export function authReady(auth) {
  if (auth.method === 'basic') return !!(auth.user && auth.user.trim() && auth.pass && auth.pass.trim());
  if (auth.method === 'none') return true;
  return !!(auth.token && auth.token.trim());
}
function routeSummary(endpoint) {
  const routes = routesOf(endpoint).filter((route) => route.enabled);
  return h('div', { class: 'card inset flush' }, routes.slice(0, 8).map((route) => h('a', { key: route.id || 'first', class: 'list-row', href: href('endpoint', { id: endpoint.id, tab: 'behavior' }, { route: route.id }) }, h('span', { class: 'mono strong', style: 'min-width:70px' }, route.methods.join(' ')), h('code', { class: 'grow break' }, `/${endpoint.slug}${route.path === '/' ? '' : route.path}`), h('span', { class: 'small muted ellipsis' }, route.name || plural(route.scenarios.length, '{n} response', '{n} responses')))), routes.length > 8 && h('a', { class: 'list-row link', href: href('endpoint', { id: endpoint.id, tab: 'behavior' }) }, t('And {n} more', { n: routes.length - 8 })));
}
function overview(endpoint) {
  const { urls, config } = endpoint;
  const path = '';
  const addresses = endpoint.protocol === 'graphql' ? [[t('Local'), urls.graphql.httpLocal], urls.graphql.httpPublic && [t('Public'), urls.graphql.httpPublic], [t('Subscriptions'), urls.graphql.wsPublic || urls.graphql.wsLocal]]
    : endpoint.protocol === 'socketio' ? [[t('Local'), urls.socketio.local], urls.socketio.public && [t('Public'), urls.socketio.public], [t('Path'), urls.socketio.path], ['Namespace', urls.socketio.namespace]]
      : endpoint.protocol === 'websocket' ? [[t('Local'), urls.websocket.local], urls.websocket.public && [t('Public'), urls.websocket.public]] : [[t('Local'), urls.local + path], urls.public && [t('Public'), urls.public + path]];
  const sample = sampleCurl(endpoint);
  const open = !config.auth.enabled && !config.hmac.enabled;
  const settingsLink = href('endpoint', { id: endpoint.id, tab: 'settings' });
  const fact = (label, value, to) => h('a', { class: 'list-row', href: to }, h('span', { class: 'muted', style: 'width:130px;flex-shrink:0' }, label), h('span', { class: 'grow break' }, value), icon('chevRight'));
  return [
    h('section', { class: 'card stack' }, h('div', {}, h('h2', {}, isWebhook(endpoint) ? (urls.public ? t('Register this address with the provider') : t('The address of this webhook')) : t('Call this mock')), !urls.public && h('p', { class: 'small muted' }, t('Only this computer can reach it. '), h('a', { class: 'link', href: href('access') }, t('Turn on public access')))),
      isHttpMock(endpoint) && routeSummary(endpoint),
      addresses.filter(Boolean).map(([label, url]) => h('div', { key: label }, urlBox(url, `ov-${label}`, label)))),
    urls.public && open && note('warning', t('Anyone with the public address can use this endpoint. '), h('a', { class: 'link', href: settingsLink }, t('Require authentication or a signature'))),
    h('section', { class: 'card stack' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, t('Try it')), needsSignature(endpoint) ? button(t('Send an event'), () => runTest(endpoint), { small: true, icon: 'play' }) : copyButton(sample, 'sample-ov')), needsSignature(endpoint) ? h('p', { class: 'small muted' }, t('Only signed requests are accepted here, so a plain command would get 401.')) : code(sample, { language: 'shell', id: 'sample-ov' })),
    h('section', { class: 'card flush' },
      fact(t('Traffic'), endpoint.requestCount ? `${plural(endpoint.requestCount, '{n} request', '{n} requests')} · ${relative(endpoint.lastActivity)}` : t('No traffic yet'), href('endpoint', { id: endpoint.id, tab: 'traffic' })),
      isWebhook(endpoint) && endpoint.protocol === 'http' && fact(t('Forward to'), endpoint.forwardTarget || t('Nowhere, only captured'), href('endpoint', { id: endpoint.id, tab: 'behavior' })),
      fact(t('Authentication'), config.auth.enabled ? { bearer: 'Bearer', apikey: 'API key', basic: 'Basic', none: t('None') }[config.auth.method] : t('None'), settingsLink),
      (isWebhook(endpoint) || endpoint.protocol === 'graphql' || config.hmac.enabled) && fact(t('Signature'), config.hmac.enabled ? t((PROVIDERS.find(([id]) => id === config.hmac.provider) || [0, 'Custom'])[1]) : t('Not verified'), settingsLink),
      fact(t('Rate limit'), config.rate.enabled ? t('{n} per {window}', { n: number(config.rate.limit), window: t(config.rate.window) }) : t('No limit'), settingsLink)),
  ];
}

// ---------------- behavior ----------------
function behavior(endpoint) {
  if (isWebhook(endpoint)) return [forwarding(endpoint), rules(endpoint), answer(endpoint), schemaCheck({ key: `ep-${endpoint.id}-schemacheck`, validation: endpoint.validation, save: (validation) => patchOpen(endpoint, { validation }) })];
  if (endpoint.protocol === 'graphql') return schemaAndFixtures(endpoint);
  if (endpoint.protocol !== 'http') return conversations(endpoint);
  return mockBehavior(endpoint, part);
}
function forwarding(endpoint) {
  const { entry, value, errors, save, change } = part(endpoint, 'forward', (e) => ({ forwardTarget: e.forwardTarget || '', forwardOptions: { path: false, query: false, timeoutMs: 10_000, ...e.forwardOptions } }));
  const option = (key, map) => (v) => edit(entry, (f) => { f.forwardOptions[key] = map ? map(v) : v; });
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } }, h('h2', {}, t('Forwarding')),
    field(t('Forward to'), input(value.forwardTarget, change('forwardTarget'), { mono: true, placeholder: 'http://localhost:3000/webhook' }), { error: errors.forwardTarget, hint: t('Leave it empty to only capture.') }),
    value.forwardTarget && [
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value.forwardOptions.path, onchange: (event) => option('path')(event.target.checked) }), h('span', {}, t('Add the path that follows this endpoint’s address'))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value.forwardOptions.query, onchange: (event) => option('query')(event.target.checked) }), h('span', {}, t('Add the query string'))),
      field(t('Wait at most (ms)'), input(value.forwardOptions.timeoutMs, option('timeoutMs', numeric), { type: 'number', min: 100, max: 120000 }), { error: errors['forwardOptions.timeoutMs'] }),
    ],
    saveBar(entry, save));
}

function rules(endpoint) {
  const { entry, value, errors, save } = part(endpoint, 'rules', (e) => ({ ruleMatch: e.config.ruleMatch || 'all', rules: (e.config.rules || []).map((rule) => ({ respondStatus: '', respondBody: '', transform: '', key: '', value: '', ...rule, field: rule.field || rule.when || 'header' })) }), (v) => ({ ruleMatch: v.ruleMatch, rules: v.rules.map(({ when: _when, ...rule }) => ({ ...rule, respondStatus: rule.respondStatus === '' ? '' : numeric(rule.respondStatus) })) }));
  const change = (index) => (key, v) => edit(entry, (f) => { f.rules[index][key] = v; });
  const actions = [['forward', t('Forward')], ['drop', t('Keep, but do not forward')], ['tag', t('Tag and keep')], ['respond', t('Answer directly')], ['transform', t('Change the body, then forward')]];
  return h('section', { class: 'card stack' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('Rules')), h('p', { class: 'small muted' }, t('Without rules every request is forwarded unchanged. Rules run from top to bottom.'))),
      value.rules.length > 1 && segmented(t('Conditions'), value.ruleMatch, [['all', t('All must match')], ['any', t('Any may match')]], (v) => edit(entry, (f) => { f.ruleMatch = v; }))),
    value.rules.map((rule, i) => h('div', { key: rule.id || `new${i}`, class: 'card inset stack' },
      h('div', { class: 'row' }, h('h3', { class: 'grow' }, t('Rule {n}', { n: i + 1 })), miniToggle(t('Rule {n} is on', { n: i + 1 }), rule.enabled !== false, () => change(i)('enabled', rule.enabled === false)), button('', () => edit(entry, (f) => { f.rules.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'trash', label: t('Remove rule {n}', { n: i + 1 }) })),
      condition(rule, 'field', change(i), `rule-${i}`),
      field(t('Then'), select(rule.action, actions, (v) => change(i)('action', v)), { id: `rule-${i}-action` }),
      rule.action === 'respond' && [field(t('Status'), input(rule.respondStatus, (v) => change(i)('respondStatus', v), { type: 'number', placeholder: '200' }), { id: `rule-${i}-status`, error: errors[`rules.${i}.respondStatus`] }), codeEditor(rule.respondBody, (v) => change(i)('respondBody', v), { rows: 4, label: t('Response body'), key: 'respond' })],
      rule.action === 'transform' && codeEditor(rule.transform, (v) => change(i)('transform', v), { rows: 4, label: t('New body'), key: 'transform' }))),
    h('div', {}, button(t('Add rule'), () => edit(entry, (f) => { f.rules.push({ id: `r-${crypto.randomUUID().slice(0, 8)}`, enabled: true, field: 'header', key: '', op: 'equals', value: '', action: 'forward', respondStatus: '', respondBody: '', transform: '' }); }), { icon: 'plus' })),
    saveBar(entry, save));
}

// What the caller receives when nothing is forwarded.
const patchOpen = async (endpoint, body) => { const fresh = await api.patch(base(endpoint), body); if (state.endpoint && state.endpoint.id === fresh.id) state.endpoint = fresh; return fresh; };
function answer(endpoint) {
  const read = (e) => { const a = e.answer || {}; return { own: !!e.answer, status: a.status ?? 200, contentType: a.contentType || 'application/json', headersText: headersToText(a.headers), body: a.body ?? '{\n  "received": true\n}', delay: a.delay || 0, handshake: a.handshake || '', verifyToken: a.verifyToken || '' }; };
  const { entry, value, errors, save, change } = part(endpoint, 'answer', read, ({ own, headersText, handshake, ...rest }) => ({ answer: own ? { ...rest, headers: headersFromText(headersText, 'answer.headers'), handshake: handshake || null } : null }));
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    toggle(t('Choose the answer'), value.own, () => edit(entry, (f) => { f.own = !f.own; }), { hint: t('Without this, requests that are not forwarded get 200 and a short JSON.') }),
    value.own && [
      h('div', { class: 'grid3' }, field(t('Status'), input(value.status, change('status', numeric), { type: 'number', min: 200, max: 599 }), { id: 'an-status', error: errors['answer.status'] }), field(t('Delay (ms)'), input(value.delay, change('delay', numeric), { type: 'number', min: 0 }), { id: 'an-delay', error: errors['answer.delay'] }), field(t('Content type'), input(value.contentType, change('contentType'), { mono: true }), { id: 'an-type' })),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('Response body')), codeEditor(value.body, change('body'), { language: languageOf(value.contentType), rows: 5, label: t('Response body'), suggestions: templateSuggestions('mockResponse') })),
      field(t('Headers'), textarea(value.headersText, change('headersText'), { mono: true, rows: 2, placeholder: 'X-Example: value' }), { id: 'an-headers', error: errors['answer.headers'], hint: t('One per line') }),
      h('div', { class: 'grid2' }, field(t('Confirm the address for'), select(value.handshake, [['', t('Nobody')], ['meta', 'Meta / WhatsApp'], ['slack', 'Slack']], change('handshake')), { id: 'an-handshake', hint: t('Some providers send a challenge before the first event.') }), value.handshake === 'meta' && field(t('Verify token'), input(value.verifyToken, change('verifyToken'), { mono: true }), { id: 'an-token', hint: t('The same one you type in the Meta panel') }))],
    saveBar(entry, save));
}

// ---------------- settings ----------------
const MASK = /^•+$/;
export function credentials(auth, change, errors, prefix, view = null) {
  const error = (name) => errors[prefix + name] || errors[prefix.replace(/\.$/, '')];
  const hidden = (name) => { const shown = view && view.shown; return shown && MASK.test(auth[name]) ? view.values[name] : auth[name]; };
  const control = (name) => (view ? secret(hidden(name), change(name), view.flip, { shown: view.shown }) : input(auth[name], change(name), { type: 'password', autocomplete: 'new-password', mono: true }));
  return [
    field(t('Method'), select(auth.method, [['bearer', 'Bearer token'], ['apikey', 'API key'], ['basic', 'Basic']], change('method')), { id: `${prefix}method` }),
    auth.method === 'apikey' && h('div', { class: 'grid2' }, field(t('Key name'), input(auth.apiKeyName, change('apiKeyName'), { mono: true }), { id: `${prefix}name` }), field(t('Sent in'), select(auth.apiKeyLoc, [['header', t('Header')], ['query', t('Query parameter')]], change('apiKeyLoc')), { id: `${prefix}loc` })),
    ['bearer', 'apikey'].includes(auth.method) && field(auth.method === 'bearer' ? t('Token') : t('Key'), control('token'), { error: error('token'), id: `${prefix}token` }),
    auth.method === 'basic' && h('div', { class: 'grid2' }, field(t('User'), input(auth.user, change('user')), { error: errors[`${prefix}user`], id: `${prefix}user` }), field(t('Password'), control('pass'), { error: error('pass'), id: `${prefix}pass` })),
  ];
}
// Secrets arrive masked; the eye asks for the real values once.
function reveal(endpoint, group) {
  const held = state.busy.secrets && state.busy.secrets.id === endpoint.id ? state.busy.secrets : null;
  return { shown: !!held, values: held ? held.values[group] : {}, flip: () => (held ? (delete state.busy.secrets, update()) : mutate(async () => { state.busy.secrets = { id: endpoint.id, values: await api.get(`${base(endpoint)}/secrets`) }; update(); })) };
}
function settings(endpoint) {
  const realtime = endpoint.protocol !== 'http';
  const signable = endpoint.protocol === 'http' && isWebhook(endpoint) || endpoint.protocol === 'graphql' || endpoint.config.hmac.enabled;
  return [authentication(endpoint), signable && signature(endpoint), rateLimit(endpoint), realtime && realtimeLimits(endpoint, part), retention(endpoint)];
}
// Links from agents and older versions name the section they mean.
const scrollHere = (name) => (el) => { if (state.route.query.section === name) el.scrollIntoView({ block: 'center' }); };
function authentication(endpoint) {
  const { entry, value, errors, save, change } = part(endpoint, 'auth', (e) => e.config.auth, (auth) => ({ auth }));
  return h('form', { class: 'card stack', id: 'section-auth', mount: scrollHere('auth'), onsubmit: (event) => { event.preventDefault(); save(); } },
    toggle(t('Require authentication'), value.enabled, () => edit(entry, (f) => { f.enabled = !f.enabled; if (f.enabled && f.method === 'none') f.method = 'bearer'; }), { hint: t('Requests without the right credentials are refused and recorded.') }),
    value.enabled && [credentials(value, (name) => change(name), errors, 'auth.', reveal(endpoint, 'auth')),
      !authReady(value) && note('warning', t('Until you fill this in, every request is refused.')),
      field(t('Status when refused'), input(value.failStatus, change('failStatus', numeric), { type: 'number', min: 200, max: 599 }), { error: errors['auth.failStatus'], id: 'auth-status' })],
    saveBar(entry, save));
}
// Mirrors HMAC_PRESETS of the server; test/ui-logic.test.js compares them.
export const PRESETS = {
  stripe: ['sha256', 'Stripe-Signature', 'hex'], github: ['sha256', 'X-Hub-Signature-256', 'hex'], shopify: ['sha256', 'X-Shopify-Hmac-Sha256', 'base64'], twilio: ['sha1', 'X-Twilio-Signature', 'base64'], slack: ['sha256', 'X-Slack-Signature', 'hex'], meta: ['sha256', 'X-Hub-Signature-256', 'hex'],
  standard: ['sha256', 'webhook-signature', 'base64'], mercadopago: ['sha256', 'X-Signature', 'hex'], pagbank: ['sha256', 'x-authenticity-token', 'hex'], woovi: ['sha1', 'X-OpenPix-Signature', 'base64'], discord: ['ed25519', 'X-Signature-Ed25519', 'hex'], custom: ['sha256', 'X-Signature', 'hex'],
};
const SECRET_HINT = { discord: 'The public key of your application', pagbank: 'The token of your PagBank account', twilio: 'The auth token of your account', github: 'The secret you typed when creating the webhook', stripe: 'Starts with whsec_', standard: 'Starts with whsec_' };
function signature(endpoint) {
  const { entry, value, errors, save, change } = part(endpoint, 'hmac', (e) => ({ previousSecret: '', prefix: '', payloadTemplate: '', timestampHeader: '', ...e.config.hmac }), (hmac) => ({ hmac }));
  const view = reveal(endpoint, 'hmac');
  const shown = (name) => (view.shown && MASK.test(value[name]) ? view.values[name] : value[name]);
  return h('form', { class: 'card stack', mount: scrollHere('hmac'), onsubmit: (event) => { event.preventDefault(); save(); } },
    toggle(t('Verify signatures'), value.enabled, () => edit(entry, (f) => { f.enabled = !f.enabled; }), { hint: t('Checks that each request really comes from the provider.') }),
    value.enabled && [
      field(t('Provider'), select(value.provider, PROVIDERS, (v) => edit(entry, (f) => { const [algo, header, encoding] = PRESETS[v]; Object.assign(f, { provider: v, algo, header, encoding, prefix: '' }); })), { id: 'hm-provider' }),
      field(value.provider === 'discord' ? t('Public key') : t('Signing secret'), secret(shown('secret'), change('secret'), view.flip, { shown: view.shown }), { error: errors['hmac.secret'], id: 'hm-secret', hint: SECRET_HINT[value.provider] && t(SECRET_HINT[value.provider]) }),
      !value.secret && note('warning', value.reject ? t('Until you fill this in, every request is refused.') : t('Until you fill this in, every request is marked as invalid.')),
      toggle(t('Refuse invalid signatures'), value.reject, () => edit(entry, (f) => { f.reject = !f.reject; }), { hint: t('When off, they are accepted and marked.') }),
      h('details', { open: value.provider === 'custom' }, h('summary', {}, t('Details')), h('div', { class: 'stack', style: 'margin-top:12px' },
        h('div', { class: 'grid2' }, field(t('Signature header'), input(value.header, change('header'), { mono: true }), { id: 'hm-header', error: errors['hmac.header'] }), field(t('Algorithm'), select(value.algo, ['sha256', 'sha1', 'sha384', 'sha512', 'ed25519'], change('algo')), { id: 'hm-algo' }), field(t('Encoding'), select(value.encoding, ['hex', 'base64'], change('encoding')), { id: 'hm-encoding' }), field(t('Oldest accepted (seconds)'), input(value.tolerance, change('tolerance', numeric), { type: 'number', min: 0 }), { id: 'hm-tolerance', error: errors['hmac.tolerance'], hint: t('0 accepts any age') })),
        value.provider === 'custom' && h('div', { class: 'grid2' }, field(t('Prefix'), input(value.prefix, change('prefix'), { mono: true, placeholder: 'sha256=' }), { id: 'hm-prefix' }), field(t('Timestamp header'), input(value.timestampHeader, change('timestampHeader'), { mono: true }), { id: 'hm-ts' }), field(t('What is signed'), input(value.payloadTemplate, change('payloadTemplate'), { mono: true, placeholder: '{{timestamp}}.{{body}}' }), { id: 'hm-template', hint: t('Empty means the body alone') })),
        field(t('Previous secret'), secret(shown('previousSecret'), change('previousSecret'), view.flip, { shown: view.shown }), { id: 'hm-previous', hint: t('Accepted too, while you rotate the secret') })))],
    saveBar(entry, save));
}
function rateLimit(endpoint) {
  const { entry, value, errors, save, change } = part(endpoint, 'rate', (e) => e.config.rate, (rate) => ({ rate }));
  const count = (label, name, hint) => field(label, input(value[name], change(name, numeric), { type: 'number', min: 0 }), { error: errors[`rate.${name}`], id: `rate-${name}`, hint });
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    toggle(t('Limit the rate'), value.enabled, () => edit(entry, (f) => { f.enabled = !f.enabled; }), { hint: t('Refuses requests above a limit, as a real API would.') }),
    value.enabled && [h('div', { class: 'grid3' }, count(t('Requests'), 'limit'), field(t('Per'), select(value.window, [['second', t('second')], ['minute', t('minute')], ['hour', t('hour')]], change('window')), { id: 'rate-window' }), count(t('Extra burst'), 'burst')),
      h('div', { class: 'grid3' }, field(t('Counted per'), select(value.key, [['ip', t('Address of the caller')], ['endpoint', t('Whole endpoint')], ['header', t('Header')]], change('key')), { id: 'rate-key' }), value.key === 'header' && field(t('Header'), input(value.keyHeader, change('keyHeader'), { mono: true }), { id: 'rate-header' }), count(t('Status when refused'), 'status')),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value.retryAfter, onchange: (event) => change('retryAfter')(event.target.checked) }), h('span', {}, t('Say when to try again (Retry-After)')))],
    saveBar(entry, save));
}
const LIMITS = ['maxAgeDays', 'maxRequests', 'maxMegabytes'];
export function retentionFields(value, errors, change, prefix = '') {
  return h('div', { class: 'grid3' }, [[t('Days'), LIMITS[0]], [t('Requests'), LIMITS[1]], [t('Megabytes'), LIMITS[2]]].map(([label, name]) => field(label, input(value[name], change(name), { type: 'number', min: 0 }), { id: `keep-${name}`, error: errorAt(errors, prefix + name, name), hint: value[name] === 0 ? t('No limit') : undefined })));
}
function retention(endpoint) {
  const { entry, value, errors, save } = part(endpoint, 'retention', (e) => ({ own: !!e.retention, ...Object.fromEntries(LIMITS.map((name) => [name, (e.retention || state.retention)[name] ?? 0])) }), ({ own, ...limits }) => ({ retention: own ? limits : null }));
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    toggle(t('Keep history differently here'), value.own, () => edit(entry, (f) => { f.own = !f.own; }), { hint: t('By default the limits in Settings apply. Pinned requests are always kept.') }),
    value.own && retentionFields(value, errors, (name) => (v) => edit(entry, (f) => { f[name] = numeric(v); }), 'retention.'),
    saveBar(entry, save));
}
