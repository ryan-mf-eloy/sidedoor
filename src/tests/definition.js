// What a test is. People write it by hand in sidegate.yaml, the screen edits it as
// plain objects, and importers build it; all of them end up in the one form that
// `normalize` returns and the runner understands.
//
//   - request: POST {{shop}}/checkout        →  { type: 'request', method: 'POST', url: '{{shop}}/checkout', … }
//     body: { amount: 4990 }
//     checks: [{ status: 201 }, { body.id: { exists: true } }]
//     save: { order: body.id }
import { newId } from '../lib/ids.js';
import { RULE_FIELDS, RULE_OPS } from '../lib/match.js';
import { bool, headerMap, int, list, nullable, obj, oneOf, str, text, validate } from '../lib/schema.js';
import { OPS, SOURCES, checkProblem } from './checks.js';

export const STEP_TYPES = ['request', 'event', 'expect', 'mock', 'wait', 'set', 'check', 'websocket', 'test', 'group'];
export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'QUERY'];
const BODY_TYPES = ['none', 'json', 'text', 'form', 'multipart', 'graphql'];
export const LIMITS = { steps: 200, times: 1000, concurrency: 50, waitMs: 600_000, testMs: 3_600_000, rows: 1000 };
const DEFAULT_TIMEOUT_MS = 60_000;

const anyValue = {};
const checkSchema = obj({ on: oneOf(Object.keys(SOURCES)), path: str({ maxLength: 500 }), op: oneOf(OPS), value: anyValue }, ['on', 'op']);
const saveSchema = obj({ name: str({ minLength: 1, maxLength: 100, pattern: '^[A-Za-z_][\\w-]*$', message: 'Use letters, numbers, _ and -, starting with a letter' }), on: oneOf(Object.keys(SOURCES)), path: str({ maxLength: 500 }), match: str({ maxLength: 500 }) }, ['name', 'on']);
const common = {
  id: str({ maxLength: 40 }), type: oneOf(STEP_TYPES), name: str({ maxLength: 200 }), enabled: bool(), delayMs: int(0, LIMITS.waitMs), when: nullable(checkSchema),
  retry: nullable(obj({ withinMs: int(100, LIMITS.waitMs), everyMs: int(50, 60_000) }, ['withinMs'])), continueOnFailure: bool(),
  checks: list(checkSchema, { maxItems: 100 }), save: list(saveSchema, { maxItems: 100 }),
};
const auth = nullable(obj({ type: oneOf(['bearer', 'basic', 'apikey']), token: text({ maxLength: 16_384 }), user: str({ maxLength: 500 }), pass: text({ maxLength: 16_384 }), name: str(), in: oneOf(['header', 'query']) }, ['type']));
const values = { type: 'object' };
const TYPES = {
  request: [{ method: oneOf(METHODS), url: str({ minLength: 1, maxLength: 8192 }), headers: headerMap(), query: headerMap(), bodyType: oneOf(BODY_TYPES), body: text(), variables: text(), auth, timeoutMs: int(50, LIMITS.waitMs), followRedirects: bool(), cookies: bool(), times: int(1, LIMITS.times), concurrency: int(1, LIMITS.concurrency) }, ['method', 'url'], ['status', 'body', 'header', 'text', 'time', 'size', 'result', 'variable']],
  event: [{ provider: str({ maxLength: 60 }), event: str({ maxLength: 120 }), to: str({ minLength: 1, maxLength: 8192 }), path: str({ maxLength: 2000 }), headers: headerMap(), body: nullable(text()), secret: text({ maxLength: 16_384 }), sign: bool(), signedAgoMs: int(0, 366 * 86_400_000), copies: int(1, 200), duplicates: int(0, 10), shuffle: bool(), concurrency: int(1, 20), retries: int(0, 10), badSignatures: int(0, 20) }, ['to'], ['status', 'body', 'header', 'text', 'time', 'result', 'variable']],
  expect: [{ endpoint: str({ minLength: 1, maxLength: 200 }), method: oneOf(['', ...METHODS]), path: str({ maxLength: 2000 }), status: nullable(int(0, 599)), signature: oneOf(['', 'valid', 'invalid', 'skipped']), where: list(obj({ field: oneOf(RULE_FIELDS), key: str(), op: oneOf(RULE_OPS), value: text({ maxLength: 10_000 }) }, ['field']), { maxItems: 20 }), exactly: nullable(int(0, 10_000)), atLeast: nullable(int(0, 10_000)), atMost: nullable(int(0, 10_000)), withinMs: int(0, LIMITS.waitMs), watchMs: int(0, LIMITS.waitMs), onlyNew: bool() }, ['endpoint'], ['count', 'body', 'header', 'text', 'method', 'path', 'query', 'status', 'variable']],
  mock: [{ endpoint: str({ minLength: 1, maxLength: 200 }), action: oneOf(['respond', 'fail', 'remember', 'reset']), route: str({ maxLength: 2000 }), response: str({ maxLength: 200 }), times: int(1, 1000), status: int(200, 599), values }, ['endpoint', 'action'], []],
  wait: [{ ms: int(0, LIMITS.waitMs) }, ['ms'], []],
  set: [{ values }, ['values'], ['variable']],
  check: [{}, [], ['variable']],
  websocket: [{ url: str({ minLength: 1, maxLength: 8192 }), headers: headerMap(), messages: list(obj({ send: text(), expect: text(), withinMs: int(0, LIMITS.waitMs) }), { maxItems: 200 }) }, ['url'], ['body', 'text', 'count', 'result', 'variable']],
  test: [{ test: str({ minLength: 1, maxLength: 200 }), values }, ['test'], ['variable']],
  // parallel: its steps, or its rounds when it repeats, run at the same time. The four
  // fields after it are about that: how many have to pass, what ends it, how many at
  // once, and how far apart they start.
  group: [{ steps: { type: 'array', maxItems: LIMITS.steps }, parallel: bool(), passes: { anyOf: [int(0, LIMITS.times), oneOf(['all', 'any'])], message: 'Use all, any or a number' }, until: oneOf(['all', 'first', 'failure']), concurrency: int(1, LIMITS.concurrency), staggerMs: int(0, LIMITS.waitMs), times: int(1, LIMITS.times), each: str({ maxLength: 100_000 }), as: str({ maxLength: 100, pattern: '^[A-Za-z_][\\w-]*$', message: 'Use letters, numbers, _ and -, starting with a letter' }) }, ['steps'], ['time', 'result', 'variable']],
};
const testSchema = obj({
  name: str({ minLength: 1, maxLength: 200 }), suite: str({ maxLength: 120 }), description: text({ maxLength: 5000 }), tags: list(str({ minLength: 1, maxLength: 60 }), { maxItems: 30 }), enabled: bool(),
  variables: values, data: nullable(list(values, { maxItems: LIMITS.rows })), timeoutMs: int(100, LIMITS.testMs), retries: int(0, 10), everyMinutes: nullable(int(1, 43_200)),
  steps: { type: 'array', maxItems: LIMITS.steps }, cleanup: { type: 'array', maxItems: LIMITS.steps },
}, ['name']);

// ---- the short way of writing ----
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
export function duration(value) {
  const found = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h)?\s*$/.exec(String(value));
  return found ? Math.round(Number(found[1]) * UNITS[found[2] || 'ms']) : value;
}
const spelled = (ms) => (ms % 3_600_000 === 0 && ms ? `${ms / 3_600_000}h` : ms % 60_000 === 0 && ms ? `${ms / 60_000}m` : ms % 1000 === 0 && ms ? `${ms / 1000}s` : `${ms}ms`);
const asText = (value) => (value === undefined || value === null || typeof value === 'string' ? value : JSON.stringify(value, null, 2));
const strings = (value) => (isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, isObject(item) || Array.isArray(item) ? JSON.stringify(item) : String(item ?? '')])) : value);
const ALIASES = { is: 'equals', not: 'not_equal', '==': 'equals', '=': 'equals', '!=': 'not_equal', '≠': 'not_equal', length_is: 'length' };
const place = (text) => { const at = String(text).search(/[.[]/); const on = at < 0 ? String(text) : text.slice(0, at); return { on, path: at < 0 ? '' : text.slice(text[at] === '.' ? at + 1 : at) }; };

// { "body.id": { exists: true } } → [{ on: 'body', path: 'id', op: 'exists' }]
function checks(list_) {
  if (isObject(list_)) list_ = Object.entries(list_).map(([key, value]) => ({ [key]: value }));
  if (!Array.isArray(list_)) return list_;
  return list_.flatMap((item) => {
    if (!isObject(item) || 'on' in item) return [item];
    return Object.entries(item).flatMap(([key, wanted]) => {
      const from = place(key);
      if (!isObject(wanted) || !Object.keys(wanted).length || !Object.keys(wanted).every((op) => OPS.includes(op) || Object.hasOwn(ALIASES, op))) return [{ ...from, op: 'equals', value: wanted }];
      return Object.entries(wanted).map(([name, value]) => {
        const op = ALIASES[name] || name;
        if (!/^(not_)?(exists|empty)$/.test(op)) return { ...from, op, value };
        const positive = value !== false;
        return { ...from, op: positive ? op : op.startsWith('not_') ? op.slice(4) : `not_${op}` };
      });
    });
  });
}
// { order: 'body.id' } → [{ name: 'order', on: 'body', path: 'id' }]
const asRule = ({ on, path, op, value }) => ({ field: on, key: path || '', op, ...(value === undefined ? {} : { value: asText(value) }) });
const saves = (value) => (isObject(value) ? Object.entries(value).map(([name, from]) => (isObject(from) ? { name, ...('on' in from ? {} : place(from.from || '')), ...Object.fromEntries(Object.entries(from).filter(([key]) => key !== 'from')) } : { name, ...place(from) })) : value);

const MAX_DEPTH = 5;
const kindOf = (body) => (typeof body !== 'string' || /^\s*[[{"]/.test(body) ? 'json' : body === '' ? 'none' : 'text');
function longStep(step, depth = 0) {
  // What is nested deeper is refused by checkStep, so there is no need to read it.
  if (!isObject(step) || depth > MAX_DEPTH + 1) return step;
  const out = { ...step };
  // together: [step, [step, step], …]. What is a list in it runs one after another.
  const beside = Array.isArray(out.together) ? 'together' : Array.isArray(out.parallel) ? 'parallel' : null;
  if (beside && !out.type && !('group' in out)) { const lanes = out[beside]; delete out[beside]; Object.assign(out, { type: 'group', parallel: true, steps: lanes }, 'times' in out || 'each' in out ? { together: true } : {}); }
  if (!out.type) {
    out.type = STEP_TYPES.find((type) => type in step && !(type === 'test' && 'request' in step));
    if (!out.type) return out;
    const head = step[out.type];
    delete out[out.type];
    if (out.type === 'request') {
      const found = typeof head === 'string' ? /^\s*(?:([A-Z]+)\s+)?(\S.*?)\s*$/.exec(head) : null;
      if (found) Object.assign(out, { method: found[1] || out.method || (out.body === undefined && out.form === undefined && out.graphql === undefined ? 'GET' : 'POST'), url: found[2] });
      else if (isObject(head)) Object.assign(out, head);
    } else if (out.type === 'event') {
      const [provider, event] = String(head ?? '').trim().split(/\s+/);
      if (isObject(head)) Object.assign(out, head); else Object.assign(out, { provider: provider === 'custom' ? '' : provider || '', ...(event ? { event } : {}) });
    } else if (out.type === 'expect' || out.type === 'mock') {
      if (isObject(head)) Object.assign(out, head); else out.endpoint = head;
      if (out.type === 'mock' && !out.action) {
        if ('respond' in out) { out.action = 'respond'; out.response = String(out.respond ?? ''); delete out.respond; }
        else if ('fail' in out) { out.action = 'fail'; out.times = out.fail === true ? 1 : out.fail; delete out.fail; }
        else if ('remember' in out) { out.action = 'remember'; out.values = out.remember; delete out.remember; }
        else if ('reset' in out) { out.action = 'reset'; delete out.reset; }
      }
    } else if (out.type === 'wait') out.ms = duration(head);
    else if (out.type === 'set') out.values = head;
    else if (out.type === 'check') out.checks = head;
    else if (out.type === 'websocket') out.url = head;
    else if (out.type === 'test') out.test = head;
    else if (out.type === 'group') out.steps = head;
  }
  for (const [short, long] of [['within', 'withinMs'], ['delay', 'delayMs'], ['timeout', 'timeoutMs'], ['watch', 'watchMs'], ['signedAgo', 'signedAgoMs'], ['stagger', 'staggerMs']]) if (short in out) { out[long] = duration(out[short]); delete out[short]; }
  if (typeof out.retry === 'string' || typeof out.retry === 'number') out.retry = { withinMs: duration(out.retry) };
  else if (isObject(out.retry)) out.retry = Object.fromEntries(Object.entries(out.retry).map(([key, value]) => [{ within: 'withinMs', every: 'everyMs' }[key] || key, duration(value)]));
  if (out.checks !== undefined) out.checks = checks(out.checks);
  if (out.save !== undefined) out.save = saves(out.save);
  if (isObject(out.when) && !('on' in out.when)) [out.when] = checks(out.when);
  if (out.headers) out.headers = strings(out.headers);
  if (out.query) out.query = strings(out.query);
  if (out.type === 'request') {
    for (const type of ['form', 'multipart', 'graphql']) if (type in out) {
      out.bodyType = type;
      if (type === 'graphql') { out.body = isObject(out.graphql) ? out.graphql.query : out.graphql; if (isObject(out.graphql) && out.graphql.variables !== undefined) out.variables = asText(out.graphql.variables); } else out.body = asText(out[type]);
      delete out[type];
    }
    if (out.body !== undefined && !out.bodyType) out.bodyType = kindOf(out.body);
    out.body = asText(out.body);
  } else if ('body' in out) out.body = asText(out.body);
  if (Array.isArray(out.messages)) out.messages = out.messages.map((message) => (isObject(message) ? Object.fromEntries(Object.entries(message).map(([key, value]) => (key === 'within' ? ['withinMs', duration(value)] : [key, key === 'withinMs' ? value : asText(value)]))) : message));
  if (Array.isArray(out.where)) out.where = out.where.map((rule) => (isObject(rule) && 'when' in rule ? { field: rule.when, ...Object.fromEntries(Object.entries(rule).filter(([key]) => key !== 'when')) } : rule)).map((rule) => (isObject(rule) && rule.value != null ? { ...rule, value: asText(rule.value) } : rule));
  else if (isObject(out.where)) out.where = checks(out.where).map(asRule);
  if (Array.isArray(out.where)) out.where = out.where.flatMap((rule) => (isObject(rule) && !('field' in rule) && Object.keys(rule).length === 1 ? checks([rule]).map(asRule) : [rule]));
  if (Array.isArray(out.steps)) out.steps = out.steps.map((child) => longStep(Array.isArray(child) && out.type === 'group' && out.parallel ? { type: 'group', steps: child } : child, depth + 1));
  if (Array.isArray(out.each)) out.each = JSON.stringify(out.each);
  return out;
}

// ---- checking ----
function checkStep(step, at, problems, depth) {
  const fail = (key, message) => { problems[key ? `${at}.${key}` : at] ||= message; };
  if (!isObject(step)) return fail('', 'Must be an object');
  if (!STEP_TYPES.includes(step.type)) return fail('type', `Say what the step does: ${STEP_TYPES.join(', ')}`);
  const [fields, required, sources] = TYPES[step.type];
  if (step.type === 'group' && step.together) return fail('times' in step ? 'times' : 'each', 'Steps that run together do not repeat by themselves. Put them into a group that does: group: [{ together: […] }]');
  const found = validate(obj({ ...common, ...fields }, required), step);
  for (const [key, message] of Object.entries(found.fields || {})) fail(key === 'body' && !('body' in fields) ? '' : key, message);
  if (found.fields) return;
  const value = { id: step.id || newId('st').slice(-8), enabled: true, ...found.value };
  for (const [i, check] of (value.checks || []).entries()) { const problem = checkProblem(check, sources); if (problem) fail(`checks.${i}.${problem[0]}`, problem[1]); }
  for (const [i, save] of (value.save || []).entries()) if (!sources.includes(save.on)) fail(`save.${i}.on`, `Use one of: ${sources.join(', ')}`);
  if (value.when) { const problem = checkProblem(value.when, ['variable']); if (problem) fail(`when.${problem[0]}`, problem[1]); }
  if (value.type === 'event' && value.provider && !['', 'custom'].includes(value.provider) && value.secret === undefined) value.secret = '';
  if (value.type === 'mock' && value.action === 'respond' && !value.response) fail('response', 'Required');
  if (value.type === 'request' && ['form', 'multipart'].includes(value.bodyType) && value.body) { try { JSON.parse(value.body.replace(/\{\{[^{}]*\}\}/g, '0')); } catch { fail('body', 'Must be JSON'); } }
  if (value.type === 'group') {
    if (depth >= MAX_DEPTH) return fail('steps', 'Groups are nested too deeply');
    const own = ['passes', 'until', 'concurrency', 'staggerMs'].filter((key) => value[key] !== undefined && value[key] !== 'all');
    if (value.each !== undefined && !String(value.each).trim()) fail('each', 'Give a list, or a variable that has one');
    if (!value.parallel) for (const key of own) fail(key, 'Only for what runs at the same time');
    else if (value.passes !== undefined && value.passes !== 'all' && (value.until === 'failure' || (value.until === 'first' && value.passes !== 'any'))) fail('until', value.until === 'failure' ? 'Only when all of them have to pass' : 'To know how many pass, all of them have to end');
    const most = value.each ? Infinity : value.times > 1 ? value.times : value.steps.length;
    if (value.parallel && value.passes > most) fail('passes', `Only ${most} run here`);
    value.steps = value.steps.map((child, i) => checkStep(child, `${at}.steps.${i}`, problems, depth + 1));
  }
  return value;
}

// Looked at level by level, because what is too deep cannot be walked through.
function tooDeep(input) {
  let level = [input];
  for (let depth = 0; level.length; depth++) { if (depth > 200) return true; const next = []; for (const item of level) for (const value of Object.values(item)) if (value && typeof value === 'object') next.push(value); level = next; }
  return false;
}

// → { value, problems } where problems is null, or { 'steps.0.url': 'Required' }
export function normalize(input) {
  if (!isObject(input)) return { value: null, problems: { test: 'Must be an object' } };
  if (tooDeep(input)) return { value: null, problems: { test: 'Is nested too deeply' } };
  const source = { ...input };
  if (typeof source.tags === 'string') source.tags = source.tags.split(/[,\s]+/).filter(Boolean);
  if ('timeout' in source) { source.timeoutMs = duration(source.timeout); delete source.timeout; }
  if ('every' in source) { source.everyMinutes = Math.max(1, Math.round(duration(source.every) / 60_000)) || source.every; delete source.every; }
  for (const key of ['steps', 'cleanup']) if (Array.isArray(source[key])) source[key] = source[key].map((step) => longStep(step));
  const found = validate(testSchema, source);
  const problems = { ...found.fields };
  if (found.fields) return { value: null, problems };
  const value = { suite: '', description: '', tags: [], enabled: true, variables: {}, data: null, timeoutMs: DEFAULT_TIMEOUT_MS, retries: 0, everyMinutes: null, steps: [], cleanup: [], ...found.value };
  value.name = value.name.trim();
  value.suite = value.suite.trim();
  if (value.data && !value.data.length) value.data = null;
  for (const name of Object.keys(value.variables)) if (!/^[A-Za-z_][\w-]*$/.test(name)) problems[`variables.${name}`] = 'Use letters, numbers, _ and -, starting with a letter';
  for (const key of ['steps', 'cleanup']) value[key] = value[key].map((step, i) => checkStep(step, `${key}.${i}`, problems, 0));
  return Object.keys(problems).length ? { value: null, problems } : { value, problems: null };
}

// ---- back to the short way, for files ----
const without = (object, defaults) => Object.fromEntries(Object.entries(object).filter(([key, value]) => value !== undefined && value !== null && value !== '' && JSON.stringify(value) !== JSON.stringify(defaults[key]) && !(isObject(value) && !Object.keys(value).length) && !(Array.isArray(value) && !value.length)));
const spot = ({ on, path }) => (path ? `${on}${path.startsWith('[') ? '' : '.'}${path}` : on);
const shortChecks = (items) => items.map((check) => ({ [spot(check)]: check.op === 'equals' && !isObject(check.value) ? check.value : { [check.op]: /^(not_)?(exists|empty)$/.test(check.op) ? true : check.value } }));
// JSON without the blanks between its parts.
function compactJson(text) {
  let out = '';
  let from = 0;
  let inside = false;
  for (let i = 0; i < text.length; i++) {
    if (inside) { if (text[i] === '\\') i++; else if (text[i] === '"') inside = false; } else if (text[i] === '"') inside = true;
    else if (/\s/.test(text[i])) { out += text.slice(from, i); from = i + 1; }
  }
  return out + text.slice(from);
}
// As a value when nothing is lost by it: long numbers, for one, are.
const fromJson = (text) => { try { const value = JSON.parse(text); return value !== null && typeof value === 'object' && JSON.stringify(value) === compactJson(text) ? value : text; } catch { return text; } };

export function shortStep(step) {
  const { id, type, name, enabled, delayMs, when, retry, continueOnFailure, checks: checked = [], save = [], ...rest } = step;
  const out = {};
  if (type === 'request') {
    const { method, url, bodyType, body, variables, ...others } = rest;
    Object.assign(out, { request: `${method} ${url}` }, without({ ...others, timeoutMs: undefined, timeout: rest.timeoutMs && spelled(rest.timeoutMs) }, { followRedirects: true, cookies: true, times: 1, concurrency: 1 }));
    if (body && bodyType === 'graphql') out.graphql = without({ query: body, variables: variables && fromJson(variables) }, {});
    else if (body && bodyType !== 'none') out[['form', 'multipart'].includes(bodyType) ? bodyType : 'body'] = bodyType === 'text' ? body : fromJson(body);
    if (body && (bodyType === 'json' || bodyType === 'text') && kindOf(out.body) !== bodyType) out.bodyType = bodyType;
  } else if (type === 'event') {
    const { provider, event, body, signedAgoMs, ...others } = rest;
    Object.assign(out, { event: [provider || 'custom', event].filter(Boolean).join(' ') }, without(others, { sign: true, copies: 1, duplicates: 0, shuffle: false, concurrency: 1, retries: 0, badSignatures: 0 }));
    if (body) out.body = fromJson(body);
    if (signedAgoMs) out.signedAgo = spelled(signedAgoMs);
  } else if (type === 'expect') {
    const { endpoint, withinMs, watchMs, where, ...others } = rest;
    Object.assign(out, { expect: endpoint }, without({ ...others, where: where && where.map((rule) => ({ when: rule.field, ...without({ ...rule, field: undefined }, {}) })) }, { onlyNew: false }));
    if (others.exactly === 0) out.exactly = 0;
    if (withinMs != null && withinMs !== 5000) out.within = spelled(withinMs);
    if (watchMs != null && watchMs !== 1000) out.watch = spelled(watchMs);
  } else if (type === 'mock') {
    const { endpoint, action, route, response, times, status, values: remembered } = rest;
    Object.assign(out, { mock: endpoint }, route ? { route } : {}, { respond: { respond: response }, fail: { fail: times || 1, ...(status && status !== 500 ? { status } : {}) }, remember: { remember: remembered || {} }, reset: { reset: true } }[action]);
  } else if (type === 'wait') out.wait = spelled(rest.ms);
  else if (type === 'set') out.set = rest.values;
  else if (type === 'check') out.check = shortChecks(checked);
  else if (type === 'websocket') Object.assign(out, { websocket: rest.url }, without({ headers: rest.headers, messages: (rest.messages || []).map(({ send, expect, withinMs }) => without({ send: send && fromJson(send), expect: expect && fromJson(expect), within: withinMs != null && withinMs !== 5000 ? spelled(withinMs) : undefined }, {})) }, {}));
  else if (type === 'test') Object.assign(out, { test: rest.test }, without({ values: rest.values }, {}));
  else if (type === 'group') {
    const { steps, staggerMs, ...others } = rest;
    // Lanes and rounds are different things: a group that repeats keeps its own word.
    const lanes = others.parallel && !others.each && !(others.times > 1);
    const plain = (child) => child.type === 'group' && !child.parallel && Object.keys(shortStep(child)).length === 1;
    Object.assign(out, lanes ? { together: steps.map((child) => (plain(child) ? child.steps.map(shortStep) : shortStep(child))) } : { group: steps.map(shortStep) }, without({ ...others, ...(lanes ? { parallel: false } : {}), stagger: staggerMs ? spelled(staggerMs) : undefined }, { parallel: false, times: 1, passes: 'all', until: 'all' }));
  }
  return {
    ...(name ? { name } : {}), ...out, ...(enabled === false ? { enabled: false } : {}), ...(delayMs ? { delay: spelled(delayMs) } : {}), ...(when ? { when: shortChecks([when])[0] } : {}),
    ...(retry ? { retry: retry.everyMs ? { within: spelled(retry.withinMs), every: spelled(retry.everyMs) } : spelled(retry.withinMs) } : {}), ...(continueOnFailure ? { continueOnFailure } : {}),
    ...(checked.length && type !== 'check' ? { checks: shortChecks(checked) } : {}),
    ...(save.length ? { save: Object.fromEntries(save.map((item) => [item.name, item.match ? { from: spot(item), match: item.match } : spot(item)])) } : {}),
  };
}
export function shortTest({ name, suite, description, tags, enabled, variables, data, timeoutMs, retries, everyMinutes, steps, cleanup }) {
  return {
    name, ...without({ suite, description, tags, variables, data, retries, cleanup: cleanup.map(shortStep) }, { retries: 0 }), ...(enabled === false ? { enabled: false } : {}),
    ...(timeoutMs !== DEFAULT_TIMEOUT_MS ? { timeout: spelled(timeoutMs) } : {}), ...(everyMinutes ? { every: spelled(everyMinutes * 60_000) } : {}), steps: steps.map(shortStep),
  };
}

// Where a definition may send data, as far as it says: used to ask a person first.
export function* allSteps(definition) {
  for (const step of [...(definition.steps || []), ...(definition.cleanup || [])]) { yield step; if (step && step.type === 'group') yield* allSteps({ steps: step.steps }); }
}
