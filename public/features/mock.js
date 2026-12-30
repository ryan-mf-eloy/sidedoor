// Behavior of an HTTP mock: routes, responses, rules, memory and callbacks.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { number, plural, t } from '../core/i18n.js';
import { edit, form, isDirty, mutate, openDialog, removeWithUndo, state, submit, toast, update, visible } from '../core/store.js';
import { refreshLists, go, loadEndpoint, loadRuns, openRun, replaceQuery } from '../core/data.js';
import { behaviorDraft, behaviorForApi, eventDraft, eventForApi, headersFromText, headersToText, numeric, previewTemplate } from '../core/drafts.js';
import { badge, button, code, codeEditor, confirm, dialogView, field, input, menu, method, METHODS, miniToggle, moreMenu, note, saveBar, searchInput, select, status as statusMark, suggest, templateInput, templateSuggestions, textarea, toggle } from '../components/base.js';
import { PROVIDERS } from './lists.js';
import { credentials } from './endpoint.js';
import { answerText } from './how.js';
import { flowTabs } from '../components/flow.js';

const base = (endpoint) => `/endpoints/${endpoint.id}`;
const reload = async (endpoint) => { const fresh = await loadEndpoint(endpoint.id); refreshLists(); return fresh; };
export const languageOf = (type) => (/json/i.test(type) ? 'json' : /xml/i.test(type) ? 'xml' : /html/i.test(type) ? 'html' : 'text');
export function moveButtons(path, index, total, after) {
  const move = (direction) => () => mutate(async () => { await api.post(`${path}/move`, { direction }); await after(); });
  return h('span', { class: 'row', style: 'gap:2px' }, button('', move('up'), { small: true, kind: 'ghost', icon: 'up', label: t('Move up'), disabled: index === 0 }), button('', move('down'), { small: true, kind: 'ghost', icon: 'down', label: t('Move down'), disabled: index === total - 1 }));
}

// ---------------- routes ----------------
// The first route is stored in the endpoint itself; the others have their own id.
export function routesOf(endpoint) {
  return [{ id: null, name: '', enabled: true, methods: endpoint.allowedMethods && endpoint.allowedMethods.length ? endpoint.allowedMethods : [endpoint.method], path: endpoint.path, pathMode: endpoint.pathMode, mode: endpoint.mode, selection: endpoint.selection || {}, scenarios: endpoint.scenarios, matchRules: endpoint.matchRules, validation: endpoint.validation }, ...(endpoint.routes || [])];
}
export function patchRoute(endpoint, route, patch) {
  if (route.id) return api.patch(`/routes/${route.id}`, patch);
  const { methods, name: _name, enabled: _enabled, ...rest } = patch;
  return api.patch(base(endpoint), { ...rest, ...(methods ? { method: methods[0], allowedMethods: methods.length > 1 ? methods : null } : {}) });
}
const keyOf = (route) => route.id || 'first';
const formKey = (endpoint, route, name) => `ep-${endpoint.id}-${keyOf(route)}-${name}`;
const pick = (route) => replaceQuery({ ...state.route.query, route: route.id || undefined, response: undefined });

export function mockBehavior(endpoint) {
  const routes = visible(routesOf(endpoint).map((route) => ({ ...route, id: route.id })));
  const chosen = routes.find((route) => route.id && route.id === state.route.query.route) || routes[0];
  const other = state.route.query.route === 'other';
  const { record } = endpoint;
  const passed = record && record.mode !== 'off' && record.target ? record.target.replace(/^\w+:\/\//, '') : null;
  const search = state.busy.routeSearch || '';
  const shown = routes.filter((route) => `${route.methods.join(' ')} ${route.path} ${route.name}`.toLowerCase().includes(search.toLowerCase()));
  return [
    h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, plural(routes.length, '{n} route', '{n} routes')),
      endpoint.failNext > 0 && badge(plural(endpoint.failNext, 'The next call fails', 'The next {n} calls fail'), 'warning'),
      button(t('Remembered values'), () => openMemory(endpoint), { small: true }),
      moreMenu(t('More for this mock'), [
        { label: t('Make the next call fail'), icon: 'warning', run: () => failNext(endpoint, (endpoint.failNext || 0) + 1) },
        ...(endpoint.failNext ? [{ label: t('Cancel the ordered failures'), icon: 'x', run: () => failNext(endpoint, 0) }] : []),
        { label: t('Start over…'), icon: 'replay', run: () => startOver(endpoint) },
      ]),
      button(t('Add route'), () => addRoute(endpoint), { kind: 'primary', small: true, icon: 'plus' })),
    h('div', { class: 'split routes' },
      h('div', { class: 'stack tight' },
        routes.length > 8 && searchInput(t('Search routes'), search, (v) => { state.busy.routeSearch = v; update(); }),
        h('nav', { class: 'card flush route-list', 'aria-label': t('Routes') }, shown.map((route) => h('button', { key: keyOf(route), type: 'button', class: 'list-row', 'aria-current': route === chosen && !other ? 'true' : undefined, onclick: () => { pick(route); update(); } },
          h('span', { class: 'grow' }, h('span', { class: 'row wrap', style: 'gap:2px 6px' }, route.methods.map((name) => h('span', { key: name }, method(name))), h('code', { class: `break ${route.enabled ? '' : 'muted'}` }, route.path, route.pathMode === 'prefix' && '/…')), route.name && h('span', { class: 'small muted' }, route.name)),
          !route.enabled && badge(t('Off')), Object.entries(state.forms).some(([key, entry]) => key.startsWith(`ep-${endpoint.id}-${keyOf(route)}-`) && isDirty(entry)) && badge(t('Unsaved'), 'warning'))), !shown.length && h('p', { class: 'small muted', style: 'padding:12px' }, t('Nothing found')),
          h('button', { key: 'other', type: 'button', class: 'list-row', 'aria-current': other ? 'true' : undefined, onclick: () => { pick({ id: 'other' }); update(); } }, h('span', { class: 'grow' }, t('Any other call')), h('span', { class: 'small muted ellipsis' }, passed ? `→ ${passed}` : '404')))),
      other ? h('div', { key: 'other', class: 'stack' }, recording(endpoint)) : h('div', { key: keyOf(chosen), class: 'stack' }, routeEditor(endpoint, chosen))),
  ];
}
// One thing at a time: what is answered, when another answer is chosen, what is
// sent afterwards, and the address itself.
function routeEditor(endpoint, route) {
  const drafts = (...names) => Object.entries(state.forms).some(([key, entry]) => names.some((name) => key.startsWith(formKey(endpoint, route, name))) && isDirty(entry));
  const callbackCount = route.scenarios.reduce((sum, item) => sum + (item.events || []).length, 0);
  const ruleCount = visible(route.matchRules).length;
  const unsaved = (...names) => (drafts(...names) ? badge(t('Unsaved'), 'warning') : null);
  // In the order a call goes through them.
  const parts = [
    { id: 'route', icon: 'globe', title: t('Address and checks'), text: `${route.methods.join(', ')} ${route.path}${route.validation ? ` · ${t('body checked')}` : ''}`, mark: unsaved('address', 'schemacheck') },
    { id: 'rules', icon: 'compare', title: t('Rules'), text: ruleCount ? plural(ruleCount, '{n} rule picks the answer', '{n} rules pick the answer') : t('None: the same answer for all'), off: !ruleCount, mark: unsaved('match-') },
    { id: 'responses', icon: 'replay', title: t('Responses'), text: answerText({ ...route, scenarios: visible(route.scenarios) }), mark: unsaved('scenario-', 'order') },
    { id: 'callbacks', icon: 'send', title: t('Callbacks'), text: callbackCount ? plural(callbackCount, '{n} is sent afterwards', '{n} are sent afterwards') : t('None: nothing is sent afterwards'), off: !callbackCount },
  ];
  const part = parts.some(({ id }) => id === state.route.query.part) ? state.route.query.part : 'responses';
  const show = (id) => { replaceQuery({ ...state.route.query, part: id === 'responses' ? undefined : id }); update(); };
  return [
    routeHead(endpoint, route),
    flowTabs(parts, part, show, t('Parts of this route')),
    h('div', { id: 'part-panel', key: part, class: 'stack', role: 'tabpanel', 'aria-labelledby': `part-${part}` },
      part === 'responses' && responses(endpoint, route), part === 'rules' && matching(endpoint, route), part === 'callbacks' && routeCallbacks(endpoint, route),
      part === 'route' && [routeCard(endpoint, route), schemaCheck({ key: formKey(endpoint, route, 'schemacheck'), validation: route.validation, save: async (validation) => { const fresh = await patchRoute(endpoint, route, { validation }); await reload(endpoint); return fresh; } })]),
  ];
}
function routeHead(endpoint, route) {
  const remove = () => { removeWithUndo(route.id, `/routes/${route.id}`, t('Route {path} deleted', { path: route.path }), () => reload(endpoint)); pick({ id: null }); };
  return h('div', { class: 'row wrap' }, h('h3', { class: 'grow break' }, `${route.methods.join(', ')} ${route.path}`),
    route.id && [miniToggle(t('This route is on'), route.enabled, () => mutate(async () => { await patchRoute(endpoint, route, { enabled: !route.enabled }); await reload(endpoint); })), button('', remove, { small: true, kind: 'ghost', icon: 'trash', label: t('Delete route') })]);
}
// Which of the responses is used when no rule decides.
function responseOrder(endpoint, route) {
  const read = (r) => ({ use: r.mode === 'sequence' ? 'sequence' : r.selection && r.selection.random ? 'random' : 'active', onEnd: (r.selection && r.selection.onEnd) || 'repeat', key: (r.selection && r.selection.key) || '' });
  const entry = form(formKey(endpoint, route, 'order'), read(route));
  const { value } = entry;
  const change = (key) => (v) => edit(entry, (f) => { f[key] = v; });
  const save = () => submit(entry, async ({ use, onEnd, key }) => {
    const saved = await patchRoute(endpoint, route, { mode: use === 'sequence' ? 'sequence' : 'single', selection: use === 'sequence' ? { random: false, onEnd, key: key || '' } : use === 'random' ? { random: true } : { random: false } });
    await reload(endpoint);
    return read(route.id ? saved : routesOf(saved)[0]);
  });
  return h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    h('div', { class: 'grid2' }, field(t('Which response is used'), select(value.use, [['active', t('Always the active one')], ['sequence', t('In sequence')], ['random', t('At random, by weight')]], change('use')), { id: 'ad-use' }),
      value.use === 'sequence' && [field(t('After the last one'), select(value.onEnd, [['repeat', t('Start again')], ['stay', t('Repeat the last one')], ['default', t('Use the active one')]], change('onEnd')), { id: 'ad-end' }), field(t('Count separately for each'), input(value.key, change('key'), { mono: true, placeholder: 'params.id' }), { id: 'ad-key', hint: t('Optional. For example params.id, or request.headers.x-user') })]),
    saveBar(entry, save));
}
function routeCallbacks(endpoint, route) {
  const list = visible(route.scenarios);
  if (!list.length) return h('p', { class: 'small muted' }, t('No responses'));
  const chosen = list.find((item) => item.id === state.route.query.response) || list.find((item) => (item.events || []).length) || list.find((item) => item.active) || list[0];
  return [
    list.length > 1 && field(t('After which response'), select(chosen.id, list.map((item) => [item.id, `${item.status} ${item.name}${(item.events || []).length ? ` (${item.events.length})` : ''}`]), (id) => { replaceQuery({ ...state.route.query, response: id }); update(); }), { id: 'cb-response' }),
    callbacks(endpoint, chosen, list.filter((item) => item !== chosen)),
  ];
}
const failNext = (endpoint, count) => mutate(async () => { await api.patch(base(endpoint), { failNext: count }); await reload(endpoint); });
function startOver(endpoint) {
  confirm({ title: t('Start over?'), text: t('The mock forgets its remembered values and goes back to the first response of each sequence. The history is kept.'), action: t('Start over'), run: () => mutate(async () => { await api.post(`${base(endpoint)}/reset`, {}); await reload(endpoint); }, { done: t('The mock starts over') }) });
}
function methodPicker(value, onchange) {
  return h('div', { class: 'row wrap', role: 'group', 'aria-label': t('Methods') }, METHODS.map((name) => { const on = value.includes(name); return h('button', { key: name, type: 'button', class: 'btn sm', 'aria-pressed': String(on), style: on ? 'border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)' : '', onclick: () => onchange(on ? value.filter((other) => other !== name) : METHODS.filter((other) => other === name || value.includes(other))) }, name); }));
}
// The names of the parts that change, and an address with something in them.
export const paramsOf = (path) => [...String(path || '').matchAll(/:([\w-]+)|\{([\w-]+)\}/g)].map((found) => found[1] || found[2]);
export const examplePath = (path) => String(path || '').replace(/:([\w-]+)|\{([\w-]+)\}/g, (_all, a, b) => (/txid/i.test(a || b) ? 'example00000000000000000000001' : '123')).replace(/\/\*$/, '/123');
export function pathHint(path) {
  const [name] = paramsOf(path);
  return name ? t('In the answer, write {value} where it should appear.', { value: `{{params.${name}}}` }) : t('Use :id for a part that changes, as in /orders/:id.');
}
// Suggestions that name the parts of this very address.
export function suggestionsFor(path) {
  const own = paramsOf(path).map((name) => ({ token: `{{params.${name}}}`, group: t('Incoming request'), label: name, description: t('What came in this part of the address.') }));
  return [...own, ...templateSuggestions('mockResponse')];
}
// A name written without braces is sent as plain text, which is rarely meant.
export function bareName(body) {
  const found = /"((?:params|state|request\.(?:body|query|headers))\.[\w.-]+)"/.exec(String(body || ''));
  return found ? h('div', { class: 'small t-warning', role: 'status' }, t('“{text}” is sent as it is. To insert its value, write {value}.', { text: found[1], value: `{{${found[1]}}}` })) : null;
}
// A body with every field this route reads, so that a first call can work.
export function exampleBody(route) {
  const names = new Set();
  const text = JSON.stringify([(route.scenarios || []).map((item) => [item.body, item.behavior]), (route.scenarios || []).map((item) => (item.events || []).map((event) => event.request.payload))]);
  for (const found of text.matchAll(/request\.body\.([\w.]+)/g)) names.add(found[1]);
  for (const rule of route.matchRules || []) for (const item of [rule, ...((rule.conditions && rule.conditions.items) || [])]) if (item.when === 'body' && item.key) names.add(item.key);
  if (!names.size) return null;
  const value = (name) => (/valor|amount|price|original|total/i.test(name) ? (/original/.test(name) ? '10.00' : 10) : /expira/i.test(name) ? 3600 : /chave|email/i.test(name) ? 'ana@example.com' : /devedor|customer|cliente/i.test(name) ? { nome: 'Ana Lima', cpf: '12345678909' } : /webhookUrl|url/i.test(name) ? 'http://localhost:3000/webhook' : 'example');
  const out = {};
  for (const name of [...names].sort((a, b) => a.length - b.length)) {
    const parts = name.split('.');
    let at = out;
    parts.slice(0, -1).forEach((part) => { if (!at[part] || typeof at[part] !== 'object') at[part] = {}; at = at[part]; });
    if (!(parts.at(-1) in at)) at[parts.at(-1)] = value(name);
  }
  return JSON.stringify(out, null, 2);
}
const pathField = (value, onchange, error, id) => field(t('Path'), input(value, onchange, { mono: true, placeholder: '/orders/:id' }), { error, id, hint: pathHint(value) });
function addRoute(endpoint) {
  const key = 'new-route';
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, { methods: [], path: '/', status: 200, body: '{\n  "ok": true\n}' });
    const { value, errors } = entry;
    const save = async () => {
      let created;
      if (!await submit(entry, async ({ methods, path, status, body }) => { created = await api.post(`${base(endpoint)}/routes`, { methods, path, scenarios: [{ name: t('Default'), status, body, contentType: 'application/json' }] }); })) return;
      state.dialogs = state.dialogs.filter((item) => item.id !== id);
      pick(created);
      await reload(endpoint);
    };
    return dialogView({ id, title: t('Add route'), dirty: () => isDirty(entry), body: h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); } },
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('Methods')), methodPicker(value.methods, (methods) => edit(entry, (f) => { f.methods = methods; })), errors.methods && h('div', { class: 'error', role: 'alert' }, t('Choose at least one method'))),
      pathField(value.path, (v) => edit(entry, (f) => { f.path = v; }), errors.path, 'nr-path'),
      field(t('Status'), input(value.status, (v) => edit(entry, (f) => { f.status = numeric(v); }), { type: 'number', min: 200, max: 599 }), { id: 'nr-status', error: errors['scenarios.0.status'] }),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('Response body')), codeEditor(value.body, (v) => edit(entry, (f) => { f.body = v; }), { key: `nb-${paramsOf(value.path).join()}`, rows: 5, label: t('Response body'), suggestions: suggestionsFor(value.path) }), bareName(value.body), errors['scenarios.0.body'] && h('div', { class: 'error' }, t(errors['scenarios.0.body']))),
      saveBar(entry, save, { label: t('Add route'), always: true })) });
  } });
}
function routeCard(endpoint, route) {
  const read = (r) => ({ methods: [...r.methods], path: r.path, pathMode: r.pathMode || 'exact', name: r.name || '' });
  const entry = form(formKey(endpoint, route, 'address'), read(route));
  const { value, errors } = entry;
  const change = (key) => (v) => edit(entry, (f) => { f[key] = v; });
  const save = () => submit(entry, async ({ name, methods, path, pathMode }) => {
    if (!methods.length) throw Object.assign(new Error(t('Choose at least one method')), { fields: { methods: 'Required' } });
    const saved = await patchRoute(endpoint, route, { methods, path, pathMode, ...(route.id ? { name } : {}) });
    await reload(endpoint);
    return read(route.id ? saved : routesOf(saved)[0]);
  });
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('Methods')), methodPicker(value.methods, change('methods')), errors.methods && h('div', { class: 'error', role: 'alert' }, t('Choose at least one method'))),
    h('div', { class: 'grid2' }, pathField(value.path, change('path'), errors.path, 'ad-path'), field(t('Path matches'), select(value.pathMode, [['exact', t('Exactly this path')], ['prefix', t('This path and everything below it')]], change('pathMode')), { id: 'ad-mode' })),
    route.id && field(t('Name'), input(value.name, change('name'), { placeholder: t('Optional') }), { id: 'ad-name' }),
    saveBar(entry, save));
}

// ---------------- responses ----------------
function responses(endpoint, route) {
  const list = visible(route.scenarios);
  const chosen = list.find((item) => item.id === state.route.query.response) || list.find((item) => item.active) || list[0];
  const choose = (id) => { replaceQuery({ ...state.route.query, response: id }); update(); };
  const sequence = route.mode === 'sequence';
  const random = !sequence && route.selection && route.selection.random;
  const add = async (from) => {
    const copy = from && { status: from.status, delay: from.delay, headers: from.headers, body: from.body, contentType: from.contentType, behavior: from.behavior && Object.keys(from.behavior).length ? from.behavior : null };
    const created = await mutate(() => api.post(`${base(endpoint)}/scenarios`, { ...(route.id ? { routeId: route.id } : {}), ...(copy ? { ...copy, name: t('{name} copy', { name: from.name }) } : { name: t('Response {n}', { n: list.length + 1 }), status: 200, body: '{\n  "ok": true\n}', contentType: 'application/json' }) }));
    if (!created) return;
    choose(created.id);
    await reload(endpoint);
  };
  return h('section', { class: 'card stack' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h3', {}, t('Responses')), h('p', { class: 'small muted' }, sequence ? t('Each call gets the next response.') : random ? t('Each call gets one of them, more often the heavier ones.') : list.length > 1 ? t('The active one answers. Switch to another to see how your app copes with it.') : t('What this route answers. Add another, such as an error, and switch between them.'))), button(t('Add response'), () => add(), { small: true, icon: 'plus' })),
    list.length > 1 && responseOrder(endpoint, route),
    list.length > 0 && h('div', { class: 'card inset flush' }, list.map((item) => h('div', { key: item.id, class: 'list-row response-row', 'aria-current': chosen && item.id === chosen.id ? 'true' : undefined }, h('button', { type: 'button', class: 'row grow', onclick: () => choose(item.id) },
      statusMark(item.status), h('span', { class: 'grow ellipsis' }, item.name),
      item.behavior && item.behavior.fault && badge(t(FAULTS[item.behavior.fault]), 'warning'), item.behavior && item.behavior.stream && badge(t('Stream'), 'info'), item.delay > 0 && h('span', { class: 'small muted' }, `${number(item.delay)} ms`), isDirty(state.forms[formKey(endpoint, route, `scenario-${item.id}`)]) && badge(t('Unsaved'), 'warning')),
    !sequence && !random && (item.active ? badge(t('Active response'), 'success') : button(t('Make active'), () => mutate(async () => { await api.post(`/scenarios/${item.id}/activate`); await reload(endpoint); }), { small: true, label: t('Make {name} active', { name: item.name }) }))))),
    chosen ? h('div', { key: chosen.id, class: 'stack' }, scenarioEditor(endpoint, route, chosen, list, add)) : h('p', { class: 'small muted' }, t('No responses')));
}
const FAULTS = { close: 'Close without answering', reset: 'Reset the connection', truncate: 'Cut the answer in half', hang: 'Never answer', slow: 'Send very slowly', 'invalid-json': 'Send broken JSON' };
function scenarioEditor(endpoint, route, scenario, list, add) {
  const read = (s) => ({ name: s.name, status: s.status, delay: s.delay, contentType: s.contentType || '', headersText: headersToText(s.headers), body: s.body || '', behavior: behaviorDraft(s.behavior) });
  const entry = form(formKey(endpoint, route, `scenario-${scenario.id}`), read(scenario));
  const { value, errors } = entry;
  const extra = value.behavior;
  const change = (key, map = (v) => v) => (v) => edit(entry, (f) => { f[key] = map(v); });
  const behave = (key, map = (v) => v) => (v) => edit(entry, (f) => { f.behavior[key] = map(v); });
  const save = () => submit(entry, async ({ headersText, behavior, ...rest }) => { const fresh = await api.patch(`/scenarios/${scenario.id}`, { ...rest, headers: headersFromText(headersText), behavior: behaviorForApi(behavior) }); await reload(endpoint); return read(fresh); });
  const suggestions = suggestionsFor(route.path);
  const sequence = route.mode === 'sequence';
  const random = !sequence && route.selection && route.selection.random;
  const unusual = extra.fault || extra.stream || extra.actions.length || extra.raw || extra.delayMax !== '';
  return h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    h('div', { class: 'row wrap' }, h('h3', { class: 'grow' }, scenario.name),
      button(t('Duplicate'), () => add(scenario), { small: true, icon: 'copy' }),
      list.length > 1 && button('', () => removeWithUndo(scenario.id, `/scenarios/${scenario.id}`, t('Response “{name}” deleted', { name: scenario.name }), () => reload(endpoint)), { small: true, kind: 'ghost', icon: 'trash', label: t('Delete response') })),
    field(t('Name'), input(value.name, change('name')), { error: errors.name, id: 'sc-name' }),
    h('div', { class: 'grid3' },
      field(t('Status'), input(value.status, change('status', numeric), { type: 'number', min: 200, max: 599 }), { error: errors.status, id: 'sc-status' }),
      field(t('Delay (ms)'), input(value.delay, change('delay', numeric), { type: 'number', min: 0, max: 60000 }), { error: errors.delay, id: 'sc-delay' }),
      field(t('Content type'), suggest(value.contentType, change('contentType'), CONTENT_TYPES, { mono: true }), { error: errors.contentType, id: 'sc-type' }),
      sequence && field(t('Times in a row'), input(extra.times, behave('times', numeric), { type: 'number', min: 1, placeholder: '1' }), { error: errors['behavior.times'], id: 'sc-times' }),
      random && field(t('Weight'), input(extra.weight, behave('weight', numeric), { type: 'number', min: 0, placeholder: '1' }), { error: errors['behavior.weight'], id: 'sc-weight' })),
    !extra.stream && h('div', { class: 'field' }, h('span', { class: 'label' }, t('Response body')), codeEditor(value.body, change('body'), { key: languageOf(value.contentType), language: languageOf(value.contentType), rows: 9, label: t('Response body'), suggestions }), bareName(value.body), errors.body && h('div', { class: 'error', role: 'alert' }, t(errors.body))),
    extra.stream && h('div', { class: 'field' }, h('span', { class: 'label' }, t('Pieces of the stream, as a JSON list')), codeEditor(extra.streamText, behave('streamText'), { key: 'stream', rows: 9, label: t('Pieces of the stream, as a JSON list'), suggestions }), errors['behavior.stream'] && h('div', { class: 'error', role: 'alert' }, errors['behavior.stream']), h('div', { class: 'hint' }, t('Each has data and, if wanted, event, id and delayMs.'))),
    field(t('Headers'), textarea(value.headersText, change('headersText'), { mono: true, rows: 3, placeholder: 'X-Example: value' }), { error: errors.headers, id: 'sc-headers', hint: t('One per line') }),
    h('details', { open: !!unusual }, h('summary', {}, t('Failures, streaming and memory')), h('div', { class: 'stack', style: 'margin-top:12px' },
      h('div', { class: 'grid2' }, field(t('Fail like this'), select(extra.fault, [['', t('Do not fail')], ...Object.entries(FAULTS).map(([id, label]) => [id, t(label)])], behave('fault')), { id: 'sc-fault' }), field(t('Random delay up to (ms)'), input(extra.delayMax, behave('delayMax', numeric), { type: 'number', min: 0, max: 60000 }), { id: 'sc-delaymax', error: errors['behavior.delayMax'], hint: t('Between the delay above and this') })),
      toggle(t('Answer in pieces, as a stream'), extra.stream, () => edit(entry, (f) => { f.behavior.stream = !f.behavior.stream; }), { hint: t('Server-sent events, or lines of JSON.') }),
      toggle(t('Send exactly as written'), extra.raw, () => edit(entry, (f) => { f.behavior.raw = !f.behavior.raw; }), { hint: t('Text between {{ }} is not replaced.') }),
      h('div', { class: 'stack tight' }, h('h3', {}, t('Remember')), h('p', { class: 'small muted' }, t('Values kept between calls. Use them in any response as state.name.')),
        extra.actions.map((action, i) => { const set_ = (name) => (v) => edit(entry, (f) => { f.behavior.actions[i][name] = v; }); return h('div', { key: i, class: 'row wrap' },
          h('div', { style: 'flex:1 1 140px' }, select(action.op, [['set', t('Set')], ['add', t('Add to')], ['merge', t('Merge')], ['delete', t('Forget')]], set_('op'), { 'aria-label': t('Action') })()),
          h('div', { style: 'flex:1 1 120px' }, input(action.key, set_('key'), { mono: true, 'aria-label': t('Name'), placeholder: 'total' })({ id: `ac-${i}-key` })),
          action.op !== 'delete' && h('div', { style: 'flex:2 1 160px' }, templateInput(action.valueText, set_('valueText'), suggestions, { 'aria-label': t('Value'), placeholder: '{{request.body.id}}' })({ id: `ac-${i}-value` })),
          button('', () => edit(entry, (f) => { f.behavior.actions.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'trash', label: t('Remove action {n}', { n: i + 1 }) })); }),
        h('div', {}, button(t('Add value'), () => edit(entry, (f) => { f.behavior.actions.push({ op: 'set', key: '', valueText: '' }); }), { small: true, icon: 'plus' }))))),
    saveBar(entry, save));
}

// ---------------- rules ----------------
const fieldOptions = (mock) => [['header', t('Header')], ['body', t('Body field')], ['query', t('Query parameter')], ...(mock ? [['params', t('Part of the path')], ['state', t('Remembered value')]] : []), ['method', t('Method')], ['path', t('Path')]];
const CONTENT_TYPES = ['application/json', 'text/plain', 'text/html', 'application/xml', 'text/event-stream'];
const opOptions = () => [['equals', t('equals')], ['≠', t('is not')], ['contains', t('contains')], ['regex', t('matches regex')], ['not_regex', t('does not match regex')], ['exists', t('exists')], ['not_exists', t('does not exist')], ['>', t('greater than')], ['<', t('less than')]];
const PLACEHOLDER = { header: 'x-event', body: 'data.status', query: 'page', params: 'id', state: 'total' };
// A rule in words: body amount greater than 1000.
export const ruleText = (rule) => [rule, ...((rule.conditions && rule.conditions.items) || [])].map((item) => [(fieldOptions(true).find(([id]) => id === item.when) || [0, item.when])[1].toLowerCase(), item.key, (opOptions().find(([id]) => id === item.op) || [0, item.op])[1], item.value].filter((text) => text !== '' && text != null).join(' ')).join(rule.conditions && rule.conditions.match === 'any' ? t(' or ') : t(' and '));
// One condition, shared by forwarding rules and response rules.
export function condition(rule, name, change, id, mock = false) {
  const op = ['ne', 'not_equal'].includes(rule.op) ? '≠' : rule.op;
  return h('div', { class: 'row wrap grow' },
    h('div', { style: 'flex:1 1 130px' }, select(rule[name], fieldOptions(mock), (v) => change(name, v), { 'aria-label': t('What to look at') })()),
    PLACEHOLDER[rule[name]] && h('div', { style: 'flex:1 1 130px' }, input(rule.key, (v) => change('key', v), { mono: true, 'aria-label': t('Name'), placeholder: PLACEHOLDER[rule[name]] })({ id: `${id}-key` })),
    h('div', { style: 'flex:1 1 130px' }, select(op, opOptions(), (v) => change('op', v), { 'aria-label': t('Comparison') })()),
    !/exists$/.test(rule.op) && h('div', { style: 'flex:1 1 130px' }, input(rule.value, (v) => change('value', v), { mono: true, 'aria-label': t('Value'), placeholder: t('value') })({ id: `${id}-value` })));
}
// A rule is stored as soon as it is added, and cannot be without a field to look at.
const NO_FIELD = 'field';
function matching(endpoint, route) {
  const list = visible(route.matchRules);
  const targets = route.scenarios.map((item) => [item.id, item.name]);
  const add = () => mutate(async () => { await api.post(`${base(endpoint)}/match-rules`, { ...(route.id ? { routeId: route.id } : {}), when: 'body', key: NO_FIELD, op: 'equals', value: '', then: (route.scenarios.find((item) => !item.active) || route.scenarios[0]).id, enabled: true }); await reload(endpoint); });
  // Made here, so that a rule does not send the person away and back.
  const newResponse = async (change) => {
    const created = await mutate(() => api.post(`${base(endpoint)}/scenarios`, { ...(route.id ? { routeId: route.id } : {}), name: t('Error'), status: 422, body: `{\n  "error": "${t('Not accepted')}"\n}`, contentType: 'application/json' }));
    if (!created) return;
    await reload(endpoint);
    change('then', created.id);
  };
  return h('section', { class: 'card stack' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h3', {}, t('Choose a response by request')), h('p', { class: 'small muted' }, t('The first rule that matches decides, whatever response is active.'), !list.length && ` ${t('For example: when the body field amount is greater than 10000, answer “Declined”.')}`)), button(t('Add rule'), add, { small: true, icon: 'plus', disabled: !route.scenarios.length })),
    list.map((rule, i) => {
      const read = (r) => ({ when: r.when, key: r.key === NO_FIELD && r.when === 'body' && !r.value ? '' : r.key || '', op: r.op, value: r.value || '', then: r.then, enabled: !!r.enabled, match: (r.conditions && r.conditions.match) || 'all', more: ((r.conditions && r.conditions.items) || []).map((item) => ({ when: item.when, key: item.key || '', op: item.op, value: item.value || '' })) });
      const entry = form(formKey(endpoint, route, `match-${rule.id}`), read(rule));
      const { value } = entry;
      const change = (key, v) => edit(entry, (f) => { f[key] = v; });
      const save = () => submit(entry, async ({ match, more, ...rest }) => { const fresh = await api.patch(`/match-rules/${rule.id}`, { ...rest, conditions: more.length ? { match, items: more } : null }); await reload(endpoint); return read(fresh); });
      return h('form', { key: rule.id, class: 'card inset stack', onsubmit: (event) => { event.preventDefault(); save(); } },
        h('div', { class: 'row' }, h('h3', { class: 'grow' }, t('Rule {n}', { n: i + 1 })), !value.enabled && badge(t('Off'), 'warning'), miniToggle(t('Rule {n} is on', { n: i + 1 }), value.enabled, () => change('enabled', !value.enabled)), moveButtons(`/match-rules/${rule.id}`, i, list.length, () => reload(endpoint)),
          button('', () => removeWithUndo(rule.id, `/match-rules/${rule.id}`, t('Rule deleted'), () => reload(endpoint)), { small: true, kind: 'ghost', icon: 'trash', label: t('Remove rule {n}', { n: i + 1 }) })),
        condition(value, 'when', change, `match-${rule.id}`, true),
        value.more.map((item, n) => h('div', { key: n, class: 'row' }, condition(item, 'when', (key, v) => edit(entry, (f) => { f.more[n][key] = v; }), `match-${rule.id}-${n}`, true), button('', () => edit(entry, (f) => { f.more.splice(n, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove condition') }))),
        h('div', { class: 'row wrap' }, button(t('Add condition'), () => edit(entry, (f) => { f.more.push({ when: 'header', key: '', op: 'equals', value: '' }); }), { small: true, icon: 'plus' }), value.more.length > 0 && select(value.match, [['all', t('All must match')], ['any', t('Any may match')]], (v) => change('match', v), { 'aria-label': t('Conditions'), fit: true })()),
        field(t('Answer with'), select(value.then, [...targets, ['+', t('A new response…')]], (v) => (v === '+' ? newResponse(change) : change('then', v))), { id: `match-${rule.id}-then`, error: entry.errors.then, hint: h('button', { type: 'button', class: 'link', onclick: () => { replaceQuery({ ...state.route.query, part: undefined, response: value.then }); update(); } }, t('Edit this response')) }),
        saveBar(entry, save));
    }));
}

// ---------------- schema, recording, memory ----------------
const SAMPLE_SCHEMA = '{\n  "type": "object",\n  "required": ["id"],\n  "properties": {\n    "id": { "type": "string" }\n  }\n}';
export function schemaCheck({ key, validation, save: send }) {
  const read = (v) => ({ on: !!v, schemaText: v ? JSON.stringify(v.schema, null, 2) : SAMPLE_SCHEMA, reject: !!(v && v.reject) });
  const entry = form(key, read(validation));
  const { value, errors } = entry;
  const save = () => submit(entry, async ({ on, schemaText, reject }) => {
    let schema;
    try { schema = JSON.parse(schemaText); } catch (error) { if (on) throw Object.assign(new Error(error.message), { fields: { schema: `${t('Invalid JSON')}: ${error.message}` } }); }
    return read((await send(on ? { schema, reject } : null)).validation);
  });
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    toggle(t('Check the body against a schema'), value.on, () => edit(entry, (f) => { f.on = !f.on; }), { hint: t('JSON Schema. Bodies that do not fit are marked, or refused.') }),
    value.on && [codeEditor(value.schemaText, (v) => edit(entry, (f) => { f.schemaText = v; }), { rows: 8, label: t('Schema') }), Object.values(errors).slice(0, 1).map((message) => h('div', { key: 'e', class: 'error', role: 'alert' }, t(message))), toggle(t('Refuse what does not fit'), value.reject, () => edit(entry, (f) => { f.reject = !f.reject; }), { hint: t('Answers 422 with the list of problems.') })],
    saveBar(entry, save));
}
function recording(endpoint) {
  const read = (e) => ({ target: (e.record && e.record.target) || '', mode: (e.record && e.record.mode) || 'off' });
  const entry = form(`ep-${endpoint.id}-record`, read(endpoint));
  const { value, errors } = entry;
  const save = () => submit(entry, async (v) => { const fresh = await api.patch(base(endpoint), { record: v.target.trim() ? v : null }); state.endpoint = fresh; return read(fresh); });
  return h('form', { class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    h('div', {}, h('h3', {}, t('Calls that fit no route')), h('p', { class: 'small muted' }, t('They get status 404. If the real API exists, they can go on to it, and its answers can become routes here. Cookies and credentials are not kept.'))),
    h('div', { class: 'grid2' }, field(t('Address of the real API'), input(value.target, (v) => edit(entry, (f) => { f.target = v; }), { mono: true, placeholder: 'https://api.example.com' }), { id: 'rec-target', error: errors['record.target'] || errors.record }), field(t('Pass on'), select(value.mode, [['off', t('Nothing')], ['fallback', t('Only calls that fit no route')], ['record', t('Every call, and keep the answers as routes')]], (v) => edit(entry, (f) => { f.mode = v; })), { id: 'rec-mode' })),
    saveBar(entry, save));
}
async function openMemory(endpoint) {
  const loaded = await mutate(() => api.get(`${base(endpoint)}/state`));
  if (!loaded) return;
  const key = 'memory';
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, { text: JSON.stringify(loaded.values, null, 2) });
    const save = async () => {
      const done = await submit(entry, async ({ text }) => {
        let values;
        try { values = JSON.parse(text); } catch (error) { throw new Error(`${t('Invalid JSON')}: ${error.message}`, { cause: error }); }
        await api.put(`${base(endpoint)}/state`, { values });
      });
      if (done) { state.dialogs = state.dialogs.filter((item) => item.id !== id); toast(t('Saved'), { kind: 'success' }); }
    };
    return dialogView({ id, title: t('Remembered values'), dirty: () => isDirty(entry), body: h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); } }, h('p', { class: 'small muted' }, t('What this mock keeps between calls. Change it to put the mock in any situation.')), codeEditor(entry.value.text, (v) => edit(entry, (f) => { f.text = v; }), { rows: 10, label: t('Remembered values') }), saveBar(entry, save, { always: true })) });
  } });
}

// ---------------- callbacks ----------------
function callbacks(endpoint, scenario, others = []) {
  const list = visible([...(scenario.events || [])].sort((a, b) => a.position - b.position));
  return h('section', { class: 'card stack' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h3', {}, t('Callbacks')), h('p', { class: 'small muted' }, t('Requests sent to your app after this response, in this order.'), !list.length && ` ${t('For example: a payment API answers “processing”, and two seconds later sends a webhook that says “paid”.')}`)),
      list.length > 0 && button(t('Run now'), () => testCallbacks(endpoint, scenario), { small: true, icon: 'play' }), button(t('Add callback'), () => editCallback(endpoint, scenario, null, others), { small: true, icon: 'plus' })),
    list.length > 0 && h('div', { class: 'card inset flush' }, list.map((event, i) => h('div', { key: event.id, class: 'list-row' },
      h('div', { class: 'grow' }, h('button', { type: 'button', class: 'link strong', onclick: () => editCallback(endpoint, scenario, event) }, event.name), h('div', { class: 'mono muted ellipsis' }, `${event.request.method} ${event.request.url}`),
        h('div', { class: 'small muted' }, [event.schedule.delayMs ? t('after {n} ms', { n: number(event.schedule.delayMs) }) : t('at once'), event.schedule.repeatCount > 1 && t('{n} times', { n: event.schedule.repeatCount }), event.schedule.retryCount > 0 && plural(event.schedule.retryCount, '{n} retry', '{n} retries')].filter(Boolean).join(' · '))),
      miniToggle(t('{name} is on', { name: event.name }), event.enabled, () => mutate(async () => { await api.patch(`/scenario-events/${event.id}`, { enabled: !event.enabled }); await reload(endpoint); })),
      moveButtons(`/scenario-events/${event.id}`, i, list.length, () => reload(endpoint)),
      button('', () => removeWithUndo(event.id, `/scenario-events/${event.id}`, t('Callback “{name}” deleted', { name: event.name }), () => reload(endpoint)), { small: true, kind: 'ghost', icon: 'trash', label: t('Delete {name}', { name: event.name }) })))));
}
const EVENT_PROVIDERS = { stripe: ['sha256', 'Stripe-Signature', 'hex'], github: ['sha256', 'X-Hub-Signature-256', 'hex'], shopify: ['sha256', 'X-Shopify-Hmac-Sha256', 'base64'], twilio: ['sha1', 'X-Twilio-Signature', 'base64'], slack: ['sha256', 'X-Slack-Signature', 'hex'], custom: ['sha256', 'X-Signature', 'hex'] };
function editCallback(endpoint, scenario, event = null, others = []) {
  const key = `ep-${endpoint.id}-event-${event ? event.id : 'new'}`;
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, { ...eventDraft(event || {}), everywhere: false });
    const { value, errors } = entry;
    const { request, schedule } = value;
    const change = (target, name, map = (v) => v) => (v) => edit(entry, () => { target[name] = map(v); });
    const suggestions = templateSuggestions('event');
    const save = async () => {
      if (!await submit(entry, async ({ everywhere, ...draft }) => { const body = eventForApi(draft); if (event) await api.patch(`/scenario-events/${event.id}`, body); else for (const item of everywhere ? [scenario, ...others] : [scenario]) await api.post(`/scenarios/${item.id}/events`, body); })) return;
      state.dialogs = state.dialogs.filter((item) => item.id !== id);
      delete state.forms[key];
      await reload(endpoint);
    };
    const hooks = state.endpoints.filter((item) => item.type === 'inspector' && item.protocol === 'http');
    // One of our own that asks for a signature or a password: both ends are known here.
    const hook = hooks.find((item) => [item.urls.local, item.urls.public].filter(Boolean).some((url) => request.url === url || request.url.startsWith(`${url}/`)));
    const asks = hook && { sign: hook.config.hmac.enabled && !request.hmac.enabled, login: hook.config.auth.enabled && !request.auth.enabled };
    const known = hook && (!asks.sign || !!EVENT_PROVIDERS[hook.config.hmac.provider]);
    const comply = () => mutate(async () => {
      const { hmac, auth } = await api.get(`/endpoints/${hook.id}/secrets`);
      edit(entry, () => {
        if (asks.sign) { const { provider } = hook.config.hmac; const [algo, header, encoding] = EVENT_PROVIDERS[provider]; Object.assign(request.hmac, { enabled: true, provider, algo, header, encoding, ...(provider === 'custom' ? { algo: hook.config.hmac.algo || algo, header: hook.config.hmac.header || header, encoding: hook.config.hmac.encoding || encoding } : {}), secret: hmac.secret }); }
        if (asks.login) Object.assign(request.auth, hook.config.auth, auth, { enabled: true });
      });
    });
    // Filled in with the answer this callback comes after.
    const answer = previewTemplate(scenario.body || '');
    const sampleOf = (text) => previewTemplate(text, { response: { status: scenario.status, body: answer } });
    const more = !!event && (request.hmac.enabled || request.auth.enabled || !!request.headersText || Number(schedule.repeatCount) > 1 || Number(schedule.retryCount) > 0) || Object.keys(errors).some((name) => /hmac|auth|headers|schedule\.(repeat|retry)|timeout|contentType/.test(name));
    const count = (label, name) => field(label, input(schedule[name], change(schedule, name, numeric), { type: 'number', min: 0 }), { error: errors[`schedule.${name}`], id: `ev-${name}` });
    return dialogView({ id, size: 'wide', title: event ? t('Edit callback') : t('New callback'), dirty: () => isDirty(entry),
      body: h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); save(); } },
        field(t('Name'), input(value.name, change(value, 'name'), { placeholder: t('e.g. Payment confirmed') }), { error: errors.name, id: 'ev-name' }),
        !event && others.length > 0 && toggle(t('After every response of this route'), value.everywhere, () => edit(entry, () => { value.everywhere = !value.everywhere; }), { hint: t('Off: only after “{name}”.', { name: scenario.name }) }),
        h('div', { class: 'row top wrap' }, h('div', { style: 'width:120px' }, field(t('Method'), select(request.method, METHODS, change(request, 'method')), { id: 'ev-method' })), h('div', { style: 'flex:1 1 260px' }, field(t('Send to'), templateInput(request.url, change(request, 'url'), suggestions, { placeholder: 'http://localhost:3000/webhook' }), { error: errors['request.url'], id: 'ev-url', hint: h('span', {}, t('An address of your app, or of a webhook here to look at it.'), hooks.length > 0 && [' ', menu((props) => h('button', { type: 'button', class: 'link', ...props }, t('Choose a webhook')), hooks.map((item) => ({ label: item.name, icon: 'webhook', run: () => edit(entry, () => { request.url = item.urls.local; request.method = 'POST'; }) })))]) })), h('div', { style: 'width:130px' }, count(t('Delay (ms)'), 'delayMs'))),
        hook && (asks.sign || asks.login) && note('warning', h('div', { class: 'row wrap' }, h('span', { class: 'grow' }, asks.sign ? t('{name} checks signatures and refuses what is not signed.', { name: hook.name }) : t('{name} asks for credentials.', { name: hook.name })), known && button(asks.sign ? t('Sign it as it expects') : t('Send what it expects'), comply, { small: true }))),
        h('div', { class: 'field' }, h('span', { class: 'label' }, t('Body')), codeEditor(request.payload, change(request, 'payload'), { language: languageOf(request.contentType), rows: 7, label: t('Body'), suggestions })),
        h('details', {}, h('summary', {}, t('Preview')), h('div', { style: 'margin-top:8px' }, code(`${request.method} ${sampleOf(request.url)}\n${sampleOf(request.headersText)}\n\n${sampleOf(request.payload)}`, { language: 'http', id: 'event-preview' }))),
        h('details', { open: more || undefined }, h('summary', {}, t('Signature, credentials, repeats and headers')), h('div', { class: 'stack loose', style: 'margin-top:12px' },
          h('div', { class: 'stack' }, toggle(t('Sign the body'), request.hmac.enabled, () => edit(entry, () => { request.hmac.enabled = !request.hmac.enabled; }), { hint: t('As the real provider would.') }),
            request.hmac.enabled && h('div', { class: 'grid2' }, field(t('Provider'), select(request.hmac.provider, PROVIDERS.filter(([name]) => EVENT_PROVIDERS[name]), (v) => edit(entry, () => { const [algo, header, encoding] = EVENT_PROVIDERS[v]; Object.assign(request.hmac, { provider: v, algo, header, encoding }); })), { id: 'ev-provider' }), field(t('Signing secret'), input(request.hmac.secret, change(request.hmac, 'secret'), { type: 'password', autocomplete: 'new-password' }), { error: errors['request.hmac.secret'], id: 'ev-secret' }), field(t('Signature header'), input(request.hmac.header, change(request.hmac, 'header'), { mono: true }), { id: 'ev-sigheader' }), field(t('Algorithm'), select(request.hmac.algo, ['sha256', 'sha1', 'sha384', 'sha512'], change(request.hmac, 'algo')), { id: 'ev-algo' }), field(t('Encoding'), select(request.hmac.encoding, ['hex', 'base64', 'base64url'], change(request.hmac, 'encoding')), { id: 'ev-encoding' }))),
          h('div', { class: 'stack' }, toggle(t('Send credentials'), request.auth.enabled, () => edit(entry, () => { request.auth.enabled = !request.auth.enabled; if (request.auth.method === 'none') request.auth.method = 'bearer'; })), request.auth.enabled && credentials(request.auth, (name) => change(request.auth, name), errors, 'request.auth.')),
          h('div', { class: 'grid3' }, count(t('How many times'), 'repeatCount'), count(t('Between repeats (ms)'), 'repeatIntervalMs'), count(t('Retries after a failure'), 'retryCount'), count(t('First retry after (ms)'), 'retryBaseDelayMs')),
          h('div', { class: 'grid2' }, field(t('Content type'), suggest(request.contentType, change(request, 'contentType'), CONTENT_TYPES, { mono: true }), { error: errors['request.contentType'], id: 'ev-type' }), field(t('Wait at most (ms)'), input(request.timeoutMs, change(request, 'timeoutMs', numeric), { type: 'number' }), { error: errors['request.timeoutMs'], id: 'ev-timeout' })),
          field(t('Headers'), textarea(request.headersText, change(request, 'headersText'), { mono: true, rows: 3, placeholder: 'X-Example: value' }), { error: errors['request.headers'], id: 'ev-headers', hint: t('One per line') }))),
        entry.failed && h('div', { class: 'error', role: 'alert' }, entry.failed, Object.keys(errors).length > 0 && `: ${Object.values(errors).map((text) => t(text)).join(', ')}`)),
      footer: (close) => [button(t('Cancel'), close), button(entry.saving ? t('Saving…') : event ? t('Save changes') : t('Add callback'), save, { kind: 'primary', disabled: entry.saving })] });
  } });
}
function testCallbacks(endpoint, scenario) {
  const key = 'callback-test';
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, { request: JSON.stringify({ method: 'POST', path: '/orders/ord_1', headers: { 'x-request-id': 'req_1' }, query: { ref: 'ref_1' }, body: { order: { id: 'ord_1' } } }, null, 2), response: JSON.stringify({ status: scenario.status, body: { id: 'res_1', state: 'accepted' } }, null, 2) });
    const run = async () => {
      let created;
      if (!await submit(entry, async (value) => {
        let parsed;
        try { parsed = { request: JSON.parse(value.request), response: JSON.parse(value.response) }; } catch (error) { throw Object.assign(new Error(`${t('Invalid JSON')}: ${error.message}`), { fields: {} }); }
        created = await api.post(`/scenarios/${scenario.id}/event-runs/test`, parsed);
      })) return;
      state.dialogs = state.dialogs.filter((item) => item.id !== id);
      go('endpoint', { id: endpoint.id, tab: 'deliveries' });
      // Short runs are over before this answer arrives: read the result again.
      await Promise.all([loadRuns(endpoint.id), openRun(created.id)]);
    };
    return dialogView({ id, title: t('Run the callbacks now'), body: [note('warning', t('This sends real requests to the addresses you configured.')),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('Pretend this was received')), codeEditor(entry.value.request, (v) => edit(entry, (f) => { f.request = v; }), { rows: 9, label: t('Pretend this was received') })),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('And this was answered')), codeEditor(entry.value.response, (v) => edit(entry, (f) => { f.response = v; }), { rows: 6, label: t('And this was answered') })),
      entry.failed && h('div', { class: 'error', role: 'alert' }, entry.failed)],
    footer: (close) => [button(t('Cancel'), close), button(entry.saving ? t('Sending…') : t('Send'), run, { kind: 'primary', icon: 'play', disabled: entry.saving })] });
  } });
}

