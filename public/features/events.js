// Sending events: one, as its provider would, or many as on a bad day.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { duration, number, plural, t } from '../core/i18n.js';
import { edit, form, isDirty, openDialog, state, submit, update } from '../core/store.js';
import { go, href } from '../core/data.js';
import { headersFromText, numeric } from '../core/drafts.js';
import { badge, button, code, codeEditor, dialogView, field, input, loading, METHODS, note, outcome, segmented, select, status, suggest, templateSuggestions, textarea, toggle } from '../components/base.js';
import { exampleBody, examplePath, routesOf } from './mock.js';
import { callbackLine, callbacksOpen, diagnose } from './traffic.js';
import { missingCredential } from './how.js';

const TEST_BODY = '{\n  "type": "test.event",\n  "id": "evt_{{randomInt 1000 9999}}"\n}';
let catalog = null;

export function openSendEvent(endpoint, route = null) {
  const key = `ep-${endpoint.id}-send`;
  // An answer from before would look like the answer to this call.
  const open = state.forms[key];
  if (open) { open.result = null; open.report = null; if (endpoint.type === 'mock' && open.routeId !== (route ? route.id : null)) delete state.forms[key]; }
  if (!catalog) api.get('/events/catalog').then((list) => { catalog = list; const entry = state.forms[key]; if (entry && !entry.touched) start(entry); update(); }, () => { catalog = []; update(); });
  const mock = endpoint.type === 'mock';
  const first = mock ? route || routesOf(endpoint)[0] : null;
  const draftFor = (item, method = item.methods[0]) => ({ method, path: examplePath(item.path), body: exampleBody(item) || (item.path.includes('oauth') ? '{}' : TEST_BODY) });
  // The provider this webhook was set up for is the likely one.
  function start(entry) {
    const known = !mock && catalog && catalog.find((item) => item.signature === endpoint.provider && endpoint.signed || endpoint.slug.includes(item.id));
    if (known) choose(entry, known.id);
  }
  function choose(entry, provider) {
    const found = catalog.find((item) => item.id === provider);
    Object.assign(entry.value, { provider, type: found ? found.events[0].type : '', body: found ? found.events[0].body : TEST_BODY });
  }
  openDialog({ render: (id) => {
    if (!catalog) return dialogView({ id, title: t('Send a request'), size: 'wide', body: loading() });
    const fresh = !state.forms[key];
    const entry = form(key, { mode: 'one', provider: '', type: '', body: TEST_BODY, headersText: '', method: 'POST', path: '', ...(mock ? draftFor(first) : {}), sign: true, copies: 5, duplicates: 1, shuffle: true, concurrency: 3, retries: 3, badSignatures: 1 });
    if (fresh) { entry.routeId = route ? route.id : null; start(entry); }
    const { value, errors } = entry;
    const provider = catalog.find((item) => item.id === value.provider);
    const change = (name, map = (v) => v) => (v) => { entry.touched = true; edit(entry, (f) => { f[name] = map(v); }); };
    const many = value.mode === 'many';
    const send = () => submit(entry, async (v) => {
      entry[v.mode === 'many' ? 'report' : 'result'] = null;
      const event = { endpointId: endpoint.id, ...(v.provider ? { provider: v.provider, type: v.type } : {}), headers: headersFromText(v.headersText), body: v.body };
      if (v.mode === 'many') entry.report = await api.post('/events/simulate', { ...event, copies: v.copies, duplicates: v.duplicates, shuffle: v.shuffle, concurrency: v.concurrency, retries: v.retries, badSignatures: v.badSignatures });
      else { entry.request = null; entry.result = await api.post('/events/send', { ...event, sign: v.sign, authenticate: v.sign, ...(mock ? { path: v.path } : {}), method: v.method, ...(['GET', 'HEAD'].includes(v.method) ? { body: '' } : {}) }); follow(entry); }
    });
    // Changes on the page behind this dialog, which the mock does not know yet.
    const unsaved = mock ? Object.entries(state.forms).filter(([name, item]) => name.startsWith(`ep-${endpoint.id}-`) && name !== key && item.save && isDirty(item)).map(([, item]) => item) : [];
    const saveAndSend = async () => { for (const item of unsaved) await item.save(); if (!unsaved.some(isDirty)) await send(); };
    const missing = missingCredential(endpoint.config);
    const count = (label, name, hint) => field(label, input(value[name], change(name, numeric), { type: 'number', min: 0 }), { id: `se-${name}`, error: errors[name], hint });
    return dialogView({
      id, size: 'wide', title: mock ? t('Call {name}', { name: endpoint.name }) : t('Send an event to {name}', { name: endpoint.name }),
      body: h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); send(); } },
        entry.result && !many && sentView(entry, endpoint),
        missing && !entry.result && note('warning', h('div', { class: 'strong' }, endpoint.config.hmac.enabled && !endpoint.config.hmac.reject ? t('Signatures cannot be checked yet') : t('This will be refused')), h('a', { class: 'link', href: href('endpoint', { id: endpoint.id, tab: 'settings' }), onclick: () => { state.dialogs = []; } }, missing)),
        unsaved.length > 0 && note('warning', h('div', { class: 'row wrap' }, h('span', { class: 'grow' }, t('This mock has changes that are not saved. The call uses what is saved.')), button(t('Save and send'), saveAndSend, { small: true }))),
        !mock && segmented(t('How'), value.mode, [['one', t('One event')], ['many', t('Test repeats and order')]], change('mode')),
        mock && routesOf(endpoint).length > 1 && field(t('Route'), select(`${value.method} ${value.path}`, [...routesOf(endpoint).flatMap((item) => item.methods.map((name) => [`${name} ${examplePath(item.path)}`, `${name} ${item.path}${item.name ? ` — ${item.name}` : ''}`])), ...(routesOf(endpoint).some((item) => item.methods.includes(value.method) && examplePath(item.path) === value.path) ? [] : [[`${value.method} ${value.path}`, t('Another address')]])], (v) => { const item = routesOf(endpoint).find((one) => one.methods.some((name) => `${name} ${examplePath(one.path)}` === v)); if (item) edit(entry, (f) => { Object.assign(f, draftFor(item, v.split(' ')[0])); }); }), { id: 'se-route' }),
        mock ? h('div', { class: 'row top wrap' }, h('div', { style: 'width:130px' }, field(t('Method'), select(value.method, METHODS, change('method')), { id: 'se-method' })), h('div', { style: 'flex:1 1 220px' }, field(t('Path'), suggest(value.path, change('path'), [...new Set(routesOf(endpoint).map((route) => examplePath(route.path)))], { mono: true }), { id: 'se-path', error: errors.path })))
          : h('div', { class: 'grid2' }, field(t('Provider'), select(value.provider, [['', t('Plain test')], ...catalog.map((item) => [item.id, item.name])], (v) => { entry.touched = true; edit(entry, () => choose(entry, v)); }), { id: 'se-provider' }),
            provider && field(t('Event'), select(value.type, provider.events.map((item) => item.type), (type) => edit(entry, (f) => { f.type = type; f.body = provider.events.find((item) => item.type === type).body; })), { id: 'se-type', hint: h('a', { class: 'link', href: provider.docs, target: '_blank', rel: 'noreferrer' }, t('Documentation')) })),
        !(mock && ['GET', 'HEAD'].includes(value.method)) && h('div', { class: 'field' }, h('span', { class: 'label' }, t('Body')), codeEditor(value.body, change('body'), { rows: many ? 5 : 9, label: t('Body'), suggestions: templateSuggestions('mockResponse').filter((item) => item.group === t('Generated')) }), errors.body && h('div', { class: 'error', role: 'alert' }, t(errors.body))),
        many && h('div', { class: 'stack' },
          h('div', { class: 'grid3' }, count(t('Different events'), 'copies'), count(t('Extra copies of each'), 'duplicates'), count(t('At the same time'), 'concurrency'), count(t('Retries after a failure'), 'retries'), count(t('With a wrong signature'), 'badSignatures', endpoint.signed ? undefined : t('This endpoint does not verify signatures'))),
          toggle(t('Out of order'), value.shuffle, () => change('shuffle')(!value.shuffle))),
        !many && h('details', {}, h('summary', {}, t('Options')), h('div', { class: 'stack', style: 'margin-top:12px' }, field(t('Headers'), textarea(value.headersText, change('headersText'), { mono: true, rows: 2, placeholder: 'X-Example: value' }), { id: 'se-headers', error: errors.headers, hint: t('One per line') }), toggle(t('With the right credentials and signature'), value.sign, () => change('sign')(!value.sign), { hint: t('Turn off to see how an impostor is treated.') }))),
        many && entry.saving && note('', t('Sending and retrying. This can take up to a minute.')),
        entry.failed && !Object.keys(errors).length && note('danger', entry.failed),
        entry.report && many && reportView(entry.report, endpoint)),
      footer: (close) => [entry.result && entry.result.requestId && !many && button(t('Open the request'), () => { close(); go('request', { id: endpoint.id, request: entry.result.requestId }); }), button(t('Close'), close), button(entry.saving ? t('Sending…') : t('Send'), send, { kind: 'primary', icon: 'play', disabled: entry.saving })],
    });
  } });
}
// Reads what became of it: why it was refused, and what the mock sent afterwards.
async function follow(entry) {
  const { result } = entry;
  if (!result || !result.requestId) return;
  for (let i = 0; i < 16 && entry.result === result; i++) {
    const request = await api.get(`/requests/${result.requestId}`).catch(() => null);
    if (!request || entry.result !== result) return;
    entry.request = request;
    update();
    if (!callbacksOpen(request.callbacks)) return;
    await new Promise((resolve) => { setTimeout(resolve, 500); });
  }
}
// Above the form, where the next one is sent from: what happened to the last.
function sentView(entry, endpoint) {
  const { result, request } = entry;
  const mock = endpoint.type === 'mock';
  const found = request && diagnose(request, endpoint);
  return h('div', { class: 'card inset stack tight', role: 'status', key: `sent-${result.requestId || result.durationMs}`, mount: (el) => el.scrollIntoView({ block: 'nearest' }) },
    result.ok ? h('div', { class: 'row wrap' }, h('strong', {}, t('Answered')), status(result.status), h('span', { class: 'muted' }, duration(result.durationMs)), result.outcome && outcome(request || result), result.signature === 'valid' && badge(t('Valid signature'), 'success')) : note(mock ? 'warning' : 'danger', mock ? t('The connection ended without an answer. That is expected if this response is set to fail.') : result.error || t('No answer'), mock && result.error && h('div', { class: 'small muted mono' }, result.error)),
    found && found.tone !== 'info' && note(found.tone, h('div', { class: 'strong' }, found.title), found.text && h('div', { class: 'break' }, found.text), found.fix && h('a', { class: 'link', href: found.fix.href, onclick: () => { state.dialogs = []; } }, found.fix.label)),
    request && callbackLine(request.callbacks, endpoint, () => { state.dialogs = []; }),
    result.body && !(found && found.tone === 'danger') && code(result.body, { short: true, id: 'sent' }));
}
function reportView(report, endpoint) {
  const good = report.attempts.filter((item) => !item.badSignature);
  const silent = !report.delivered && good.length > 0 && good.every((item) => item.outcome === 'forward_failed' || !item.status);
  const webhook = endpoint.type === 'inspector';
  const line = (good, text) => h('li', { class: 'row' }, badge(good ? '✓' : '!', good ? 'success' : 'warning'), text);
  return h('div', { class: 'card inset stack', role: 'status', key: `report-${report.sends}-${report.slowestMs}`, mount: (el) => el.scrollIntoView({ block: 'nearest' }) },
    silent ? note('danger', h('div', { class: 'strong' }, t('Your app did not answer any of them')), t('Start it, or check the address in “Forward and answer”, and send again. Nothing can be said about repeats yet.'))
      : webhook && !endpoint.forwardTarget ? note('', t('These events were only captured here. To test your app, first forward this webhook to it.'), ' ', h('a', { class: 'link', href: href('endpoint', { id: endpoint.id, tab: 'behavior' }) }, t('Forward and answer')))
        : report.delivered === report.events && note('success', h('div', { class: 'strong' }, t('Your app accepted every event')), t('Now look inside your app: each of the {events} events must have had effect only once, although {sends} arrived, and in any order.', { events: number(report.events), sends: number(good.length) })),
    h('ul', { class: 'stack tight' },
      line(report.delivered === report.events, t('{delivered} of {events} events were accepted, in {sends} sends', { delivered: number(report.delivered), events: number(report.events), sends: number(report.sends) })),
      report.retried > 0 && line(report.delivered === report.events, plural(report.retried, '{n} send was a retry', '{n} sends were retries')),
      report.attempts.some((item) => item.badSignature) && line(!report.badSignaturesAccepted, report.badSignaturesAccepted ? plural(report.badSignaturesAccepted, '{n} wrong signature was accepted', '{n} wrong signatures were accepted') : t('Every wrong signature was refused')),
      report.notSent > 0 && line(false, plural(report.notSent, '{n} was not sent, the time ran out', '{n} were not sent, the time ran out'))),
    h('div', { class: 'small muted' }, t('Typical answer {median}, slowest {slowest}', { median: duration(report.medianMs), slowest: duration(report.slowestMs) })),
    h('details', {}, h('summary', { class: 'small' }, t('Every send, in order')), h('div', { class: 'scroll-x', style: 'max-height:260px;overflow:auto' }, h('table', { class: 'data' }, h('tbody', {}, report.attempts.map((item) => h('tr', { key: item.order }, h('td', {}, item.requestId ? h('a', { class: 'link', href: href('request', { id: endpoint.id, request: item.requestId }), onclick: () => { state.dialogs = []; } }, item.order) : item.order), h('td', {}, item.badSignature ? t('Wrong signature') : t('Event {n}', { n: item.event }), item.duplicate && ` · ${t('copy')}`, item.attempt > 1 && ` · ${t('attempt {n}', { n: item.attempt })}`), h('td', {}, item.status ? status(item.status) : h('span', { class: 't-danger' }, item.error)), h('td', { class: 'nowrap' }, duration(item.durationMs)))))))));
}
