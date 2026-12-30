// Captured requests: the live feed, one request in detail, replay and compare.
import { h, memo } from '../core/vdom.js';
import * as api from '../core/api.js';
import { bytes, clock, day, duration, number, plural, relative, stamp, t } from '../core/i18n.js';
import { isDirty, removeWithUndo, visible, closeDialog, copyText, edit, form, mutate, openDialog, set, state, submit, throttle, toast, update } from '../core/store.js';
import { go, href, refreshLists, loadFeed, openRequest, openSession, replaceQuery, showPreview } from '../core/data.js';
import { button, callName, check, code, confirm, copyButton, copyIcon, dialogView, empty, field, icon, input, isCall, linkButton, loading, menu, method, METHODS, moreMenu, note, originBadge, outcome, resentBadge, OUTCOME_LIST, saveBar, searchInput, segmented, select, status, textarea } from '../components/base.js';
import { needsSignature, sampleCurl } from './lists.js';
import { openSendEvent } from './events.js';
import { routesOf, ruleText } from './mock.js';
import { sessionBadge, transcript } from './realtime.js';
import { layout, visibleLines } from '../core/window.js';
import { hasTree, treeView } from '../components/tree.js';
import { testFromRequests } from './tests.js';

const REASONS = {
  'no-secret-configured': 'Verification is on but no signing secret is saved.', 'missing-signature': 'The signature header is missing.', 'missing-timestamp': 'The timestamp header is missing.',
  'signature-mismatch': 'The signature does not match. The secret may be wrong, or the body was changed on the way.', 'malformed-header': 'The signature header has an unexpected format.',
  'timestamp-out-of-tolerance': 'The signature is older than the allowed time.', 'body-hash-mismatch': 'The body does not match the hash in the address.', 'unusable-configuration': 'The signature settings cannot be used. Check the secret and algorithm.',
  'not-configured': 'Authentication is on but no credential is saved.', 'missing-bearer': 'The Authorization header has no Bearer token.', 'bad-token': 'The token is wrong.', 'missing-apikey': 'The API key is missing.', 'bad-apikey': 'The API key is wrong.',
  'missing-basic': 'The user and password are missing.', 'bad-basic': 'The Basic credentials cannot be read.', 'bad-credentials': 'The user or password is wrong.', 'unsupported-method': 'The authentication method is not supported.',
};

// Why an address did not answer, in words, with the technical name after it.
export function whyNoAnswer(reason, target) {
  let host = target || '';
  try { host = new URL(target).host; } catch { /* as it is */ }
  if (/ECONNREFUSED/.test(reason)) return t('Nothing is running at {host}. Start your app and send it again.', { host });
  if (/ENOTFOUND|EAI_AGAIN/.test(reason)) return t('The name {host} does not exist. Check the address.', { host });
  if (/^no response in|TimeoutError|ETIMEDOUT/.test(reason)) return t('{host} took too long to answer.', { host });
  if (/ECONNRESET|UND_ERR_SOCKET/.test(reason)) return t('{host} closed the connection without answering.', { host });
  return '';
}
function unreachable(request) {
  const reason = String(request.note || '').replace(/^forward error: /, '');
  const plain = whyNoAnswer(reason, request.forwardedTo);
  return plain ? `${plain} (${request.forwardedTo} — ${reason})` : `${request.forwardedTo || ''} — ${reason}`;
}

// What happened, in a sentence: { tone, title, text, fix }.
export function diagnose(request, endpoint) {
  const reason = REASONS[request.note] ? t(REASONS[request.note]) : request.note || '';
  const settings = endpoint && { label: t('Open settings'), href: href('endpoint', { id: endpoint.id, tab: 'settings' }) };
  const behavior = endpoint && { label: endpoint.type === 'inspector' ? t('Open “Forward and answer”') : t('Open “Routes and answers”'), href: href('endpoint', { id: endpoint.id, tab: 'behavior' }) };
  switch (request.outcome) {
    case 'pending': return { tone: 'info', title: t('Still being answered'), text: request.forwardedTo ? t('Waiting for {target}', { target: request.forwardedTo }) : t('The mock is waiting for its delay.') };
    case 'unauthorized': if (request.note === 'no-secret-configured') return { tone: 'danger', title: t('Refused: there is no signing secret'), text: t('Signatures are checked here, but there is nothing to check them with. Copy the secret from the provider.'), fix: settings && { ...settings, label: t('Add the secret') } };
      return { tone: 'danger', title: request.signature === 'invalid' ? t('Refused: invalid signature') : t('Refused: authentication failed'), text: reason, fix: settings };
    case 'rate_limited': return { tone: 'warning', title: t('Refused: rate limit reached'), text: t('The body was not stored.'), fix: settings };
    case 'forward_failed': return { tone: 'danger', title: t('Your app did not answer'), text: unreachable(request), fix: behavior };
    case 'unmatched': return { tone: 'warning', title: request.status === 405 ? t('This mock does not answer {method}', { method: request.method }) : t('This mock has no such path'), text: endpoint && endpoint.path ? t('It answers {method} {path}', { method: endpoint.method, path: endpoint.path }) : '', fix: behavior };
    case 'too_large': case 'error': case 'interrupted': return { tone: 'danger', title: { too_large: t('Refused: too large'), error: t('Sidegate could not process this request'), interrupted: t('Sidegate stopped before answering') }[request.outcome], text: request.note || '' };
    case 'invalid': return { tone: 'danger', title: t('Refused: the body does not fit the schema'), text: String(request.note || '').replace(/^schema: /, ''), fix: behavior };
    default: if (request.signature === 'invalid') return { tone: 'warning', title: t('Accepted with an invalid signature'), text: reason, fix: settings };
  }
  const [, kind, detail] = /^(schema|fault|template|tag|handshake)\b:? ?(.*)$/s.exec(request.note || '') || [];
  if (kind === 'schema') return { tone: 'warning', title: t('The body does not fit the schema'), text: detail, fix: behavior };
  if (kind === 'template') return { tone: 'warning', title: t('A variable in the response could not be filled in'), text: detail, fix: behavior };
  if (kind === 'fault') return { tone: 'info', title: t('Failed on purpose'), text: t('This response is set to fail: {fault}', { fault: detail }) };
  if (kind === 'handshake') return { tone: 'info', title: t('Address confirmed with the provider'), text: '' };
  if (kind === 'tag') return { tone: 'info', title: t('Tagged: {tag}', { tag: detail }), text: '' };
  if (/^not recorded: /.test(request.note || '')) return { tone: 'warning', title: t('The answer was not kept'), text: request.note.replace(/^not recorded: /, '') };
  if (/^fixture: /.test(request.note || '')) return { tone: 'info', title: t('Answered by the example “{name}”', { name: request.note.slice(9) }), text: '', fix: behavior };
  if (request.note === 'simulated failure') return { tone: 'info', title: t('Failed on purpose'), text: t('You ordered this failure.') };
  return null;
}
// Each step of the pipeline with ok, bad or skipped.
export function pipeline(request, endpoint) {
  const config = endpoint ? endpoint.config : null;
  const refused = request.outcome === 'unauthorized' ? (request.signature === 'invalid' ? 'signature' : 'auth') : request.outcome === 'rate_limited' ? 'rate' : null;
  const order = ['auth', 'signature', 'rate', 'rule', 'forward'];
  const reached = refused ? order.indexOf(refused) : order.length;
  const steps = [
    ['auth', t('Authentication'), config && config.auth.enabled],
    ['signature', t('Signature'), request.signature && request.signature !== 'skipped'],
    ['rate', t('Rate limit'), config && config.rate.enabled],
    ['rule', request.scenarioId ? t('Response') : t('Rule'), request.ruleId || request.scenarioId],
    ['forward', t('Forwarding'), request.forwardedTo],
  ];
  return steps.filter(([, , active]) => active).map(([id, label]) => {
    const at = order.indexOf(id);
    const bad = id === refused || (id === 'signature' && request.signature === 'invalid') || (id === 'forward' && request.outcome === 'forward_failed');
    return { id, label, state: bad ? 'bad' : at > reached || (id === 'forward' && request.outcome === 'pending') ? 'skipped' : 'ok' };
  });
}
export function diagnosis(request, endpoint) {
  const found = diagnose(request, endpoint);
  const steps = pipeline(request, endpoint);
  return h('div', { class: 'stack tight' },
    found && note(found.tone === 'info' ? '' : found.tone, h('div', { class: 'strong' }, found.title), found.text && h('div', { class: 'break' }, found.text), found.fix && h('a', { class: 'link', href: found.fix.href }, found.fix.label)),
    steps.length > 0 && h('ol', { class: 'timeline', 'aria-label': t('Processing steps') }, steps.map((step) => h('li', { key: step.id, class: step.state === 'ok' ? 'ok' : step.state === 'bad' ? 'bad' : '' }, icon(step.state === 'bad' ? 'x' : step.state === 'ok' ? 'check' : 'circleInfo', { w: 12 }), step.label, h('span', { class: 'sr-only' }, step.state === 'ok' ? t('passed') : step.state === 'bad' ? t('failed') : t('not reached'))))));
}

// Which response of a mock answered, and why that one.
function answeredWith(request, endpoint) {
  const route = routesOf(endpoint).find((item) => (item.scenarios || []).some((one) => one.id === request.scenarioId));
  if (!route) return [request.event || t('Deleted'), t('It has been deleted since.')];
  const { name } = route.scenarios.find((one) => one.id === request.scenarioId);
  const at = (route.matchRules || []).findIndex((rule) => rule.id === request.ruleId);
  const why = at >= 0 ? t('Rule {n} chose it: {rule}', { n: at + 1, rule: ruleText(route.matchRules[at]) }) : request.ruleId ? t('A rule chose it that has been deleted since.') : route.mode === 'sequence' ? t('It was next in the sequence.') : route.selection && route.selection.random ? t('It was picked at random.') : (route.matchRules || []).length ? t('No rule matched, so the active response was used.') : t('It is the active response.');
  return [name, why, href('endpoint', { id: endpoint.id, tab: 'behavior' }, { route: route.id, ...(at >= 0 ? { part: 'rules' } : { response: request.scenarioId }) })];
}
function answerLine(request, endpoint) {
  if (!request.scenarioId || !endpoint || endpoint.type !== 'mock' || endpoint.protocol !== 'http') return null;
  const [name, why, to] = answeredWith(request, endpoint);
  return h('p', { class: 'small' }, t('Answered with'), ' ', to ? h('a', { class: 'link', href: to }, name) : name, '. ', h('span', { class: 'muted' }, why));
}
// What a mock sent afterwards, right where one looks at the call.
export const resentLine = ({ resent, status: first }) => (first >= 400 && resent && resent.status && resent.status < 400 ? note('success', t('Sent again {time}: {target} answered {status}.', { time: relative(resent.at), target: String(resent.target || '').replace(/^\w+:\/\//, ''), status: resent.status })) : null);
export const callbacksOpen = (found) => !!found && !['completed', 'completed_with_failures', 'cancelled', 'failed'].includes(found.status);
const reasonIn = (text) => { try { const { error, message } = JSON.parse(text); return [error, message].find((item) => typeof item === 'string' && item) || null; } catch { return null; } };
export function callbackLine(found, endpoint, onfollow) {
  if (!found) return null;
  const { status: at, target, responseStatus, total, answer } = found;
  const error = responseStatus ? null : found.error;
  const bad = ['failed', 'completed_with_failures'].includes(at);
  const where = target ? target.replace(/^\w+:\/\//, '') : plural(total, '{n} callback', '{n} callbacks');
  return note(bad ? 'danger' : at === 'completed' ? 'success' : '', h('div', { class: 'row wrap' }, h('span', { class: 'grow break' }, at === 'completed' ? t('Then sent to {target}, which answered {status}.', { target: where, status: responseStatus || '—' }) : bad ? t('Then sent to {target}, but it failed. {reason}', { target: where, reason: whyNoAnswer(error || '', target) || error || (responseStatus ? (reasonIn(answer) ? t('It answered {status}: {reason}.', { status: responseStatus, reason: reasonIn(answer) }) : t('It answered {status}.', { status: responseStatus })) : '') }) : at === 'cancelled' ? t('The callback was cancelled.') : t('The callback is on its way…')),
    h('a', { class: 'link', href: href('endpoint', { id: endpoint.id, tab: 'deliveries' }, { run: found.runId }), onclick: onfollow }, t('Details'))));
}

// ---------------- copy as code ----------------
const UNSENT = new Set(['host', 'content-length', 'connection', 'accept-encoding', 'keep-alive', 'transfer-encoding', 'expect', 'upgrade']);
const SECRET = /^(authorization|proxy-authorization|cookie|x-api-key)$|signature|token|secret/i;
export function asCode(request, format, url) {
  const pairs = (request.rawHeaders || Object.entries(request.headers)).filter(([name]) => !UNSENT.has(name.toLowerCase())).map(([name, value]) => [name, SECRET.test(name) ? '<secret>' : String(value)]);
  const target = url + (request.rawQuery || '');
  const body = ['GET', 'HEAD'].includes(request.method) ? '' : request.body || '';
  const quote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
  if (format === 'curl') return [`curl -X ${request.method} ${quote(target)}`, ...pairs.map(([k, v]) => `-H ${quote(`${k}: ${v}`)}`), ...(body ? [`--data-raw ${quote(body)}`] : [])].join(' \\\n  ');
  if (format === 'fetch') return `await fetch(${JSON.stringify(target)}, ${JSON.stringify({ method: request.method, headers: Object.fromEntries(pairs), ...(body ? { body } : {}) }, null, 2)});`;
  if (format === 'python') return `import requests\n\nrequests.request(\n    ${JSON.stringify(request.method)}, ${JSON.stringify(target)},\n    headers={\n${pairs.map(([k, v]) => `        ${JSON.stringify(k)}: ${JSON.stringify(v)},\n`).join('')}    },${body ? `\n    data=${JSON.stringify(body)}.encode(),` : ''}\n)`;
  return ['http', '-v', request.method, quote(target), ...pairs.map(([k, v]) => quote(`${k}:${v}`)), ...(body ? ['--raw', quote(body)] : [])].join(' ');
}
const requestUrl = (request, endpoint) => (endpoint ? endpoint.urls.local.replace(/\/[^/]*$/, '') : '') + request.path;
function copyMenu(request, endpoint) {
  const item = (label, format) => ({ label, icon: 'copy', run: () => copyText(asCode(request, format, requestUrl(request, endpoint)), 'as').then(() => toast(t('Copied. Secrets were replaced by a placeholder.'))) });
  return menu((props) => button(t('Copy as'), props.onclick, { ...props, icon: 'copy', small: true }), [item('curl', 'curl'), item('fetch (JavaScript)', 'fetch'), item('requests (Python)', 'python'), item('HTTPie', 'httpie'), null, { label: t('Body only'), icon: 'copy', run: () => copyText(request.body || '', 'body').then(() => toast(t('Copied'))) }]);
}

// ---------------- feed ----------------
function setFilter(key, value) { state.feed.filters[key] = value; replaceQuery({ ...state.feed.filters }); state.feed.fresh = 0; update(); reload(); }
const reload = throttle(() => loadFeed(), 200);
// Both kinds of GraphQL traffic are in one list: calls and connections.
// Without the ones just deleted, which can still be brought back.
function shownItems(feed) {
  if (!state.hidden.size) return feed.items;
  if (!feed.kept || feed.kept.items !== feed.items || feed.kept.size !== state.hidden.size) feed.kept = { items: feed.items, size: state.hidden.size, list: visible(feed.items) };
  return feed.kept.list;
}
function entriesOf(endpoint) {
  const { feed, sessions } = state;
  if (!endpoint || endpoint.protocol !== 'graphql' || !sessions.length || Object.values(feed.filters).some(Boolean)) return shownItems(feed);
  if (feed.merged && feed.merged.items === feed.items && feed.merged.sessions === sessions) return feed.merged.list;
  const oldest = feed.cursor && feed.items.length ? feed.items.at(-1).receivedAt : 0;
  const list = [...feed.items, ...sessions.filter((item) => item.connectedAt >= oldest).map((session) => ({ id: session.id, session, receivedAt: session.connectedAt }))].sort((x, y) => y.receivedAt - x.receivedAt);
  feed.merged = { items: feed.items, sessions, list };
  return list;
}
// Heights set in styles.css.
const heights = () => (matchMedia('(max-width: 640px)').matches ? { row: 60, header: 30 } : { row: 36, header: 30 });
function linesOf(entries) {
  const { feed } = state;
  const size = heights();
  if (!feed.layout || feed.layout.entries !== entries || feed.layout.row !== size.row) feed.layout = { entries, row: size.row, ...layout(entries, size) };
  return feed.layout;
}
function scrollToEntry(entry) {
  const list = document.getElementById('feed');
  const line = list && linesOf(entriesOf(state.endpoint)).lines.find((item) => item.item === entry);
  if (!line) return;
  if (line.offset < list.scrollTop) list.scrollTop = line.offset - 30;
  else if (line.offset + line.height > list.scrollTop + list.clientHeight) list.scrollTop = line.offset + line.height - list.clientHeight;
}
function select_(entry) {
  scrollToEntry(entry);
  if (entry.session) { Object.assign(state.feed, { previewId: entry.id, preview: null }); update(); mutate(() => openSession(entry.id)); return; }
  replaceQuery({ ...state.feed.filters, selected: entry.id });
  showPreview(entry.id);
}
function feedKeys(event) {
  const { previewId } = state.feed;
  const entries = entriesOf(state.endpoint);
  if (!entries.length || event.ctrlKey || event.metaKey || event.altKey) return;
  const at = entries.findIndex((item) => item.id === previewId);
  const page = Math.max(1, Math.floor(event.currentTarget.clientHeight / heights().row) - 1);
  const to = { ArrowDown: at + 1, j: at + 1, ArrowUp: at - 1, k: at - 1, PageDown: at + page, PageUp: at - page, Home: 0, End: entries.length - 1 }[event.key];
  if (to !== undefined) { event.preventDefault(); select_(entries[Math.max(0, Math.min(entries.length - 1, to))]); return; }
  if (at < 0 || entries[at].session) return;
  if (event.key === 'Enter' || event.key === 'o') { event.preventDefault(); go('request', { id: state.feed.endpointId, request: previewId }); }
  else if (event.key === 'x') mark(previewId);
}
let lastMarked = null;
function mark(id, { range = false } = {}) {
  const { selection } = state;
  const ids = state.feed.items.map((item) => item.id);
  const [from, to] = [ids.indexOf(lastMarked), ids.indexOf(id)].sort((x, y) => x - y);
  if (range && from >= 0) set({ selection: [...new Set([...selection, ...ids.slice(from, to + 1)])] });
  else set({ selection: selection.includes(id) ? selection.filter((item) => item !== id) : [...selection, id] });
  lastMarked = id;
}
function deleteSelection(endpoint) {
  const ids = state.selection;
  confirm({ title: plural(ids.length, 'Delete {n} request?', 'Delete {n} requests?'), text: t('This cannot be undone.'), action: t('Delete'), danger: true, run: async () => {
    const done = await mutate(async () => { for (let i = 0; i < ids.length; i += 1000) await api.post(`/endpoints/${endpoint.id}/requests/delete`, { ids: ids.slice(i, i + 1000) }); }, { done: plural(ids.length, '{n} request deleted', '{n} requests deleted') });
    if (!done) return;
    state.selection = [];
    if (ids.includes(state.feed.previewId)) Object.assign(state.feed, { preview: null, previewId: null });
    await loadFeed();
  } });
}
// Tells apart rows of the same event.
const idOf = (entry) => { const found = /"id"\s*:\s*"?([\w-]{3,60})/.exec(entry.bodyPreview || ''); return found ? found[1] : ''; };
// In a mock the path says more than the name of the answer, which stands after it.
function rowName(entry) {
  const { endpoint } = state;
  if (!endpoint || endpoint.type !== 'mock' || endpoint.protocol !== 'http') return [entry.event || entry.path];
  return [entry.path.slice(endpoint.slug.length + 1) || '/', entry.event && entry.event !== entry.path && h('span', { class: 'muted' }, ` · ${entry.event}`)];
}
function feedRow(entry, position, total) {
  const selected = state.feed.previewId === entry.id;
  const chosen = state.selection.includes(entry.id);
  const common = { id: `r-${entry.id}`, class: 'feed-row', role: 'option', 'aria-selected': String(selected), 'aria-posinset': position, 'aria-setsize': total };
  if (entry.session) {
    const { session } = entry;
    return memo(entry.id, [session, session.messageCount, selected, position, total], () => h('div', { ...common, onclick: () => select_(entry) }, h('span', {}), h('span', { class: 'time mono muted' }, clock(entry.receivedAt)), h('span', { class: 'mono strong t-purple' }, 'WS'), h('span', { class: 'ellipsis' }, t('Subscriptions'), ' · ', plural(session.messageCount, '{n} message', '{n} messages')), h('span', {}), h('span', { class: 'outcome' }, sessionBadge(session)), h('span', { class: 'size' })));
  }
  return memo(entry.id, [entry, selected, chosen, position, total], () => h('div', { ...common, 'aria-checked': String(chosen), onclick: (event) => (event.shiftKey || event.ctrlKey || event.metaKey ? mark(entry.id, { range: event.shiftKey }) : select_(entry)), ondblclick: () => go('request', { id: entry.endpointId, request: entry.id }) },
    h('span', { class: 'tick', title: t('Select'), onclick: (event) => { event.stopPropagation(); mark(entry.id, { range: event.shiftKey }); } }, chosen && icon('check', { w: 11 })),
    h('span', { class: 'time mono muted' }, clock(entry.receivedAt)), method(entry.method),
    h('span', { class: 'ellipsis' }, entry.pinned && [icon('pin', { w: 12 }), ' '], entry.annotation && [icon('edit', { w: 12 }), ' '], ...rowName(entry), originBadge(entry) && [' ', originBadge(entry)], resentBadge(entry) && [' ', resentBadge(entry)]),
    status(entry.status), h('span', { class: 'outcome ellipsis' }, outcome(entry)), h('span', { class: 'size mono muted', title: idOf(entry) || bytes(entry.size) }, idOf(entry) ? `…${idOf(entry).slice(-7)}` : bytes(entry.size))));
}
function feedRows(entries) {
  const { feed } = state;
  const all = linesOf(entries);
  const { shown, before, after } = visibleLines(all, feed.top || 0, feed.viewport || 900);
  const first = entries.indexOf((shown.find((line) => line.item) || {}).item);
  let position = first;
  return [h('div', { key: 'before', style: `height:${before}px` }), shown.map((line) => (line.item ? feedRow(line.item, ++position, entries.length) : h('div', { key: `d-${line.day}`, class: 'feed-day', role: 'presentation' }, day(line.day)))), h('div', { key: 'after', style: `height:${after}px` })];
}
const watchSize = (el) => { const measure = () => { state.feed.viewport = el.clientHeight; update(); }; measure(); el._watch = new ResizeObserver(measure); el._watch.observe(el); };
function onScroll(event) {
  const { feed } = state;
  const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
  feed.scrolled = scrollTop > 60;
  if (Math.abs(scrollTop - (feed.top || 0)) > 100 || scrollTop < 100) { feed.top = scrollTop; update(); }
  if (feed.cursor && !feed.loading && scrollHeight - scrollTop - clientHeight < 300) loadFeed({ more: true });
}
// Searches kept under a name, for one endpoint or for all.
function savedSearches(endpoint, filtered) {
  if (!state.savedFilters) { state.savedFilters = []; api.get('/saved-filters').then((savedFilters) => set({ savedFilters }), () => {}); }
  const mine = state.savedFilters.filter((item) => !item.endpointId || item.endpointId === endpoint.id);
  if (!mine.length && !filtered) return null;
  const store = (filters) => mutate(async () => set({ savedFilters: await api.put('/saved-filters', { filters }) }));
  const current = mine.find((item) => Object.entries(state.feed.filters).every(([key, value]) => (item.query[key] || '') === value));
  const apply = (item) => { for (const key of Object.keys(state.feed.filters)) state.feed.filters[key] = item.query[key] || ''; replaceQuery({ ...state.feed.filters }); loadFeed(); };
  const save = () => openDialog({ render: (id) => {
    const entry = form('saved-search', { name: '', all: false });
    const send = async () => { if (await submit(entry, async ({ name, all }) => { state.savedFilters = await api.put('/saved-filters', { filters: [...state.savedFilters, { name, ...(all ? {} : { endpointId: endpoint.id }), query: Object.fromEntries(Object.entries(state.feed.filters).filter(([, value]) => value)) }] }); })) { delete state.forms['saved-search']; closeDialog(id); } };
    return dialogView({ id, size: 'narrow', title: t('Save this search'), body: h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); send(); } }, field(t('Name'), input(entry.value.name, (v) => edit(entry, (f) => { f.name = v; })), { id: 'ss-name', error: Object.values(entry.errors)[0] }), check(t('Use it in every endpoint'), entry.value.all, (on) => edit(entry, (f) => { f.all = on; })), saveBar(entry, send, { always: true, label: t('Save') })) });
  } });
  return menu((props) => button(current ? current.name : t('Saved searches'), props.onclick, { ...props, small: true, icon: 'tag' }), [
    ...mine.map((item) => ({ label: item.name, checked: item === current, run: () => apply(item) })), ...(mine.length ? [null] : []),
    ...(filtered && !current ? [{ label: t('Save this search…'), icon: 'plus', run: save }] : []), ...(current ? [{ label: t('Forget “{name}”', { name: current.name }), icon: 'trash', danger: true, run: () => store(state.savedFilters.filter((item) => item !== current)) }] : []),
  ].filter((item, i, all) => item || i < all.length - 1));
}
export function traffic(endpoint) {
  const { feed } = state;
  const filtered = Object.values(feed.filters).some(Boolean);
  const [a, b] = state.selection;
  const entries = entriesOf(endpoint);
  const clearFilters = () => { for (const key of Object.keys(feed.filters)) feed.filters[key] = ''; replaceQuery({}); loadFeed(); };
  return [
    h('div', { class: 'filters', key: 'filters', role: 'search' },
      searchInput(t('Search event, path, headers or body'), feed.filters.search, (v) => setFilter('search', v), { id: 'feed-search', 'aria-label': t('Search requests') }),
      // What is selected takes the place of the filters, so that the list stays where it is.
      state.selection.length === 0 && [select(feed.filters.method, [['', t('Any method')], ...METHODS], (v) => setFilter('method', v), { 'aria-label': t('Method'), fit: true })(),
      select(feed.filters.outcome, [['', t('Any result')], ...OUTCOME_LIST.map(([id, label]) => [id, t(label)])], (v) => setFilter('outcome', v), { 'aria-label': t('Result'), fit: true })(),
      select(feed.filters.status, [['', t('Any status')], '2xx', '3xx', '4xx', '5xx'], (v) => setFilter('status', v), { 'aria-label': t('Status'), fit: true })()],
      state.selection.length === 0 && h('span', { class: 'small muted nowrap', role: 'status' }, filtered ? plural(feed.total, '{n} found', '{n} found') : plural(feed.total, '{n} request', '{n} requests')),
      h('span', { class: 'grow' }), state.selection.length === 0 && savedSearches(endpoint, filtered),
      state.selection.length > 0 && [
        h('span', { class: 'small strong', role: 'status' }, plural(state.selection.length, '{n} selected', '{n} selected')),
        button(state.selection.length === 1 ? t('Compare: choose one more') : t('Compare'), () => go('compare', { id: endpoint.id, a, b }), { small: true, icon: 'compare', disabled: state.selection.length !== 2, title: t('Select two requests to compare them') }),
        endpoint.protocol === 'http' && button(t('Make a test'), () => testFromRequests(state.selection), { small: true, icon: 'flask', title: t('A test that repeats these events and expects these calls') }),
        button(t('Delete…'), () => deleteSelection(endpoint), { small: true, kind: 'danger', icon: 'trash' }),
        button('', () => set({ selection: [] }), { small: true, kind: 'ghost', icon: 'x', label: t('Clear the selection') })],
      button(feed.paused ? t('Resume') : t('Pause'), () => { feed.paused = !feed.paused; if (!feed.paused) loadFeed(); update(); }, { small: true, icon: feed.paused ? 'play' : 'pause' })),
    h('div', { class: `traffic ${feed.previewId ? 'open' : ''}`, key: 'traffic' },
      h('div', { class: 'feed-panel' },
        h('div', { class: 'feed-row feed-head', 'aria-hidden': 'true' }, h('span', {}), h('span', { class: 'time' }, t('Time')), h('span', {}, t('Method')), h('span', {}, endpoint.type === 'mock' && endpoint.protocol === 'http' ? t('Path') : t('Event')), h('span', {}, t('Status')), h('span', {}, t('Result')), h('span', { class: 'size' }, t('Id or size'))),
        feed.fresh > 0 && button(plural(feed.fresh, '{n} new request', '{n} new requests'), () => { feed.paused = false; feed.scrolled = false; feed.top = 0; const list = document.getElementById('feed'); if (list) list.scrollTop = 0; loadFeed(); }, { small: true, kind: 'primary fresh', icon: 'up' }),
        h('div', { id: 'feed', class: 'feed', role: 'listbox', tabindex: '0', 'aria-label': t('Captured requests'), 'aria-activedescendant': feed.previewId ? `r-${feed.previewId}` : undefined, 'aria-multiselectable': 'true', onkeydown: feedKeys, onscroll: onScroll, mount: watchSize, unmount: (el) => el._watch.disconnect() },
          entries.length > 0 && feedRows(entries),
          feed.cursor && h('div', { key: 'more', style: 'padding:14px;text-align:center' }, button(feed.loading ? t('Loading…') : t('Load older requests'), () => loadFeed({ more: true }), { small: true, disabled: feed.loading })),
          !entries.length && h('div', { key: 'empty' }, feed.loading ? loading() : feed.error ? empty(t('The requests could not be loaded'), feed.error, button(t('Try again'), () => loadFeed())) : filtered
            ? empty(t('No request matches these filters'), null, button(t('Clear filters'), clearFilters))
            : h('div', { class: 'empty' }, h('div', { class: 'strong' }, t('Waiting for the first request')), h('p', { class: 'small' }, t('Send one from a terminal, or point the provider at the address above.')), needsSignature(endpoint) ? h('p', { class: 'small' }, t('Only signed requests are accepted here, so a plain command would get 401.')) : h('div', { style: 'text-align:left;width:min(560px,100%)' }, code(sampleCurl(endpoint), { language: 'shell', id: 'sample' })), h('div', { class: 'row wrap' }, !needsSignature(endpoint) && copyButton(() => sampleCurl(endpoint), 'sample', { label: t('Copy command'), small: false }), endpoint.protocol === 'http' && button(t('Send a test request'), () => openSendEvent(endpoint), { kind: 'primary', icon: 'play' })))))),
      preview(endpoint)),
  ];
}
function preview(endpoint) {
  const { preview: request, previewId } = state.feed;
  if (!request && state.session && state.session.id === previewId) return h('section', { class: 'preview', 'aria-label': t('Selected request') }, button(t('Back to the list'), () => { state.feed.previewId = null; update(); }, { small: true, kind: 'ghost back', icon: 'chevLeft' }), transcript(state.session, endpoint));
  if (!request) return h('section', { class: 'preview', 'aria-label': t('Selected request') }, previewId ? loading() : h('p', { class: 'muted small' }, t('Select a request to see it here. Use the arrow keys to move and Enter to open.')));
  return h('section', { class: 'preview', 'aria-label': t('Selected request') },
    button(t('Back to the list'), () => { Object.assign(state.feed, { preview: null, previewId: null }); replaceQuery({ ...state.feed.filters }); update(); }, { small: true, kind: 'ghost back', icon: 'chevLeft' }),
    h('div', { class: 'row top' }, h('div', { class: 'grow' }, h('h2', { class: 'break' }, callName(request)), h('div', { class: 'row wrap' }, method(request.method), !isCall(request) && h('code', { class: 'break small' }, request.path), status(request.status), outcome(request), originBadge(request))),
      endpoint.protocol === 'http' && linkButton(t('Replay'), href('request', { id: endpoint.id, request: request.id }, { replay: '1' }), { small: true, icon: 'replay' }), linkButton(t('Open'), href('request', { id: endpoint.id, request: request.id }), { small: true, kind: 'primary' }), requestMenu(request, endpoint)),
    request.annotation && note('', request.annotation), diagnosis(request, endpoint), resentLine(request), answerLine(request, endpoint), callbackLine(request.callbacks, endpoint), bodyView(request, 'preview'));
}
function requestMenu(request, endpoint) {
  return moreMenu(t('More actions'), [
    { label: state.selection.includes(request.id) ? t('Unselect') : t('Select'), icon: 'check', run: () => mark(request.id) },
    { label: request.annotation ? t('Edit the note') : t('Add a note'), icon: 'edit', run: () => { state.busy.note = request.id; if (state.route.name !== 'request') go('request', { id: endpoint.id, request: request.id }); else update(); } },
    { label: request.pinned ? t('Unpin') : t('Pin: never clean up'), icon: 'pin', run: async () => { const fresh = await mutate(() => api.patch(`/requests/${request.id}`, { pinned: !request.pinned })); if (!fresh) return; state.feed.items = state.feed.items.map((item) => (item.id === fresh.id ? { ...item, pinned: fresh.pinned } : item)); if (state.feed.previewId === fresh.id) state.feed.preview = fresh; if (state.request && state.request.id === fresh.id) state.request = fresh; update(); } },
    ...(endpoint.protocol === 'http' ? [{ label: t('Make a test from it'), icon: 'flask', run: () => testFromRequests([request.id]) }] : []),
    { label: t('Download'), icon: 'download', run: () => mutate(() => api.download(`/requests/${request.id}/export`, 'request.json')) },
    null,
    { label: t('Delete this request'), icon: 'trash', danger: true, run: () => {
      removeWithUndo(request.id, `/requests/${request.id}`, t('Request deleted'), async () => { if (state.feed.endpointId === endpoint.id) await loadFeed(); refreshLists(); });
      state.selection = state.selection.filter((id) => id !== request.id);
      if (state.route.name === 'request') go('endpoint', { id: endpoint.id, tab: 'traffic' });
      else { Object.assign(state.feed, { preview: null, previewId: null }); replaceQuery({ ...state.feed.filters }); update(); }
    } },
  ]);
}
export function clearHistory(endpoint) {
  confirm({ title: t('Clear the history of {name}?', { name: endpoint.name }), danger: true, action: t('Delete {n} requests', { n: number(state.feed.endpointId === endpoint.id ? state.feed.total : endpoint.requestCount) }),
    text: t('All stored requests of this endpoint are deleted, pinned ones too. This cannot be undone.'), details: h('div', {}, button(t('Download them first'), () => mutate(() => api.download(`/endpoints/${endpoint.id}/requests/export`, `${endpoint.slug}.json`)), { icon: 'download' })),
    run: async () => { if (!await mutate(() => api.del(`/endpoints/${endpoint.id}/requests`), { done: t('History cleared') })) return; Object.assign(state.feed, { preview: null, previewId: null }); if (state.feed.endpointId) await loadFeed(); } });
}

// ---------------- detail ----------------
function fields(entries, id) {
  if (!entries.length) return empty(t('Nothing here'));
  return h('div', { class: 'card flush' }, h('div', { class: 'kv' }, entries.map(([name, value], i) => h('div', { key: `${name}${i}` }, h('span', { class: 'name' }, name), h('span', {}, String(value)), h('span', { style: 'padding-block:2px' }, copyIcon(String(value), `${id}${i}`, t('Copy {name}', { name })))))));
}
const formEntries = (text) => [...new URLSearchParams(text)];
// A GraphQL call reads better as an operation than as JSON with a long string.
function operationOf(request) {
  if (request.outcome !== 'graphql' || !request.body) return null;
  try { const { query, variables, operationName } = JSON.parse(request.body); return typeof query === 'string' ? { query, variables, operationName } : null; } catch { return null; }
}
function bodyView(request, id) {
  const operation = operationOf(request);
  if (operation && !state.busy[`json-${id}`]) return h('div', { class: 'stack tight' },
    h('div', { class: 'row wrap' }, h('h3', { class: 'grow' }, operation.operationName ? String(operation.operationName) : t('Operation')), button(t('See as JSON'), () => { state.busy[`json-${id}`] = true; update(); }, { small: true }), copyButton(operation.query, `op-${id}`)),
    code(operation.query, { language: 'graphql', id: `op-${id}` }), operation.variables && Object.keys(operation.variables).length > 0 && [h('h3', {}, t('Variables')), code(JSON.stringify(operation.variables), { language: 'json', id: `vars-${id}` })],
    id === 'preview' && request.responseBody && [h('h3', {}, t('Response')), code(request.responseBody, { id: `resp-${id}`, short: true })]);
  const isForm = /x-www-form-urlencoded/i.test(request.contentType || '');
  const tree = hasTree(request.body, request.id);
  const mode = state.busy[`mode-${id}`] || (isForm ? 'form' : tree && request.body.length > 50_000 ? 'tree' : 'formatted');
  const choose = (value) => () => { state.busy[`mode-${id}`] = value; update(); };
  if (request.body == null && request.bodyBase64) return note('', h('div', { class: 'strong' }, t('Binary body, {size}', { size: bytes(request.size) })), h('div', { style: 'margin-top:8px' }, button(t('Download the original'), () => mutate(() => api.download(`/requests/${request.id}/body`, 'body.bin')), { small: true, icon: 'download' })));
  if (!request.body) return h('p', { class: 'muted small' }, request.outcome === 'rate_limited' ? t('The body was not stored.') : t('No body.'));
  const large = /\d{17,}/.test(request.body.slice(0, 50_000));
  return h('div', { class: 'stack tight' },
    h('div', { class: 'row wrap' }, h('h3', { class: 'grow' }, t('Request body')), h('div', { class: 'segmented', role: 'group', 'aria-label': t('View') }, [isForm && ['form', t('Form')], ['formatted', t('Formatted')], tree && ['tree', t('Tree')], ['raw', t('Raw')]].filter(Boolean).map(([value, label]) => h('button', { key: value, type: 'button', 'aria-pressed': String(mode === value), onclick: choose(value) }, label))), copyButton(request.body, `body-${id}`)),
    request.bodyBase64 && h('p', { class: 'small muted' }, t('Decompressed for reading. '), h('button', { class: 'link', type: 'button', onclick: () => mutate(() => api.download(`/requests/${request.id}/body`, 'body.bin')) }, t('Download the original'))),
    large && mode !== 'raw' && h('p', { class: 'small muted' }, t('Numbers are shown exactly as received. JavaScript would round the long ones.')),
    mode === 'form' ? fields(formEntries(request.body), `form-${id}`) : mode === 'tree' && tree ? treeView(request.body, request.id) : code(request.body, { id: `body-${id}`, raw: mode === 'raw' }));
}
function headerEntries(request) { return request.rawHeaders || Object.entries(request.headers || {}); }
function responseView(request) {
  if (request.outcome === 'pending') return loading();
  return h('div', { class: 'stack' },
    h('div', { class: 'row' }, h('span', { class: 'muted small' }, t('Answered with')), status(request.responseStatus), h('span', { class: 'muted small' }, duration(request.durationMs)), request.forwardedTo && h('span', { class: 'small break' }, t('by {target}', { target: request.forwardedTo }))),
    fields(Object.entries(request.responseHeaders || {}), 'rh'),
    request.responseBody ? code(request.responseBody, { id: 'response' }) : h('p', { class: 'muted small' }, t('No body, or it is not text.')));
}
function annotation(request) {
  const key = `note-${request.id}`;
  const entry = form(key, { annotation: request.annotation || '' });
  // The content matters more than an empty box, so the note opens on demand.
  if (!request.annotation && !isDirty(entry) && state.busy.note !== request.id) return h('div', {}, button(t('Add a note'), () => { state.busy.note = request.id; update(); requestAnimationFrame(() => { const el = document.getElementById('rq-note'); if (el) el.focus(); }); }, { small: true, icon: 'edit' }));
  const save = () => submit(entry, async (value) => { const fresh = await api.patch(`/requests/${request.id}`, value); state.request = fresh; return { annotation: fresh.annotation || '' }; });
  return h('form', { class: 'stack tight plain', onsubmit: (event) => { event.preventDefault(); save(); } }, field(t('Your note'), textarea(entry.value.annotation, (v) => edit(entry, (f) => { f.annotation = v; }), { rows: 2, style: 'min-height:58px', placeholder: t('What is special about this request?') }), { id: 'rq-note' }), saveBar(entry, save, { label: t('Save note') }));
}
export function requestScreen(endpoint) {
  const { request } = state;
  if (!request || !endpoint) return loading();
  const tab = state.requestTab;
  const query = [...new URLSearchParams(request.rawQuery || '')];
  const tabs = [['body', t('Request body')], ['headers', t('Headers'), headerEntries(request).length], ['query', t('Query'), query.length], ['response', t('Response')], ['replays', t('Replays'), (state.replays || []).length]];
  const back = state.route.query.from === 'dashboard' ? [t('Back to dashboard'), href('dashboard')] : [t('Back to traffic'), href('endpoint', { id: endpoint.id, tab: 'traffic' }, window.innerWidth > 900 ? { selected: request.id } : {})];
  return h('div', { class: 'page' },
    h('div', {}, linkButton(back[0], back[1], { kind: 'ghost', small: true, icon: 'chevLeft' })),
    h('div', { class: 'page-head' }, h('div', { class: 'grow stack tight' }, h('h1', {}, callName(request)), h('div', { class: 'row wrap' }, method(request.method), (!isCall(request) || request.rawQuery) && h('code', { class: 'break' }, request.path + (request.rawQuery || '')), status(request.status), outcome(request), originBadge(request))),
      copyMenu(request, endpoint), button(t('Replay'), () => set({ replay: state.replay ? null : newReplay(request, endpoint) }), { kind: 'primary', icon: 'replay', 'aria-expanded': String(!!state.replay) }), requestMenu(request, endpoint)),
    diagnosis(request, endpoint), resentLine({ status: request.status, resent: (state.replays || [])[0] || request.resent }),
    answerLine(request, endpoint), callbackLine(request.callbacks, endpoint), state.replay && replayPanel(request, endpoint),
    h('dl', { class: 'meta' }, [[t('Received'), stamp(request.receivedAt)], [t('From'), request.ip || '—'], [t('Size'), bytes(request.size)], [t('Type'), request.contentType || '—'], [t('Took'), duration(request.durationMs)], request.replayOf && [t('Replay of'), h('a', { class: 'link', href: href('request', { id: endpoint.id, request: request.replayOf }) }, request.replayOf)]].filter(Boolean).map(([label, value]) => h('div', { key: label }, h('dt', {}, label), h('dd', {}, value)))),
    annotation(request),
    h('div', { class: 'tabs', role: 'tablist' }, tabs.map(([id, label, count]) => h('button', { key: id, type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': String(tab === id), 'aria-controls': 'panel', onclick: () => { state.requestTab = id; replaceQuery({ ...state.route.query, tab: id }); update(); } }, label, count > 0 && h('span', { class: 'muted' }, number(count))))),
    h('div', { id: 'panel', role: 'tabpanel', 'aria-labelledby': `tab-${tab}` },
      tab === 'headers' ? fields(headerEntries(request), 'h') : tab === 'query' ? fields(query, 'q') : tab === 'response' ? responseView(request) : tab === 'replays' ? replayList() : bodyView(request, 'detail')));
}
// A signature is only good for some minutes, so it is made again wherever that is
// possible: a replay that is refused for its age says nothing.
export const newReplay = (request, endpoint) => ({ target: endpoint.forwardTarget || endpoint.urls.local, method: request.method, edit: false, body: request.body || '', headers: '', resign: !!(endpoint.config.hmac.enabled && endpoint.config.hmac.secret), includeCredentials: false });
function replayPanel(request, endpoint) {
  const form = state.replay;
  const change = (key) => (value) => { form[key] = value; form.error = null; update(); };
  const targets = [[endpoint.urls.local, t('This endpoint')], endpoint.forwardTarget && [endpoint.forwardTarget, t('Your app')]].filter(Boolean);
  const send = async (event) => {
    event.preventDefault();
    let headers;
    try { headers = form.edit && form.headers.trim() ? Object.fromEntries(form.headers.split('\n').filter((line) => line.trim()).map((line) => { const at = line.indexOf(':'); if (at < 1) throw new Error(t('Write each header as "Name: value".')); return [line.slice(0, at).trim(), line.slice(at + 1).trim()]; })) : undefined; }
    catch (error) { change('error')(error.message); form.error = error.message; update(); return; }
    try {
      form.result = await mutate(() => api.post(`/requests/${request.id}/replay`, { target: form.target, method: form.method, resign: form.resign, includeCredentials: form.includeCredentials, ...(form.edit ? { body: form.body, headers } : {}) }), { busy: 'replay', quiet: true });
      await openRequest(request.id);
    } catch (error) { form.error = Object.values(error.fields)[0] || error.message; }
    update();
  };
  const { result } = form;
  return h('form', { class: 'card stack', onsubmit: send },
    field(t('Send again to'), input(form.target, change('target'), { mono: true }), { error: form.error }),
    h('div', { class: 'row wrap' }, targets.length > 1 && segmented(t('Send again to'), form.target, targets, change('target')), !form.edit && !request.bodyBase64 && button(t('Edit before sending'), () => change('edit')(true), { small: true, icon: 'edit' })),
    form.edit && [field(t('Method'), select(form.method, METHODS, change('method'))), field(t('Headers to change'), textarea(form.headers, change('headers'), { mono: true, placeholder: 'X-Example: value' })), field(t('Body'), textarea(form.body, change('body'), { mono: true, rows: 8 }))],
    endpoint.config.hmac.enabled && h('div', {}, check(t('Sign again with the current time and secret'), form.resign, change('resign')), !form.resign && h('p', { class: 'small t-warning' }, t('The original signature is only valid for a few minutes, so this may be refused.'))),
    check(t('Include credentials and signatures even when the address is new'), form.includeCredentials, change('includeCredentials')),
    h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn primary', disabled: state.busy.replay }, state.busy.replay ? t('Sending…') : t('Send')), button(t('Close'), () => set({ replay: null }), { kind: 'ghost' })),
    result && h('div', { class: 'stack tight', role: 'status' }, result.ok ? h('div', { class: 'row wrap' }, t('Sent to {target}', { target: result.target }), '·', status(result.status), '·', duration(result.durationMs)) : note('danger', t('Not delivered to {target}: {reason}', { target: result.target, reason: result.error })), result.credentialsRemoved && h('p', { class: 'small muted' }, t('Credentials were left out because this address is new.')), result.body && code(result.body, { short: true, id: 'replayed' })));
}
function replayList() {
  const list = state.replays || [];
  if (!list.length) return empty(t('Not replayed yet'));
  return h('div', { class: 'card flush' }, list.map((item) => h('details', { key: item.id, class: 'list-row', style: 'display:block' }, h('summary', {}, method(item.method), ' ', h('span', { class: 'break' }, item.target), ' ', item.error ? h('span', { class: 't-danger' }, item.error) : status(item.status), ' ', h('span', { class: 'muted small' }, `${duration(item.durationMs)} · ${relative(item.at)}`)), item.body && h('div', { style: 'margin-top:8px' }, code(item.body, { short: true, id: item.id })))));
}

// ---------------- compare ----------------
const describeHeaders = (request) => headerEntries(request).map(([name, value]) => `${name.toLowerCase()}: ${value}`).sort();
export function compareScreen(endpoint) {
  const { compare } = state;
  if (!compare || !endpoint) return loading();
  const { a, b } = compare;
  const mode = state.busy.compare || 'body';
  const { rows, coarse } = mode === 'response' ? compare.response : compare;
  const side = (request, label) => h('a', { class: 'card card-link grow', href: href('request', { id: endpoint.id, request: request.id }) }, h('div', { class: 'small muted' }, label), h('div', { class: 'strong break' }, callName(request)), h('div', { class: 'row wrap small' }, method(request.method), status(request.status), h('span', { class: 'muted' }, stamp(request.receivedAt))));
  const lines = (left, right) => { const l = new Set(left), r = new Set(right); return [...left.filter((x) => !r.has(x)).map((text) => ({ type: 'del', text })), ...right.filter((x) => !l.has(x)).map((text) => ({ type: 'add', text }))].sort((x, y) => x.text.split(':')[0].localeCompare(y.text.split(':')[0])); };
  const shown = mode === 'body' || mode === 'response' ? rows : mode === 'headers' ? lines(describeHeaders(a), describeHeaders(b)) : lines([...new URLSearchParams(a.rawQuery)].map(([k, v]) => `${k}: ${v}`), [...new URLSearchParams(b.rawQuery)].map(([k, v]) => `${k}: ${v}`));
  return h('div', { class: 'page' }, h('div', {}, linkButton(t('Back to traffic'), href('endpoint', { id: endpoint.id, tab: 'traffic' }), { kind: 'ghost', small: true, icon: 'chevLeft' })), h('h1', {}, t('Compare')),
    h('div', { class: 'row wrap', style: 'align-items:stretch' }, side(a, t('− Older')), side(b, t('+ Newer'))),
    h('div', { class: 'row wrap' }, h('div', { class: 'segmented', role: 'group', 'aria-label': t('What to compare') }, [['body', t('Body')], ['headers', t('Headers')], ['query', t('Query')], ['response', t('Response')]].map(([id, label]) => h('button', { key: id, type: 'button', 'aria-pressed': String(mode === id), onclick: () => { state.busy.compare = id; update(); } }, label))), h('span', { class: 'small muted' }, a.status !== b.status && mode === 'response' && `${t('Status {a} and {b}', { a: a.status, b: b.status })} · `, plural(Math.max(shown.filter((row) => row.type === 'add').length, shown.filter((row) => row.type === 'del').length), '{n} line differs', '{n} lines differ'))),
    coarse && note('', t('These bodies are too different and too large for a line-by-line comparison.')),
    shown.length ? h('div', { class: 'card flush diff' }, shown.slice(0, 5000).map((row, i) => h('div', { key: i, class: row.type }, h('span', { class: 'n' }, row.an || ''), h('span', { class: 'n' }, row.bn || ''), h('span', { 'aria-label': row.type === 'add' ? t('added') : row.type === 'del' ? t('removed') : undefined }, row.type === 'add' ? '+' : row.type === 'del' ? '−' : ''), h('span', {}, row.text)))) : empty(t('No differences')));
}
