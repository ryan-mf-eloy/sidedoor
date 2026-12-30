// Tests as the editor keeps them: headers as lines, values as pairs, JSON as text.
import { DraftError, headersFromText, headersToText } from './drafts.js';
import { plural, t } from './i18n.js';

export const newId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value));
// "201" becomes a number again when nothing is lost by it; long numbers stay text.
export function valueOf(text) {
  if (typeof text !== 'string') return text;
  if (/^(true|false|null)$/.test(text)) return JSON.parse(text);
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) && String(Number(text)) === text) return Number(text);
  if (/^\s*(\[|\{(?!\{))/.test(text)) { try { return JSON.parse(text); } catch { return text; } }
  return text;
}
const pairs = (object) => Object.entries(object || {}).map(([name, value]) => ({ name, value: textOf(value) }));
// A row that was never filled in is not a variable.
function fromPairs(list, field) {
  const out = {};
  for (const [i, { name, value }] of (list || []).entries()) {
    if (!name.trim() && !String(value).trim()) continue;
    if (!name.trim()) throw new DraftError(`${field}.${i}`, t('Give this value a name'));
    if (Object.hasOwn(out, name.trim())) throw new DraftError(`${field}.${name.trim()}`, t('This name is used twice'));
    out[name.trim()] = valueOf(value);
  }
  return out;
}
export const NO_VALUE = /^(not_)?(exists|empty)$/;
const checkDraft = (check) => ({ on: check.on, path: check.path || '', op: check.op, value: textOf(check.value) });
const checkForApi = ({ on, path, op, value }) => ({ on, ...(path ? { path } : {}), op, ...(NO_VALUE.test(op) ? {} : { value: ['regex', 'not_regex', 'type'].includes(op) ? value : valueOf(value) }) });

// ---------------- steps ----------------
const ANSWER = ['status', 'body', 'header', 'time', 'text', 'size'];
export const STEP_TYPES = {
  request: { label: 'Request', hint: 'Call an API and check the answer', icon: 'send', sources: [...ANSWER, 'result', 'variable'], fresh: { method: 'GET', url: '{{baseUrl}}/', checks: [{ on: 'status', op: 'equals', value: 200 }] } },
  event: { label: 'Event', hint: 'A signed webhook, as Stripe or GitHub would', icon: 'webhook', sources: ['status', 'body', 'header', 'time', 'text', 'result', 'variable'], fresh: { provider: 'stripe', event: 'payment_intent.succeeded', to: '' } },
  expect: { label: 'Expect a call', hint: 'Wait until a mock or webhook was called', icon: 'inbox', sources: ['body', 'header', 'query', 'method', 'path', 'text', 'status', 'count', 'variable'], fresh: { endpoint: '', withinMs: 5000 } },
  mock: { label: 'Change a mock', hint: 'Choose its answer, make it fail, start over', icon: 'mock', sources: [], fresh: { endpoint: '', action: 'respond', response: '' } },
  wait: { label: 'Wait', hint: 'A fixed time', icon: 'clock', sources: [], fresh: { ms: 1000 } },
  set: { label: 'Set values', hint: 'Values for the steps that follow', icon: 'tag', sources: ['variable'], fresh: { values: {} } },
  check: { label: 'Check values', hint: 'Compare what was saved before', icon: 'check', sources: ['variable'], fresh: { checks: [{ on: 'variable', path: '', op: 'equals', value: '' }] } },
  websocket: { label: 'WebSocket', hint: 'Send messages and expect others', icon: 'chat', sources: ['body', 'text', 'count', 'result', 'variable'], fresh: { url: '', messages: [{ send: '', expect: '', withinMs: 5000 }] } },
  test: { label: 'Another test', hint: 'For what several tests share, such as signing in', icon: 'flask', sources: ['variable'], fresh: { test: '', values: {} } },
  group: { label: 'Loop', hint: 'Steps that repeat, or that belong together', icon: 'loop', sources: ['time', 'result', 'variable'], fresh: { steps: [], times: 2 } },
};
// What can be added: a step of each kind, or two that run at the same time.
export const ADDABLE = { ...STEP_TYPES, together: { label: 'At the same time', hint: 'Two or more steps side by side', icon: 'together' } };
export const freshStep = (type) => (type === 'together' ? stepDraft({ type: 'group', parallel: true, steps: [STEP_TYPES.request.fresh, STEP_TYPES.request.fresh].map((fresh) => ({ type: 'request', ...fresh })) }) : stepDraft({ id: newId(), type, ...STEP_TYPES[type].fresh }));

const COUNTS = ({ exactly, atLeast, atMost }) => (exactly === 0 ? ['none', 0] : exactly != null ? ['exactly', exactly] : atLeast != null && atMost != null ? ['between', atLeast] : atMost != null ? ['atMost', atMost] : ['atLeast', atLeast ?? 1]);
export function stepDraft(step) {
  const { headers, query, values, checks, save, when, retry, steps, messages, auth, where, body, ...rest } = step;
  const out = {
    ...rest, id: step.id || newId(), name: step.name || '', enabled: step.enabled !== false, delayMs: step.delayMs || 0, continueOnFailure: !!step.continueOnFailure, when: when ? checkDraft(when) : null, retry: retry ? { withinMs: retry.withinMs, everyMs: retry.everyMs || 500 } : null,
    checks: (checks || []).map(checkDraft), save: (save || []).map((item) => ({ name: item.name, on: item.on, path: item.path || '', match: item.match || '' })),
  };
  const { type } = step;
  if (['request', 'event', 'websocket'].includes(type)) out.headersText = headersToText(headers);
  if (['set', 'test', 'mock'].includes(type)) out.values = pairs(values);
  if (type === 'request') Object.assign(out, { method: step.method || 'GET', url: step.url || '', queryText: headersToText(query), bodyType: step.bodyType || (body ? 'text' : 'none'), body: body || '', variables: step.variables || '', timeoutMs: step.timeoutMs || 30_000, times: step.times || 1, concurrency: step.concurrency || 1, followRedirects: step.followRedirects !== false, cookies: step.cookies !== false, auth: { type: 'none', token: '', user: '', pass: '', name: 'X-Api-Key', in: 'header', ...auth } });
  if (type === 'event') Object.assign(out, { provider: step.provider || '', event: step.event || '', to: step.to || '', path: step.path || '', ownBody: !!body, body: body || '', secret: step.secret || '', sign: step.sign !== false, signedAgoMs: step.signedAgoMs || 0, copies: step.copies || 1, duplicates: step.duplicates || 0, shuffle: !!step.shuffle, concurrency: step.concurrency || 1, retries: step.retries || 0, badSignatures: step.badSignatures || 0 });
  if (type === 'expect') { const [count, number] = COUNTS(step); Object.assign(out, { endpoint: step.endpoint || '', method: step.method || '', path: step.path || '', signature: step.signature || '', where: (where || []).map((rule) => ({ field: rule.field, key: rule.key || '', op: rule.op || 'equals', value: textOf(rule.value) })), count, number, most: step.atMost ?? '', withinMs: step.withinMs ?? 5000, watchMs: step.watchMs ?? 1000, onlyNew: !!step.onlyNew }); for (const key of ['exactly', 'atLeast', 'atMost']) delete out[key]; }
  if (type === 'mock') Object.assign(out, { endpoint: step.endpoint || '', action: step.action || 'respond', route: step.route || '', response: step.response || '', times: step.times || 1, status: step.status || 500 });
  if (type === 'websocket') Object.assign(out, { url: step.url || '', messages: (messages || []).map((m) => ({ send: m.send || '', expect: m.expect || '', withinMs: m.withinMs ?? 5000 })) });
  if (type === 'test') out.test = step.test || '';
  if (type === 'group') Object.assign(out, { steps: (steps || []).map(stepDraft), times: step.times || 1, each: step.each || '', as: step.as || '', parallel: !!step.parallel, passes: step.passes ?? 'all', until: step.until || 'all', concurrency: step.concurrency || '', staggerMs: step.staggerMs || 0, repeat: step.each ? 'each' : step.times > 1 ? 'times' : 'once' });
  return out;
}

const given = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== '' && value !== null && value !== undefined));
export function stepForApi(draft, at = 'step') {
  const { id, type, name, enabled, delayMs, continueOnFailure, when, retry, checks, save } = draft;
  const out = {
    id, type, ...(name.trim() ? { name: name.trim() } : {}), enabled, ...(delayMs ? { delayMs } : {}), ...(continueOnFailure ? { continueOnFailure } : {}), ...(when ? { when: checkForApi(when) } : {}), ...(retry ? { retry } : {}),
    ...(checks.length && STEP_TYPES[type].sources.length ? { checks: checks.map(checkForApi) } : {}), ...(save.length && STEP_TYPES[type].sources.length ? { save: save.map(given) } : {}),
  };
  const headers = draft.headersText && draft.headersText.trim() ? { headers: headersFromText(draft.headersText, `${at}.headers`) } : {};
  if (type === 'request') {
    const { auth } = draft;
    const query = draft.queryText.trim() ? { query: headersFromText(draft.queryText, `${at}.query`) } : {};
    return { ...out, method: draft.method, url: draft.url, ...headers, ...query, bodyType: draft.bodyType, ...(draft.bodyType !== 'none' ? { body: draft.body } : {}), ...(draft.bodyType === 'graphql' && draft.variables.trim() ? { variables: draft.variables } : {}),
      ...(auth.type === 'bearer' ? { auth: { type: 'bearer', token: auth.token } } : auth.type === 'basic' ? { auth: { type: 'basic', user: auth.user, pass: auth.pass } } : auth.type === 'apikey' ? { auth: { type: 'apikey', name: auth.name, in: auth.in, token: auth.token } } : {}),
      ...(draft.timeoutMs !== 30_000 ? { timeoutMs: draft.timeoutMs } : {}), ...(draft.followRedirects ? {} : { followRedirects: false }), ...(draft.cookies ? {} : { cookies: false }), ...(draft.times > 1 ? { times: draft.times, concurrency: draft.concurrency } : {}) };
  }
  if (type === 'event') return { ...out, ...headers, provider: draft.provider, ...(draft.provider ? { event: draft.event } : {}), to: draft.to, ...given({ path: draft.path, secret: draft.secret }), ...(draft.ownBody || !draft.provider ? { body: draft.body } : {}), ...(draft.sign ? {} : { sign: false }), ...(draft.signedAgoMs ? { signedAgoMs: draft.signedAgoMs } : {}), ...Object.fromEntries([['copies', 1], ['duplicates', 0], ['concurrency', 1], ['retries', 0], ['badSignatures', 0]].filter(([key, base]) => draft[key] !== base).map(([key]) => [key, draft[key]])), ...(draft.shuffle ? { shuffle: true } : {}) };
  if (type === 'expect') return { ...out, endpoint: draft.endpoint, ...given({ method: draft.method, path: draft.path, signature: draft.signature }), ...(draft.where.length ? { where: draft.where.map(({ field, key, op, value }) => ({ field, key, op, ...(/exists$/.test(op) ? {} : { value }) })) } : {}), ...{ none: { exactly: 0 }, exactly: { exactly: draft.number }, atLeast: draft.number === 1 ? {} : { atLeast: draft.number }, atMost: { atMost: draft.number }, between: { atLeast: draft.number, atMost: draft.most } }[draft.count], withinMs: draft.withinMs, ...(draft.count === 'exactly' && draft.watchMs !== 1000 ? { watchMs: draft.watchMs } : {}), ...(draft.onlyNew ? { onlyNew: true } : {}) };
  if (type === 'mock') return { ...out, endpoint: draft.endpoint, action: draft.action, ...{ respond: given({ route: draft.route, response: draft.response }), fail: { times: draft.times, ...(draft.status !== 500 ? { status: draft.status } : {}) }, remember: { values: fromPairs(draft.values, `${at}.values`) }, reset: {} }[draft.action] };
  if (type === 'wait') return { ...out, ms: draft.ms };
  if (type === 'set') return { ...out, values: fromPairs(draft.values, `${at}.values`) };
  if (type === 'websocket') return { ...out, ...headers, url: draft.url, messages: draft.messages.filter((m) => m.send || m.expect).map((m) => ({ ...given({ send: m.send, expect: m.expect }), ...(m.expect ? { withinMs: m.withinMs } : {}) })) };
  if (type === 'test') return { ...out, test: draft.test, values: fromPairs(draft.values, `${at}.values`) };
  if (type === 'group' && draft.repeat === 'times' && !(draft.times > 1)) throw new DraftError(`${at}.times`, t('At least 2. To run once, choose “In order”.'));
  if (type === 'group' && draft.repeat === 'each' && !String(draft.each).trim()) throw new DraftError(`${at}.each`, t('What should it go through?'));
  if (type === 'group') return { ...out, steps: draft.steps.map((step, i) => stepForApi(step, `${at}.steps.${i}`)), ...(draft.parallel ? { parallel: true, ...(draft.passes !== 'all' ? { passes: draft.passes } : {}), ...(draft.until !== 'all' ? { until: draft.until } : {}), ...(draft.concurrency ? { concurrency: draft.concurrency } : {}), ...(draft.staggerMs ? { staggerMs: draft.staggerMs } : {}) } : {}), ...(draft.repeat === 'times' ? { times: draft.times } : draft.repeat === 'each' ? { each: draft.each, ...given({ as: draft.as.trim() }) } : {}) };
  return out;
}

// ---------------- tests ----------------
export const testDraft = (test) => ({
  name: test.name, suite: test.suite || '', description: test.description || '', tagsText: (test.tags || []).join(', '), enabled: test.enabled !== false, timeoutMs: test.timeoutMs || 60_000, retries: test.retries || 0, everyMinutes: test.everyMinutes || 0,
  variables: pairs(test.variables), dataText: test.data && test.data.length ? JSON.stringify(test.data, null, 2) : '', steps: (test.steps || []).map(stepDraft), cleanup: (test.cleanup || []).map(stepDraft),
});
export function testForApi({ tagsText, dataText, variables, steps, cleanup, everyMinutes, ...rest }) {
  let data = null;
  if (dataText.trim()) {
    try { data = JSON.parse(dataText); } catch (error) { throw new DraftError('data', `${t('Invalid JSON')}: ${error.message}`); }
    if (!Array.isArray(data) || !data.every(isObject)) throw new DraftError('data', t('Must be a list of objects, one for each row'));
  }
  return { ...rest, tags: tagsText.split(',').map((tag) => tag.trim()).filter(Boolean), everyMinutes: everyMinutes || null, data, variables: fromPairs(variables, 'variables'), steps: steps.map((step, i) => stepForApi(step, `steps.${i}`)), cleanup: cleanup.map((step, i) => stepForApi(step, `cleanup.${i}`)) };
}

// A table copied from a spreadsheet, or a CSV file, as rows with typed values.
export function rowsFromCsv(text) {
  const separator = text.split('\n')[0].includes('\t') ? '\t' : text.split('\n')[0].includes(';') && !text.split('\n')[0].includes(',') ? ';' : ',';
  const table = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === separator || c === '\n') { table.at(-1).push(cell.replace(/\r$/, '')); cell = ''; if (c === '\n') table.push([]); }
    else cell += c;
  }
  table.at(-1).push(cell.replace(/\r$/, ''));
  const [head, ...rows] = table.filter((line) => line.some((value) => value.trim()));
  if (!head || !rows.length) return null;
  const names = head.map((name, i) => name.trim().replace(/[^\w-]+/g, '_').replace(/^(?=[^A-Za-z_])/, '_') || `column${i + 1}`);
  return rows.map((line) => Object.fromEntries(names.map((name, i) => [name, valueOf((line[i] ?? '').trim())])));
}

// ---------------- finding things in a draft ----------------
export function* walkSteps(draft) {
  function* inside(steps, at, depth) { for (const [i, step] of steps.entries()) { const path = `${at}.${i}`; yield { step, path, depth, index: i, total: steps.length, list: at }; if (step.type === 'group') yield* inside(step.steps, `${path}.steps`, depth + 1); } }
  yield* inside(draft.steps, 'steps', 0);
  yield* inside(draft.cleanup, 'cleanup', 0);
}
export const at = (draft, path) => path.split('.').reduce((value, key) => (value == null ? value : value[key]), draft);
export const findStep = (draft, id) => { for (const item of walkSteps(draft)) if (item.step.id === id) return item; return null; };
// The test as far as this step, for trying it out.
export function upTo(draft, id) {
  const { path } = findStep(draft, id);
  const [list, index] = path.split('.');
  return list === 'steps' ? { ...draft, steps: draft.steps.slice(0, Number(index) + 1) } : draft;
}
// A copy with ids of its own, inner steps included.
export function copyOf(step) { const copy = JSON.parse(JSON.stringify(step)); const renew = (item) => { item.id = newId(); for (const child of item.steps || []) renew(child); }; renew(copy); return copy; }

export function stepTitle(step) {
  if (step.name && step.name.trim()) return step.name;
  const last = (url) => url.replace(/^(\{\{[^}]*\}\}|https?:\/\/[^/]+)(?=\/)/, '') || url;
  return {
    request: () => `${step.method} ${last(step.url) || '…'}`, event: () => t('Send {event}', { event: [step.provider, step.event].filter(Boolean).join(' ') || t('an event') }),
    expect: () => (step.count === 'none' ? t('{name} receives nothing', { name: step.endpoint || '…' }) : t('{name} is called', { name: step.endpoint || '…' })),
    mock: () => `${step.endpoint || '…'}: ${{ respond: t('answer “{name}”', { name: step.response || '…' }), fail: t('fail {n}×', { n: step.times }), remember: t('remember values'), reset: t('start over') }[step.action]}`,
    wait: () => t('Wait {n} s', { n: step.ms / 1000 }), set: () => t('Set {names}', { names: step.values.map((item) => item.name).filter(Boolean).join(', ') || t('variables') }), check: () => t('Check values'),
    websocket: () => `WebSocket ${last(step.url) || '…'}`, test: () => t('Run “{name}”', { name: step.test || '…' }), group: () => (step.repeat === 'each' ? t('For each of {list}', { list: step.each || '…' }) : step.repeat === 'times' ? t('Repeat {n}×', { n: step.times }) : step.parallel ? t('At the same time') : t('In order')),
  }[step.type]();
}

// What a step does besides its name, for the list.
export function stepSays(step) {
  const names = step.save.map((item) => item.name.trim()).filter(Boolean);
  const often = { exactly: step.number === 1 ? t('once') : t('exactly {n} times', { n: step.number }), atMost: t('at most {n} times', { n: step.number }), atLeast: step.number > 1 ? t('at least {n} times', { n: step.number }) : null, between: t('{n} to {most} times', { n: step.number, most: step.most }) }[step.count];
  return [
    step.type === 'expect' && often, step.type === 'event' && step.to && !(step.name || '').trim() && t('to {address}', { address: step.to.replace(/^(\{\{[^}]*\}\}|https?:\/\/[^/]+)(?=\/)/, '') }),
    step.type === 'request' && step.times > 1 && t('{n} times', { n: step.times }), step.delayMs > 0 && t('after {n} s', { n: step.delayMs / 1000 }), step.when && t('under a condition'),
    step.checks.length > 0 && plural(step.checks.length, '{n} check', '{n} checks'), names.length > 0 && t('saves {names}', { names: names.join(', ') }),
  ].filter(Boolean).join(' · ');
}

// Names that can be used in a step: everything known before it.
export function variablesBefore(draft, id, environment = [], givenBy = () => []) {
  const names = new Map([['sidegate', t('Address of the mocks and webhooks')]]);
  for (const item of draft.variables) if (item.name.trim()) names.set(item.name.trim(), item.value === '' ? t('Variable of this test') : t('Variable of this test: {value}', { value: String(item.value).slice(0, 80) }));
  for (const item of environment) if (item.value !== '' || !names.has(item.name)) names.set(item.name, item.secret ? t('Secret of the environment') : t('From the environment: {value}', { value: typeof item.value === 'object' ? JSON.stringify(item.value).slice(0, 80) : String(item.value).slice(0, 80) }));
  try { for (const row of JSON.parse(draft.dataText || '[]')) for (const name of Object.keys(row)) names.set(name, t('From the data')); } catch { /* being typed */ }
  let inside = [];
  for (const { step, path } of walkSteps(draft)) {
    inside = inside.filter((group) => path.startsWith(`${group.path}.`));
    if (step.id === id) { for (const { step: group } of inside) if (group.repeat !== 'once') { names.set('index', t('Position in the loop, from 0')); if (group.repeat === 'each') names.set(group.as.trim() || 'item', t('Current item of the loop')); } break; }
    if (step.type === 'group') inside.push({ step, path });
    for (const item of step.save) if (item.name.trim()) names.set(item.name.trim(), t('Saved by “{step}”', { step: stepTitle(step) }));
    if (step.type === 'test') for (const name of givenBy(step.test)) names.set(name, t('Saved by “{step}”', { step: step.test }));
    if (step.type === 'set') for (const item of step.values) if (item.name.trim()) names.set(item.name.trim(), t('Set by “{step}”', { step: stepTitle(step) }));
  }
  return [...names].map(([name, description]) => ({ name, description }));
}

// ---------------- results ----------------
// What happened to each step, by its id. A repeated step counts as failed when any
// of its rounds failed, and that round is the one to look at.
export function resultsById(result) {
  const found = new Map();
  const visit = (steps) => {
    for (const step of steps || []) {
      if (step.id) { const old = found.get(step.id); if (!old || old.status !== 'failed') found.set(step.id, step); }
      visit(step.children);
    }
  };
  if (result) { visit(result.steps); visit(result.cleanup); }
  return found;
}
// Paths of a JSON answer, for the field that names one.
export function pathsOf(text, limit = 200) {
  let value;
  try { value = JSON.parse(text); } catch { return []; }
  const out = [];
  const visit = (item, path, depth) => {
    if (out.length >= limit || depth > 6) return;
    if (path) out.push(path);
    if (Array.isArray(item)) { if (item.length) visit(item[0], `${path}[0]`, depth + 1); } else if (isObject(item)) for (const [key, child] of Object.entries(item)) visit(child, /^[A-Za-z_$][\w$-]*$/.test(key) ? (path ? `${path}.${key}` : key) : `${path}["${key}"]`, depth + 1);
  };
  visit(value, '', 0);
  return out;
}

// Rows of data as a table, when they are simple enough for one.
export function tableOf(text) {
  let rows;
  try { rows = JSON.parse(text || '[]'); } catch { return null; }
  if (!Array.isArray(rows) || rows.length > 100 || !rows.every((row) => isObject(row) && Object.values(row).every((value) => value === null || typeof value !== 'object'))) return null;
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return columns.length <= 12 ? { columns, rows: rows.map((row) => columns.map((name) => textOf(row[name]))) } : null;
}
export const textFromTable = ({ columns, rows }) => JSON.stringify(rows.map((row) => Object.fromEntries(columns.map((name, i) => [name, valueOf(row[i] ?? '')]))), null, 2);
