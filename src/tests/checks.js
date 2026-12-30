// What a test can check about an answer, a received request or a value, and how
// the outcome is told.
import { tryParse } from '../lib/json.js';
import { getHeader } from '../lib/hmac.js';
import { regexAnswer, regexProblem } from '../lib/safeRegex.js';
import { problemsWith, schemaProblem } from '../lib/jsonSchema.js';

// Where a value is taken from, and what `path` means there.
export const SOURCES = {
  status: { label: 'Status' },
  body: { label: 'Body', path: 'field, for example data.id' },
  header: { label: 'Header', path: 'name' },
  text: { label: 'Body as text' },
  time: { label: 'Time in ms' },
  size: { label: 'Size in bytes' },
  method: { label: 'Method' },
  path: { label: 'Path' },
  query: { label: 'Query', path: 'name' },
  count: { label: 'How many' },
  result: { label: 'Result', path: 'field' },
  variable: { label: 'Variable', path: 'name' },
};
const NO_VALUE = new Set(['exists', 'not_exists', 'empty', 'not_empty']);
export const OPS = ['equals', 'not_equal', 'contains', 'not_contains', 'exists', 'not_exists', 'empty', 'not_empty', '>', '>=', '<', '<=', 'regex', 'not_regex', 'in', 'type', 'length', 'matches', 'schema'];
const needsValue = (op) => !NO_VALUE.has(op);
const TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];

const short = (value) => { const text = typeof value === 'string' ? value : JSON.stringify(value); return text === undefined ? 'nothing' : text.length > 300 ? `${text.slice(0, 300)}…` : text; };
const typeOf = (value) => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);
const isObject = (value) => value !== null && typeof value === 'object';
const numeric = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '') ? Number(value) : NaN);

// Values typed in a form are text, so 10 and "10" are the same; the shape of
// objects and lists has to be.
export function equal(a, b) {
  if (isObject(a) && isObject(b)) {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]));
  }
  if (isObject(a) || isObject(b)) {
    const [object, other] = isObject(a) ? [a, b] : [b, a];
    const parsed = typeof other === 'string' ? tryParse(other) : { ok: false };
    return parsed.ok && isObject(parsed.value) && equal(object, parsed.value);
  }
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null ? a === b : String(a) === String(b);
  return String(a) === String(b);
}

// Does `actual` contain everything `expected` says? "*" is any value.
// show(value, path) decides what of a value may be told.
export function difference(expected, actual, at = '', show = (value) => value) {
  const where = at || 'the value';
  if (expected === '*') return actual === undefined ? `${where} is missing` : null;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${where} should be a list, but is ${short(show(actual, at))}`;
    if (actual.length < expected.length) return `${where} has ${actual.length} items instead of at least ${expected.length}`;
    for (const [i, item] of expected.entries()) { const found = difference(item, actual[i], `${at}[${i}]`, show); if (found) return found; }
    return null;
  }
  if (isObject(expected)) {
    if (!isObject(actual)) return `${where} should be an object, but is ${short(show(actual, at))}`;
    for (const [key, item] of Object.entries(expected)) { const found = difference(item, Object.hasOwn(actual, key) ? actual[key] : undefined, at ? `${at}.${key}` : key, show); if (found) return found; }
    return null;
  }
  return equal(expected, actual) ? null : `${where} should be ${short(show(expected, at))}, but is ${short(show(actual, at))}`;
}

const SIMPLE = {
  equals: [(a, e) => equal(a, e), (e) => `is ${short(e)}`],
  not_equal: [(a, e) => !equal(a, e), (e) => `is not ${short(e)}`],
  contains: [(a, e) => (Array.isArray(a) ? a.some((item) => equal(item, e)) : isObject(a) ? Object.hasOwn(a, String(e)) : a != null && String(a).includes(String(e))), (e) => `contains ${short(e)}`],
  exists: [(a) => a !== undefined, () => 'exists'],
  empty: [(a) => a == null || a === '' || (isObject(a) && !Object.keys(a).length), () => 'is empty'],
  '>': [(a, e) => numeric(a) > numeric(e), (e) => `is more than ${short(e)}`],
  '>=': [(a, e) => numeric(a) >= numeric(e), (e) => `is at least ${short(e)}`],
  '<': [(a, e) => numeric(a) < numeric(e), (e) => `is less than ${short(e)}`],
  '<=': [(a, e) => numeric(a) <= numeric(e), (e) => `is at most ${short(e)}`],
  regex: [(a, e) => regexAnswer(e, a == null ? '' : isObject(a) ? JSON.stringify(a) : a), (e) => `matches ${e}`],
  in: [(a, e) => asList(e).some((item) => equal(a, item)), (e) => `is one of ${asList(e).map(short).join(', ')}`],
  type: [(a, e) => (e === 'integer' ? Number.isInteger(a) : typeOf(a) === e), (e) => `is of type ${e}`],
  length: [(a, e) => a != null && (a.length ?? (isObject(a) ? Object.keys(a).length : NaN)) === numeric(e), (e) => `has ${short(e)} items`],
};
for (const [negative, op, text] of [['not_contains', 'contains', 'does not contain'], ['not_exists', 'exists', 'does not exist'], ['not_empty', 'empty', 'is not empty'], ['not_regex', 'regex', 'does not match']]) {
  SIMPLE[negative] = [(a, e) => !SIMPLE[op][0](a, e), (e) => (needsValue(op) ? `${text} ${op === 'regex' ? e : short(e)}` : text)];
}
function asList(value) {
  if (Array.isArray(value)) return value;
  const parsed = typeof value === 'string' && value.trim().startsWith('[') ? tryParse(value) : { ok: false };
  return parsed.ok && Array.isArray(parsed.value) ? parsed.value : String(value ?? '').split(',').map((item) => item.trim());
}
const asJson = (value) => { const parsed = typeof value === 'string' ? tryParse(value) : { ok: true, value }; return parsed.ok ? parsed.value : value; };

export const nameOf = ({ on, path }) => { const text = SOURCES[on] ? SOURCES[on].label : on; return path ? `${text} ${path}` : text; };

// data.items[0].id, data.items.0.id or data["odd key"]
export function byPath(value, path) {
  let current = value;
  for (const [, quoted, index, name] of String(path).matchAll(/\["((?:[^"\\]|\\.)*)"\]|\[(\d+)\]|([^.[\]]+)/g)) {
    if (current == null) return undefined;
    const key = quoted !== undefined ? quoted.replace(/\\(.)/g, '$1') : index ?? name;
    if (typeof current === 'object' ? !Object.hasOwn(current, key) && key !== 'length' : key !== 'length') return undefined;
    current = current[key];
  }
  return current;
}

// The value a check or a saved variable is about.
export function read({ on, path }, subject) {
  if (on === 'body') return path ? byPath(subject.body, path) : subject.body;
  if (on === 'header') return subject.headers && getHeader(subject.headers, path);
  if (on === 'query') return subject.query && subject.query[path];
  if (on === 'variable') return subject.find ? subject.find(path) : byPath(subject.variables, path);
  if (on === 'result') return path ? byPath(subject.result, path) : subject.result;
  return subject[on];
}

// → { label, passed, actual, expected, message }
export function evaluateCheck(check, subject, show = (value) => value) {
  const { op, value } = check;
  const actual = read(check, subject);
  const name = nameOf(check);
  const seen = show(actual, check.path);
  const wish = show(value, check.path);
  const done = (passed, says, message) => ({ label: `${name} ${says}`, passed: passed === true, op, actual: clip(seen), ...(needsValue(op) ? { expected: clip(wish) } : {}), ...(passed ? {} : { message }) });
  if (actual instanceof Error) return done(false, 'can be read', actual.message);
  if (op === 'matches') {
    const wanted = asJson(value);
    const found = difference(wanted, isObject(wanted) ? asJson(actual) : actual, '', (part, at) => show(part, `${check.path || ''}.${at}`));
    return done(!found, 'has the expected content', found && (check.path ? `${name}: ${found}` : found));
  }
  if (op === 'schema') {
    const problems = problemsWith(asJson(value), check.on === 'body' && subject.plain !== undefined ? read(check, { ...subject, body: subject.plain }) : actual);
    return done(!problems.length, 'fits the schema', problems.slice(0, 5).join('; '));
  }
  const [test, says] = SIMPLE[op];
  if (/regex$/.test(op)) {
    const problem = regexProblem(value);
    // A pattern that cannot answer is a failure, also for "does not match".
    if (problem || SIMPLE.regex[0](actual, value) === null) return done(false, says(value), problem ? `The pattern ${value} is not valid: ${problem}` : `The pattern ${value} took too long`);
  }
  return done(test(actual, value), says(wish), `${name} ${should(says(wish))}, but got ${short(seen)}`);
}
// "is 201" → "should be 201": what was wished for, not what is.
const SHOULD = [[/^is not /, 'should not be '], [/^is /, 'should be '], [/^does not /, 'should not '], [/^has /, 'should have '], [/^contains /, 'should contain '], [/^matches /, 'should match '], [/^exists$/, 'should exist']];
const should = (text) => { const [from, to] = SHOULD.find(([pattern]) => pattern.test(text)) || [/^/, 'should: ']; return text.replace(from, to); };
const clip = (value) => (typeof value === 'string' && value.length > 2000 ? `${value.slice(0, 2000)}…` : isObject(value) && JSON.stringify(value).length > 4000 ? `${JSON.stringify(value).slice(0, 4000)}…` : value === undefined ? null : value);

// A mistake in the check itself, or null. Values with variables are only known later.
export function checkProblem({ on, path, op, value }, sources = Object.keys(SOURCES)) {
  if (!sources.includes(on)) return ['on', `Use one of: ${sources.join(', ')}`];
  if (!OPS.includes(op)) return ['op', `Use one of: ${OPS.join(', ')}`];
  if (['header', 'query', 'variable'].includes(on) && !path) return ['path', 'Required'];
  if (needsValue(op) && (value === undefined || (value === '' && !['equals', 'not_equal'].includes(op)))) return ['value', 'Required'];
  if (typeof value === 'string' && value.includes('{{')) return null;
  if (/regex$/.test(op)) { const problem = regexProblem(value); if (problem) return ['value', problem]; }
  if (op === 'type' && !TYPES.includes(value)) return ['value', `Use one of: ${TYPES.join(', ')}`];
  if (/^[<>]=?$|^length$/.test(op) && !Number.isFinite(numeric(value))) return ['value', 'Must be a number'];
  if (op === 'schema') { const schema = asJson(value); const problem = isObject(schema) ? schemaProblem(schema) : 'Must be a JSON Schema'; if (problem) return ['value', problem]; }
  return null;
}
