// Reads tests of other tools. Nothing is created here: the plan is shown first.
// Scripts are never run; the assertions people write most are recognised and
// turned into checks, and what is not is counted and reported.
import { ImportError, exampleFor, openApiOperations, parseCurl, parseDocument } from '../lib/importers.js';
import { METHODS, normalize } from './definition.js';
import { hideCredentials } from './credentials.js';
import { isCredentialName } from './names.js';

const MAX_TESTS = 1000;
const MAX_STEPS = 200;
const PART = MAX_STEPS - 10; // leaves room for the tests it begins with
const SKIP_HEADER = /^(content-length|host|connection|accept-encoding|postman-token|cache-control|user-agent|sec-.*|:.*)$/i;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const variableName = (name) => { const clean = String(name).trim().replace(/[^\w-]+/g, '_').replace(/^(?=[^A-Za-z_])/, '_'); return clean || '_'; };

// {{$guid}} and friends have names of their own here.
const DYNAMIC = { guid: 'uuid', randomUUID: 'uuid', timestamp: 'now.unix', isoTimestamp: 'now', randomInt: 'randomInt 0 1000', randomEmail: 'fake.email', randomFirstName: 'fake.firstName', randomLastName: 'fake.lastName', randomFullName: 'fake.name', randomPhoneNumber: 'fake.phone', randomCity: 'fake.city', randomCompanyName: 'fake.company', randomBoolean: 'fake.boolean', randomWord: 'fake.word', randomUrl: 'fake.url', uuid: 'uuid', datetime: 'now', processEnv: '' };
// Names with dots or blanks become plain names here, where they are used and where
// they are defined.
export const templates = (text) => String(text ?? '').replace(/\{\{([^{}|]{1,500})\}\}/g, (_all, inner) => {
  const name = inner.trim().replace(/^(?:_\.|\$?dotenv\s+|process\.env\.)\s*/, '');
  if (!name.startsWith('$')) return `{{${variableName(name)}}}`;
  const [word, ...rest] = name.slice(1).split(/\s+/);
  if (word === 'randomInt' && rest.length === 2 && rest.every((n) => /^-?\d+$/.test(n))) return `{{randomInt ${rest.join(' ')}}}`;
  return DYNAMIC[word] ? `{{${DYNAMIC[word]}}}` : `{{${variableName(word)}}}`;
}).replace(/<<([\w-]+)>>/g, (_all, name) => `{{${variableName(name)}}}`);
const headerMap = (list, name = 'key') => Object.fromEntries((list || []).filter((h) => h && h[name] && !h.disabled && h.enabled !== false && h.active !== false && !SKIP_HEADER.test(h[name])).map((h) => [String(h[name]), templates(h.value)]));
const textOf = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
// Fields of a form. A name that comes twice has a list of values.
function pairs(list, name = 'key') {
  const out = {};
  for (const p of list || []) {
    if (!p || !p[name] || p.disabled || p.enabled === false || p.active === false) continue;
    const value = p.type === 'file' ? { filename: String(p.src || p.fileName || 'file.txt').split(/[\\/]/).at(-1) || 'file.txt', content: '' } : templates(p.value);
    out[p[name]] = Object.hasOwn(out, p[name]) ? [].concat(out[p[name]], value) : value;
  }
  return out;
}
const hasFile = (list) => (list || []).some((p) => p && p.type === 'file' && !p.disabled);
// Values whose names say that they are private, as variables to be filled in.
const PERSONAL = /^(pin|otp|cvv|cvc|csrf\w*|xsrf\w*|session([-_]?id)?|sid|card[-_]?number|\w*authenticity\w*)$/i;
const isPrivate = (name) => isCredentialName(name) || PERSONAL.test(name);
function withoutPrivate(value, found, name = '') {
  if (Array.isArray(value)) return value.map((item) => withoutPrivate(item, found, name));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutPrivate(item, found, key)]));
  if (!isPrivate(name) || value === null || value === '' || typeof value === 'boolean') return value;
  const variable = variableName(name);
  found.add(variable);
  return `{{${variable}}}`;
}

// ---- scripts of Postman, Insomnia, Bruno, Hoppscotch ----
const VALUE = String.raw`("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60(?:[^\x60\\$]|\\.)*\x60|-?\d+(?:\.\d+)?|true|false|null|\[[^\]]*\]|\{[^{}]*\})`;
// What may stand between brackets: texts, patterns, and brackets three deep.
const QUOTED = String.raw`"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60`;
// Comments, but not what looks like one inside a text.
const COMMENT = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\/\*[\s\S]*?\*\/|(?<![:\\])\/\/[^\n]*/g;
const level = (inner) => String.raw`(?:${QUOTED}|[^()"'\x60]${inner ? String.raw`|\(${inner}\)` : ''})*`;
const INSIDE = level(level(level('')));
const literal = (source) => {
  const text = source.trim();
  if (/^['`]/.test(text)) return text.slice(1, -1).replace(/\\(.)/g, '$1');
  try { return JSON.parse(text); } catch { /* perhaps written with single quotes */ }
  try { return JSON.parse(text.replace(/'((?:[^'\\]|\\.)*)'/g, (_all, inner) => JSON.stringify(inner)).replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')); } catch { return undefined; }
};
const pathOf = (text) => text.replace(/\?\./g, '.').replace(/\[['"]([^'"]+)['"]\]/g, (_all, key) => (/^[\w$-]+$/.test(key) ? `.${key}` : `["${key}"]`)).replace(/^\./, '');

// Takes out `if`, `for`, `while` and `switch` with their bodies.
function withoutBlocks(code, take) {
  let out = '';
  let at = 0;
  for (const found of code.matchAll(new RegExp(String.raw`${QUOTED}|\b(?:if|for|while|switch)\s*\(`, 'g'))) {
    if (found.index < at || /^["'\x60]/.test(found[0])) continue;
    let i = found.index + found[0].length;
    const close = (open, end) => { for (let depth = 1; i < code.length && depth; i++) { const c = code[i]; if (c === '"' || c === "'" || c === '`') { for (i++; i < code.length && code[i] !== c; i++) if (code[i] === '\\') i++; } else if (c === open) depth++; else if (c === end) depth--; } };
    const body = () => { while (/\s/.test(code[i] || '')) i++; if (code[i] === '{') { i++; close('{', '}'); } else { while (i < code.length && code[i] !== ';' && code[i] !== '\n') i++; i++; } };
    close('(', ')');
    body();
    for (let more = /^\s*else\b(?:\s*if\s*\()?/.exec(code.slice(i, i + 200)); more; more = /^\s*else\b(?:\s*if\s*\()?/.exec(code.slice(i, i + 200))) { i += more[0].length; if (more[0].endsWith('(')) close('(', ')'); body(); }
    out += code.slice(at, found.index);
    const block = code.slice(found.index, i);
    take(block);
    at = i;
    // What comes after an early way out only happens sometimes as well.
    if (/\breturn\b/.test(block)) { const from = i; close('{', '}'); i = Math.max(from, i < code.length || code[i - 1] === '}' ? i - 1 : i); take(code.slice(from, i)); at = i; }
  }
  return out + code.slice(at);
}

// → { checks, save, set, unknown, lines }: how much could not be read, and what
export function readScript(source) {
  const out = { checks: [], save: [], set: {}, unknown: 0, lines: [] };
  let code = (Array.isArray(source) ? source.join('\n') : String(source || '')).replace(COMMENT, (all, text) => text || '');
  if (!code.trim()) return out;
  // What is only true sometimes would be wrong as a check that is always made.
  const sometimes = [];
  code = withoutBlocks(code, (block) => { sometimes.push(...block.split('\n').filter((line) => /expect|\.to\.|\.set\(/.test(line)).map((line) => line.trim())); });
  const JSON_CALL = String.raw`(?:(?:pm|insomnia|hopp|pw|bru)?\.?(?:response\.json\(\)|response\.body)|JSON\.parse\((?:responseBody|(?:pm|insomnia)\.response\.text\(\))\)|res\.getBody\(\)|res\.body|response\.data)`;
  // Names given to the body of the answer, or to a part of it.
  const bodies = new Map();
  code = code.replace(new RegExp(String.raw`(?:const|let|var)?\s*([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?${JSON_CALL}((?:\??\.[\w$]+|\[[^\]]+\])*)\s*;?`, 'g'), (_all, name, path) => { bodies.set(name, pathOf(path)); return ''; });
  for (let i = 0; i < 3; i++) code = code.replace(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)((?:\??\.[\w$]+|\[[^\]]+\])*)\s*;?/g, (all, name, from, path) => { if (!bodies.has(from)) return all; bodies.set(name, [bodies.get(from), pathOf(path)].filter(Boolean).join('.')); return ''; });

  // What an expression of the script is about.
  const subject = (text) => {
    const expression = text.trim();
    if (/^(?:(?:pm|insomnia)\.response\.(?:code|status)|responseCode\.code|res\.(?:status|getStatus\(\))|(?:pw|hopp)\.response\.status|response\.status(?:Code)?)$/.test(expression)) return { on: 'status', path: '' };
    if (/^(?:(?:pm|insomnia)\.response\.responseTime|responseTime|res\.(?:responseTime|getResponseTime\(\))|(?:pw|hopp)\.response\.responseTime)$/.test(expression)) return { on: 'time', path: '' };
    if (/^(?:(?:pm|insomnia)\.response\.text\(\)|responseBody)$/.test(expression)) return { on: 'text', path: '' };
    if (/^(?:(?:pm|insomnia)\.response\.responseSize|(?:pm|insomnia)\.response\.size\(\)\.body)$/.test(expression)) return { on: 'size', path: '' };
    const header = /^(?:(?:pm|insomnia)\.response\.headers\.get|postman\.getResponseHeader|res\.getHeader|(?:pw|hopp)\.response\.headers\.get)\(\s*['"]([^'"]+)['"]\s*\)$/.exec(expression) || /^res\.headers\[['"]([^'"]+)['"]\]$/.exec(expression);
    if (header) return { on: 'header', path: header[1] };
    const direct = new RegExp(`^${JSON_CALL}((?:\\??\\.[\\w$]+|\\[[^\\]]+\\])*)$`).exec(expression);
    if (direct) return ending({ on: 'body', path: pathOf(direct[1]) });
    const named = /^([A-Za-z_$][\w$]*)((?:\??\.[\w$]+|\[[^\]]+\])*)$/.exec(expression);
    if (named && bodies.has(named[1])) return ending({ on: 'body', path: [bodies.get(named[1]), pathOf(named[2])].filter(Boolean).join('.') });
    return null;
  };
  const ending = (from) => from;
  const add = (from, op, value, not = false) => {
    const opposite = { equals: 'not_equal', contains: 'not_contains', exists: 'not_exists', regex: 'not_regex', empty: 'not_empty', '>': '<=', '<': '>=', '>=': '<', '<=': '>' };
    const use = not ? opposite[op] : op;
    if (!use) return false;
    out.checks.push({ ...from, op: use, ...(value === undefined ? {} : { value }) });
    return true;
  };
  const used = (pattern, handle) => { code = code.replace(pattern, (...found) => (handle(...found) ? '' : found[0])); };

  used(/(?:pm|insomnia)\.response\.to\.(not\.)?have\.status\(\s*("[^"]*"|'[^']*'|\d+)\s*\)\s*;?/g, (_all, not, value) => (/^\d+$/.test(value) ? add({ on: 'status', path: '' }, 'equals', Number(value), !!not) : false));
  used(/(?:pm|insomnia)\.response\.to\.be\.(ok|success|created|accepted|badRequest|unauthorized|forbidden|notFound|clientError|serverError|error|json|withBody)\s*(?:\(\))?\s*;?/g, (_all, kind) => {
    const exact = { ok: 200, created: 201, accepted: 202, badRequest: 400, unauthorized: 401, forbidden: 403, notFound: 404 }[kind];
    if (exact) return add({ on: 'status', path: '' }, 'equals', exact);
    if (kind === 'success') return add({ on: 'status', path: '' }, '<', 300);
    if (kind === 'json') return add({ on: 'header', path: 'content-type' }, 'contains', 'json');
    if (kind === 'withBody') return add({ on: 'text', path: '' }, 'empty', undefined, true);
    return add({ on: 'status', path: '' }, '>=', kind === 'serverError' ? 500 : 400);
  });
  used(new RegExp(String.raw`(?:pm|insomnia)\.response\.to\.(not\.)?have\.header\(\s*${VALUE}\s*(?:,\s*${VALUE}\s*)?\)\s*;?`, 'g'), (_all, not, name, value) => add({ on: 'header', path: literal(name) }, value === undefined ? 'exists' : 'equals', value === undefined ? undefined : literal(value), !!not));
  used(new RegExp(String.raw`(?:pm|insomnia)\.response\.to\.have\.jsonBody\(\s*${VALUE}\s*(?:,\s*${VALUE}\s*)?\)\s*;?`, 'g'), (_all, path, value) => add({ on: 'body', path: String(literal(path)) }, value === undefined ? 'exists' : 'equals', value === undefined ? undefined : literal(value)));
  // tests["Status is 200"] = responseCode.code === 200;
  used(new RegExp(String.raw`tests\[[^\]]+\]\s*=\s*([^;=<>!\n]+?)\s*(===?|!==?|<=?|>=?)\s*${VALUE}\s*;?`, 'g'), (_all, left, op, value) => { const from = subject(left); return !!from && add(from, { '=': 'equals', '!': 'not_equal' }[op[0]] || op, literal(value)); });
  used(new RegExp(String.raw`tests\[[^\]]+\]\s*=\s*responseBody\.has\(\s*${VALUE}\s*\)\s*;?`, 'g'), (_all, value) => add({ on: 'text', path: '' }, 'contains', literal(value)));

  // expect(x).to.equal(1), in the words of Chai and of Jest.
  used(new RegExp(String.raw`(?:(?:pm|insomnia|chai|pw|hopp)\.)?expect\((${INSIDE})\)((?:\s*\.\s*[A-Za-z]+(?:\(${INSIDE}\))?)+)\s*;?`, 'g'), (_all, target, chain) => {
    const [first] = target.split(/,\s*['"`][^'"`]*['"`]\s*$/);
    let from = subject(first);
    let text = first.trim();
    if (!from && /\.length$/.test(text)) { text = text.slice(0, -7); from = subject(text); if (from) from.length = true; }
    if (!from) return false;
    if (!from.length && /(^|\.)length$/.test(from.path)) from = { on: from.on, path: from.path.replace(/\.?length$/, ''), length: true };
    const { length, ...where } = from;
    const links = [...chain.matchAll(new RegExp(String.raw`\.\s*([A-Za-z]+)(?:\((${INSIDE})\))?`, 'g'))].map((m) => [m[1], m[2]]);
    // As in Chai, "not" is about what comes after it.
    let not = false;
    let done = false;
    for (const [word, argument] of links) {
      if (word === 'not') { not = true; continue; }
      const value = argument === undefined || argument === '' ? undefined : literal(argument.split(/,\s*['"][^'"]*['"]\s*$/)[0]);
      const number = argument !== undefined && value === undefined && argument !== '';
      if (['to', 'be', 'been', 'is', 'that', 'which', 'and', 'has', 'have', 'with', 'at', 'of', 'same', 'deep', 'not', 'a', 'an', 'include', 'contain', 'includes', 'contains', 'any', 'all'].includes(word) && argument === undefined) continue;
      if (number && word !== 'match' && word !== 'toMatch') return false;
      const measure = length ? { equal: true, equals: true, eq: true, eql: true, toBe: true, toEqual: true }[word] : false;
      if (measure) done = !not && add(where, 'length', value);
      else if (length) return false;
      else if (['equal', 'equals', 'eq', 'eql', 'eqls', 'toBe', 'toEqual', 'toStrictEqual'].includes(word)) done = add(where, isObject(value) || Array.isArray(value) ? 'matches' : 'equals', value, not);
      else if (['include', 'includes', 'contain', 'contains', 'string', 'toContain', 'toInclude'].includes(word)) done = add(where, isObject(value) ? 'matches' : 'contains', value, not);
      else if (['true', 'false', 'null'].includes(word)) done = add(where, 'equals', JSON.parse(word), not);
      else if (['undefined', 'toBeUndefined'].includes(word)) done = add(where, 'exists', undefined, !not);
      else if (['exist', 'exists', 'toBeDefined'].includes(word)) done = add(where, 'exists', undefined, not);
      else if (word === 'ok' || word === 'toBeTruthy') done = add(where, 'empty', undefined, !not);
      else if (word === 'empty') done = add(where, 'empty', undefined, not);
      else if (['above', 'gt', 'greaterThan', 'toBeGreaterThan'].includes(word)) done = add(where, '>', value, not);
      else if (['least', 'gte', 'toBeGreaterThanOrEqual'].includes(word)) done = add(where, '>=', value, not);
      else if (['below', 'lt', 'lessThan', 'toBeLessThan'].includes(word)) done = add(where, '<', value, not);
      else if (['most', 'lte', 'toBeLessThanOrEqual'].includes(word)) done = add(where, '<=', value, not);
      else if (word === 'oneOf') done = !not && add(where, 'in', value);
      else if (['a', 'an', 'toBeType'].includes(word)) done = !not && add(where, 'type', value);
      else if (['lengthOf', 'length', 'toHaveLength'].includes(word)) done = !not && add(where, 'length', value);
      else if (word === 'match' || word === 'toMatch') { const regex = /^\/(.+)\/([a-z]*)$/.exec((argument || '').trim()); done = !!regex && add(where, 'regex', regex[2].includes('i') ? `(?i:${regex[1]})` : regex[1], not); }
      else if (word === 'property' || word === 'toHaveProperty') {
        const parts = new RegExp(String.raw`^\s*${VALUE}\s*(?:,\s*${VALUE}\s*)?$`).exec(argument || '');
        if (!parts) return false;
        where.path = [where.path, literal(parts[1])].filter(Boolean).join('.');
        done = add(where, parts[2] === undefined ? 'exists' : 'equals', parts[2] === undefined ? undefined : literal(parts[2]), not);
      } else return false;
    }
    return done;
  });

  // Remembering a value for later requests.
  const SET = String.raw`(?:(?:pm|insomnia)\.(?:environment|collectionVariables|globals|variables|baseEnvironment)\.set|postman\.set(?:Environment|Global)Variable|bru\.set(?:Env)?Var|(?:pw|hopp)\.env(?:\.active)?\.set)`;
  used(new RegExp(String.raw`${SET}\(\s*(['"\x60])([^'"\x60]+)\1\s*,\s*((?:[^()\n]|\((?:[^()]|\([^()]*\))*\))+?)\s*\)\s*;?`, 'g'), (_all, _quote, name, value) => {
    const from = subject(value);
    if (from) { out.save.push({ name: variableName(name), ...from }); return true; }
    const plain = new RegExp(`^${VALUE}$`).test(value.trim()) ? literal(value) : /^(?:new Date\(\)\.toISOString\(\))$/.test(value.trim()) ? '{{now}}' : /^Date\.now\(\)$/.test(value.trim()) ? '{{now.ms}}' : /randomUUID\(\)|\$guid|uuid/.test(value) ? '{{uuid}}' : undefined;
    if (plain === undefined) return false;
    out.set[variableName(name)] = plain;
    return true;
  });
  // What is left once the wrapping is gone is what could not be read.
  const rest = code.replace(/(?:pm|insomnia|bru|pw|hopp)?\.?test\(\s*(["'`])(?:(?!\1)[\s\S])*\1\s*,\s*(?:async\s*)?(?:function\s*\w*\s*\([^)]*\)|\([^)]*\)\s*=>)\s*\{?/g, '').replace(/console\.\w+\([^\n]*\);?/g, '').replace(/['"]use strict['"];?/g, '');
  out.lines = [...sometimes, ...rest.split('\n').filter((line) => /[A-Za-z]/.test(line)).map((line) => line.trim())];
  out.unknown = out.lines.length;
  return out;
}

const authOf = (auth) => {
  if (!auth || !auth.type || auth.type === 'noauth' || auth.type === 'none' || auth.disabled) return null;
  const get = (name) => { const list = auth[auth.type]; if (Array.isArray(list)) { const found = list.find((item) => item.key === name); return found ? templates(found.value) : ''; } return templates(isObject(list) ? list[name] : auth[name]); };
  if (auth.type === 'bearer') return { type: 'bearer', token: get('token') };
  if (auth.type === 'basic') return { type: 'basic', user: get('username'), pass: get('password') };
  if (auth.type === 'apikey') return { type: 'apikey', name: get('key') || 'X-Api-Key', token: get('value'), in: get('in') === 'query' || get('addTo') === 'queryParams' ? 'query' : 'header' };
  return { unsupported: auth.type };
};

// Collects tests while a document is read.
class Plan {
  constructor(name, suite) { this.name = String(name || 'Imported').slice(0, 120); this.suite = suite || this.name; this.tests = []; this.environments = []; this.warnings = []; this.unread = 0; this.lines = []; this.files = 0; this.tags = 0; this.others = 0; this.fill = new Set(); this.unsupported = new Set(); this.dropped = 0; this.unseen = 0; }
  test(name, steps, extra = {}) {
    if (!steps.length) return;
    for (let at = 0; at < steps.length; at += PART) {
      if (this.tests.length >= MAX_TESTS) { if (!this.full) this.warnings.push(`Only the first ${MAX_TESTS} tests were read`); this.full = true; return; }
      this.tests.push({ name: `${String(name || this.name).slice(0, 180)}${at ? ` (part ${at / PART + 1})` : ''}`, suite: this.suite, steps: steps.slice(at, at + PART), ...extra });
    }
  }
  step(step, scripts = {}) {
    const before = readScript(scripts.before);
    const after = readScript(scripts.after);
    this.unread += before.unknown + before.checks.length + after.unknown;
    this.lines.push(...before.lines, ...after.lines);
    const { auth, ...rest } = step;
    if (['GET', 'HEAD'].includes(rest.method) && rest.bodyType && rest.bodyType !== 'none') { this.dropped++; Object.assign(rest, { bodyType: 'none', body: '' }); delete rest.variables; }
    if (auth && auth.unsupported) this.unsupported.add(auth.unsupported);
    const main = { ...rest, ...(auth && !auth.unsupported ? { auth } : {}), ...(after.checks.length ? { checks: after.checks } : {}), ...(after.save.length ? { save: after.save } : {}) };
    return [...(Object.keys(before.set).length ? [{ type: 'set', name: `Before ${step.name || 'the request'}`.slice(0, 200), values: before.set }] : []), main, ...(Object.keys(after.set).length ? [{ type: 'set', name: `After ${step.name || 'the request'}`.slice(0, 200), values: after.set }] : [])];
  }
  environment(name, variables) { const list = variables.filter((v) => v.name).map((v) => ({ ...v, name: variableName(v.name) })); const seen = new Map(list.map((v) => [v.name, v])); if (seen.size) this.environments.push({ name: String(name || 'Imported').slice(0, 120), variables: [...seen.values()] }); }
  // Tests know nothing of each other here. One that needs what another saves, such as
  // the token of a sign-in, begins with that other one.
  connect() {
    const giver = new Map();
    const words = (value) => new Set([...JSON.stringify(value).matchAll(/\{\{\s*([A-Za-z_][\w-]*)/g)].map((m) => m[1]));
    const told = [];
    // They are pointed to by name, so every one needs a name of its own first.
    const names = new Set();
    for (const test of this.tests) { const name = test.name.trim() || this.name; test.name = name; for (let n = 2; names.has(test.name.toLowerCase()); n++) test.name = `${name} (${n})`; names.add(test.name.toLowerCase()); }
    for (const test of this.tests) {
      const own = new Set(test.steps.flatMap((step) => [...(step.save || []).map((item) => item.name), ...Object.keys(step.type === 'set' ? step.values : {})]));
      const first = new Map();
      for (const name of words(test.steps)) if (!own.has(name) && giver.has(name) && giver.get(name) !== test) first.set(giver.get(name), name);
      for (const other of [...first.keys()].slice(MAX_STEPS - PART)) first.delete(other);
      if (first.size) { test.steps = [...[...first.keys()].map((other) => ({ type: 'test', name: `First: ${other.name}`.slice(0, 200), test: other.name })), ...test.steps]; told.push(...[...first].map(([other, name]) => `“${test.name}” begins with “${other.name}”, which saves {{${name}}}`)); }
      for (const name of own) if (!giver.has(name)) giver.set(name, test);
    }
    if (told.length) this.warnings.push(`${told.slice(0, 5).join('. ')}${told.length > 5 ? `, and ${told.length - 5} more like this` : ''}.`);
  }
  // Values of a whole collection are defaults of each test that uses them; an
  // environment with the same names wins. What is private goes into one.
  defaults(variables) {
    const open = new Map(variables.filter((v) => v.name && !v.secret).map((v) => [variableName(v.name), v.value]));
    for (const test of this.tests) {
      const used = {};
      const take = (value) => { for (const [, name] of JSON.stringify(value).matchAll(/\{\{\s*([A-Za-z_][\w-]*)/g)) if (open.has(name) && !Object.hasOwn(used, name)) { used[name] = open.get(name); take(used[name]); } };
      take(test.steps);
      if (Object.keys(used).length) test.variables = { ...used, ...test.variables };
    }
    this.environment(this.name, variables.filter((v) => v.secret));
  }
  // Steps grouped by folder, or one test per request.
  group(name, items, split) {
    if (split === 'collection') { this.whole ||= []; this.whole.push(...items.flat()); return; }
    if (split === 'request') for (const steps of items) this.test(steps.find((s) => s.type === 'request')?.name || name, steps); else this.test(name, items.flat());
  }
  finish(empty) {
    if (this.whole) this.test(this.name, this.whole);
    this.connect();
    if (this.unread) this.warnings.push(`${this.unread} ${this.unread === 1 ? 'line' : 'lines'} of script could not be turned into checks. Look for them in the original and add what is missing.${this.lines.length ? ` ${this.lines.slice(0, 3).map((line) => `“${line.length > 90 ? `${line.slice(0, 90)}…` : line}”`).join(', ')}${this.lines.length > 3 ? ' and others' : ''}` : ''}`);
    if (this.files) this.warnings.push(`${this.files} ${this.files === 1 ? 'request sends a file' : 'requests send files'}, which cannot be read from here. Put the content in by hand.`);
    if (this.dropped) this.warnings.push(`${this.dropped} ${this.dropped === 1 ? 'GET request has' : 'GET requests have'} a body, which is not sent with GET. It was left out.`);
    if (this.unseen) this.warnings.push(`${this.unseen} ${this.unseen === 1 ? 'request has' : 'requests have'} a body of a kind that could not be searched for private values. Look at ${this.unseen === 1 ? 'it' : 'them'} before you share the test.`);
    if (this.tags) this.warnings.push(`${this.tags} template tags of Insomnia ({% … %}) have no counterpart. Replace them with variables.`);
    if (this.others) this.warnings.push(`${this.others} ${this.others === 1 ? 'item was' : 'items were'} left out: only HTTP requests are read`);
    if (this.fill.size) this.warnings.push(`Private values were taken out. Fill them in before you run: ${[...this.fill].join(', ')}`);
    if (this.unsupported.size) this.warnings.push(`This kind of authentication is not supported and was left out: ${[...this.unsupported].join(', ')}`);
    if (!this.tests.length && !this.environments.length) throw new ImportError(empty);
    return this;
  }
}

// ---- Postman 2.x ----
const fields = (bodyType, values) => (Object.keys(values).length ? { bodyType, body: textOf(values) } : { bodyType: 'none' });
function postmanBody(body, plan) {
  if (!body || body.disabled) return { bodyType: 'none' };
  if (body.mode === 'file' || hasFile(body.formdata)) plan.files++;
  if (body.mode === 'raw') { const text = templates(body.raw); return text ? { bodyType: (body.options && body.options.raw && body.options.raw.language === 'json') || /^\s*[[{]/.test(text) ? 'json' : 'text', body: text } : { bodyType: 'none' }; }
  if (body.mode === 'urlencoded') return fields('form', pairs(body.urlencoded));
  if (body.mode === 'formdata') return fields('multipart', pairs(body.formdata));
  if (body.mode === 'graphql') return { bodyType: 'graphql', body: templates(body.graphql && body.graphql.query), variables: templates(textOf(body.graphql && body.graphql.variables || '')) };
  return { bodyType: 'none' };
}
const wholeUrl = ({ protocol, host, port, path, query }) => {
  const where = [].concat(host || []).join('.');
  const search = (query || []).filter((q) => q && !q.disabled && q.key).map((q) => `${q.key}=${q.value ?? ''}`).join('&');
  return `${/^\{\{/.test(where) ? '' : `${protocol || 'http'}://`}${where}${port ? `:${port}` : ''}/${[].concat(path || []).map((part) => (isObject(part) ? part.value : part)).join('/')}${search ? `?${search}` : ''}`;
};
const scriptOf = (item, listen) => (item.event || []).filter((e) => e.listen === listen && !e.disabled).flatMap((e) => (e.script && e.script.exec) || []);
function postman(doc, { split }) {
  const plan = new Plan(doc.info.name);
  const visit = (item, path, auth, before, after) => {
    const own = [];
    let first = 0; // where its tests belong: a sign-in at the top comes before the folders
    for (const child of item.item || []) {
      const inherited = child.auth && child.auth.type !== 'inherit' ? child.auth : auth;
      if (child.item) { visit(child, [...path, child.name], inherited, [...before, ...scriptOf(child, 'prerequest')], [...after, ...scriptOf(child, 'test')]); continue; }
      const request = typeof child.request === 'string' ? { url: child.request, method: 'GET' } : child.request;
      if (!request) continue;
      const url = typeof request.url === 'string' ? request.url : request.url ? request.url.raw || wholeUrl(request.url) : '';
      const inPath = Object.fromEntries((request.url && request.url.variable || []).map((v) => [v.key, templates(v.value)]));
      const address = templates(String(url).split('#')[0]).replace(/\/:([A-Za-z_][\w-]*)/g, (all, name) => (inPath[name] ? `/${inPath[name]}` : `/{{${variableName(name)}}}`));
      if (!own.length) first = plan.tests.length;
      const steps = plan.step({ type: 'request', name: child.name, method: String(request.method || 'GET').toUpperCase(), url: address, headers: headerMap(request.header), ...postmanBody(request.body, plan), auth: authOf(request.auth && request.auth.type !== 'inherit' ? request.auth : inherited), followRedirects: !(child.protocolProfileBehavior && child.protocolProfileBehavior.followRedirects === false) },
        { before: [...before, ...scriptOf(child, 'prerequest')], after: [...after, ...scriptOf(child, 'test')] });
      if (split === 'collection') plan.group('', [steps], split); else own.push(steps);
    }
    if (!own.length) return;
    const end = plan.tests.length;
    plan.group(path.length ? path.join(' / ') : plan.name, own, split);
    plan.tests.splice(first, 0, ...plan.tests.splice(end));
  };
  visit(doc, [], doc.auth, scriptOf(doc, 'prerequest'), scriptOf(doc, 'test'));
  plan.finish('The collection has no requests');
  plan.defaults((doc.variable || []).filter((v) => !v.disabled).map((v) => ({ name: v.key, value: templates(v.value), ...(v.type === 'secret' ? { secret: true } : {}) })));
  return plan;
}
function postmanEnvironment(doc) {
  const plan = new Plan(doc.name);
  plan.environment(doc.name, doc.values.filter((v) => v.enabled !== false).map((v) => ({ name: v.key, value: templates(v.value ?? ''), ...(v.type === 'secret' ? { secret: true } : {}) })));
  return plan.finish('The environment has no variables');
}

// ---- Insomnia: an export (4) or a collection file (5) ----
const asQuery = (text) => { try { return JSON.parse(text); } catch { return { query: text }; } };
// Tags are programs of Insomnia: what they would give is not known here.
const withoutTags = (value, plan) => (typeof value === 'string' ? value.replace(/\{%(?:[^%]|%(?!\})){0,2000}%\}/g, () => { plan.tags++; return '{{fillIn}}'; }) : Array.isArray(value) ? value.map((item) => withoutTags(item, plan)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutTags(item, plan)])) : value);
function insomniaStep(plan, raw) {
  const item = withoutTags(raw, plan);
  if (hasFile((item.body || {}).params) || (item.body || {}).fileName) plan.files++;
  const inPath = new Map((item.pathParameters || []).map((p) => [p.name, templates(p.value)]));
  // A parameter that comes twice only fits into the address.
  const query = (item.parameters || []).filter((p) => p && p.name && !p.disabled);
  const search = new Set(query.map((p) => p.name)).size === query.length ? '' : query.map((p) => `${encodeURIComponent(p.name)}=${templates(p.value)}`).join('&');
  const address = templates(item.url).replace(/\/:([A-Za-z_][\w-]*)/g, (all, name) => (inPath.has(name) ? `/${inPath.get(name)}` : all));
  const body = item.body || {};
  const type = String(body.mimeType || '');
  let content = { bodyType: 'none' };
  if (/graphql/.test(type)) { const parsed = asQuery(body.text); content = { bodyType: 'graphql', body: templates(parsed.query), variables: parsed.variables ? templates(textOf(parsed.variables)) : '' }; }
  else if (/urlencoded/.test(type)) content = fields('form', pairs(body.params, 'name'));
  else if (/multipart/.test(type)) content = fields('multipart', pairs(body.params, 'name'));
  else if (body.text) content = { bodyType: /json/.test(type) || /^\s*[[{]/.test(body.text) ? 'json' : 'text', body: templates(body.text) };
  const scripts = item.scripts || {};
  return plan.step({ type: 'request', name: item.name, method: String(item.method || 'GET').toUpperCase(), url: search ? `${address}${address.includes('?') ? '&' : '?'}${search}` : address, headers: headerMap(item.headers, 'name'), ...(search ? {} : { query: headerMap(item.parameters, 'name') }), ...content, auth: authOf(item.authentication) }, { before: scripts.preRequest || item.preRequestScript, after: scripts.afterResponse || item.afterResponseScript });
}
const flat = (data, prefix = '') => Object.entries(data || {}).flatMap(([key, value]) => (isObject(value) ? flat(value, `${prefix}${key}_`) : [{ name: `${prefix}${key}`, value: templates(typeof value === 'string' ? value : value ?? '') }]));
function insomnia(doc, { split }) {
  if (doc.resources) {
    const by = (type) => doc.resources.filter((item) => item._type === type);
    const root = by('workspace')[0];
    const plan = new Plan(root && root.name);
    const visit = (id, path) => {
      const inside = doc.resources.filter((item) => item.parentId === id).sort((a, b) => (a.metaSortKey || 0) - (b.metaSortKey || 0));
      plan.others += inside.filter((item) => ['websocket_request', 'grpc_request', 'socketio_request'].includes(item._type)).length;
      const own = inside.filter((item) => item._type === 'request').map((item) => insomniaStep(plan, item));
      if (own.length) plan.group(path.length ? path.join(' / ') : plan.name, own, split);
      for (const folder of inside.filter((item) => item._type === 'request_group')) visit(folder._id, [...path, folder.name]);
    };
    visit(root && root._id, []);
    const base = by('environment').find((env) => env.parentId === (root && root._id));
    for (const env of by('environment')) { if (env === base && by('environment').length > 1) continue; plan.environment(env === base ? plan.name : env.name, flat({ ...(base ? base.data : {}), ...env.data })); }
    return plan.finish('The export has no requests');
  }
  const plan = new Plan(doc.name);
  const visit = (items, path) => {
    const own = [];
    for (const item of items || []) { if (item.children) visit(item.children, [...path, item.name]); else if (item.url !== undefined && item.method) own.push(insomniaStep(plan, item)); else if (item.url !== undefined || item.protoFileId) plan.others++; }
    if (own.length) plan.group(path.length ? path.join(' / ') : plan.name, own, split);
  };
  visit(doc.collection, []);
  const base = doc.environments || {};
  const children = base.subEnvironments || [];
  if (children.length) for (const env of children) plan.environment(env.name, flat({ ...base.data, ...env.data })); else plan.environment(plan.name, flat(base.data));
  return plan.finish('The collection has no requests');
}

// ---- Hoppscotch ----
function hoppscotch(doc, { split }) {
  const plan = new Plan(Array.isArray(doc) ? (doc.length === 1 ? doc[0].name : 'Hoppscotch') : doc.name);
  const visit = (folder, path, auth) => {
    const mine = folder.auth && folder.auth.authActive && folder.auth.authType !== 'inherit' ? folder.auth : auth;
    const own = (folder.requests || []).map((item) => {
      const use = item.auth && item.auth.authActive ? (item.auth.authType === 'inherit' ? mine : item.auth) : null;
      const given = use && { bearer: { type: 'bearer', token: templates(use.token) }, basic: { type: 'basic', user: templates(use.username), pass: templates(use.password) }, 'api-key': { type: 'apikey', name: use.key, token: templates(use.value), in: use.addTo === 'QUERY_PARAMS' ? 'query' : 'header' } }[use.authType];
      const body = item.body || {};
      const content = !body.contentType || !body.body ? { bodyType: 'none' } : Array.isArray(body.body) ? fields('multipart', pairs(body.body)) : /urlencoded/.test(body.contentType) ? { bodyType: 'form', body: textOf(Object.fromEntries(String(body.body).split('\n').filter((line) => line.includes(':')).map((line) => [line.slice(0, line.indexOf(':')).trim(), templates(line.slice(line.indexOf(':') + 1).trim())]))) } : { bodyType: /json/.test(body.contentType) ? 'json' : 'text', body: templates(body.body) };
      return plan.step({ type: 'request', name: item.name, method: String(item.method || 'GET').toUpperCase(), url: templates(item.endpoint), headers: headerMap(item.headers), query: headerMap(item.params), ...content, auth: given || null }, { before: item.preRequestScript, after: item.testScript });
    });
    if (own.length) plan.group(path.join(' / ') || plan.name, own, split);
    for (const child of folder.folders || []) visit(child, [...path, child.name], mine);
  };
  for (const collection of [].concat(doc)) visit(collection, Array.isArray(doc) && doc.length > 1 ? [collection.name] : [], null);
  return plan.finish('The collection has no requests');
}

// ---- Bruno: one .bru file ----
function bruno(text) {
  const blocks = new Map();
  for (const m of text.matchAll(/^([\w:-]+)\s*\{\r?\n([\s\S]*?)^\}/gm)) blocks.set(m[1], m[2]);
  const rows = (name) => (blocks.get(name) || '').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('~') && line.includes(':')).map((line) => [line.slice(0, line.indexOf(':')).trim(), templates(line.slice(line.indexOf(':') + 1).trim())]);
  const meta = Object.fromEntries(rows('meta'));
  const method = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].find((name) => blocks.has(name));
  const plan = new Plan(meta.name || 'Bruno', 'Bruno');
  if (!method) { plan.environment(meta.name || 'Bruno', rows('vars').map(([name, value]) => ({ name, value }))); return plan.finish('The file has no request'); }
  const { url } = Object.fromEntries(rows(method));
  const raw = (name) => (blocks.get(name) || '').replace(/^ {2}/gm, '').trim();
  const body = blocks.has('body:json') ? { bodyType: 'json', body: templates(raw('body:json')) } : blocks.has('body:graphql') ? { bodyType: 'graphql', body: templates(raw('body:graphql')), variables: templates(raw('body:graphql:vars')) } : blocks.has('body:form-urlencoded') ? { bodyType: 'form', body: textOf(Object.fromEntries(rows('body:form-urlencoded'))) } : blocks.has('body:multipart-form') ? { bodyType: 'multipart', body: textOf(Object.fromEntries(rows('body:multipart-form'))) } : blocks.has('body:text') || blocks.has('body:xml') ? { bodyType: 'text', body: templates(raw(blocks.has('body:text') ? 'body:text' : 'body:xml')) } : { bodyType: 'none' };
  const auth = blocks.has('auth:bearer') ? { type: 'bearer', token: Object.fromEntries(rows('auth:bearer')).token || '' } : blocks.has('auth:basic') ? { type: 'basic', user: Object.fromEntries(rows('auth:basic')).username || '', pass: Object.fromEntries(rows('auth:basic')).password || '' } : blocks.has('auth:apikey') ? (({ key, value, placement }) => ({ type: 'apikey', name: key || 'X-Api-Key', token: value || '', in: placement === 'queryparams' ? 'query' : 'header' }))(Object.fromEntries(rows('auth:apikey'))) : null;
  const inPath = new Map(rows('params:path'));
  const address = url.replace(/\/:([A-Za-z_][\w-]*)/g, (all, name) => (inPath.has(name) ? `/${inPath.get(name)}` : all));
  const steps = plan.step({ type: 'request', name: meta.name, method: method.toUpperCase(), url: address, headers: Object.fromEntries(rows('headers')), ...body, auth }, { before: blocks.get('script:pre-request'), after: `${blocks.get('script:post-response') || ''}\n${blocks.get('tests') || ''}` });
  const main = steps.find((step) => step.type === 'request');
  // assert { res.status: eq 200 }
  const OPS = { eq: 'equals', neq: 'not_equal', gt: '>', gte: '>=', lt: '<', lte: '<=', in: 'in', contains: 'contains', notContains: 'not_contains', matches: 'regex', length: 'length', isDefined: 'exists', isUndefined: 'not_exists', isEmpty: 'empty' };
  for (const [left, right] of rows('assert')) {
    const [word, ...rest] = right.split(' ');
    const from = left === 'res.status' ? { on: 'status', path: '' } : left === 'res.responseTime' ? { on: 'time', path: '' } : /^res\.body/.test(left) ? { on: 'body', path: left.slice(9) } : /^res\.headers\./.test(left) ? { on: 'header', path: left.slice(12) } : null;
    if (from && OPS[word]) (main.checks ||= []).push({ ...from, op: OPS[word], ...(/exists|empty/.test(OPS[word]) ? {} : { value: rest.join(' ') }) }); else plan.unread++;
  }
  for (const [name, value] of rows('vars:post-response')) { if (/^res\.body/.test(value)) (main.save ||= []).push({ name: variableName(name), on: 'body', path: value.slice(9) }); else plan.unread++; }
  plan.test(meta.name, steps);
  return plan.finish('The file has no request');
}

// ---- HAR: what a browser did, in order ----
// The body by what it is, not by what it says it is: private values may be in any.
function recordedBody(post, plan) {
  const type = String(post.mimeType || '');
  const text = post.text || '';
  const form = (bodyType, list) => fields(bodyType, withoutPrivate(pairs(list, 'name'), plan.fill));
  if (/multipart/.test(type)) {
    let list = post.params && post.params.length ? post.params.map((p) => ({ ...p, ...(p.fileName ? { type: 'file' } : {}) })) : null;
    if (!list) {
      const [, boundary] = /boundary="?([^";,\s]+)/i.exec(type) || /^--(\S+)/.exec(text) || [];
      list = boundary ? text.split(`--${boundary}`).flatMap((part) => { const at = part.search(/\r?\n\r?\n/); const [, name] = /[\s;]name="([^"]*)"/i.exec(part.slice(0, at)) || []; const [, fileName] = /filename="([^"]*)"/i.exec(part.slice(0, at)) || []; return at < 0 || !name ? [] : [fileName === undefined ? { name, value: part.slice(at).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '') } : { name, fileName, type: 'file' }]; }) : [];
    }
    if (hasFile(list)) plan.files++;
    if (!list.length && text) plan.unseen++;
    return form('multipart', list);
  }
  if (!text && post.params && post.params.length) return form('form', post.params);
  if (!text) return { bodyType: 'none' };
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object') { const found = new Set(); const open = withoutPrivate(value, found); for (const name of found) plan.fill.add(name); return { bodyType: 'json', body: found.size ? JSON.stringify(open, null, 2) : text }; }
  } catch { /* no JSON */ }
  if (/urlencoded/.test(type) || (!/json|xml|html/.test(type) && /^[\w.%[\]-]+=[^&\s]*(&[\w.%[\]-]+=[^&\s]*)*$/.test(text))) return form('form', post.params && post.params.length ? post.params : [...new URLSearchParams(text)].map(([name, value]) => ({ name, value })));
  // Whatever else it is, what looks like a credential inside is taken out.
  const { steps: [{ body }] } = hideCredentials({ steps: [{ body: text }] }, (path) => { const name = variableName(path.at(-1)); plan.fill.add(name); return `{{${name}}}`; });
  if (body === text) plan.unseen++;
  return { bodyType: 'text', body };
}
function har(doc, { split }) {
  const plan = new Plan('Recorded in the browser');
  const groups = new Map();
  let skipped = 0;
  for (const { request, response } of (doc.log.entries || []).slice(0, 5000)) {
    if (!request || !response) continue;
    const type = String(response.content && response.content.mimeType || '');
    let url;
    try { url = new URL(request.url); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || request.method === 'OPTIONS' || /^(image|font|text\/css|text\/javascript|application\/javascript|application\/x-javascript|video|audio)/.test(type) || /\.(js|css|png|jpe?g|gif|svg|woff2?|ico|map)$/i.test(url.pathname)) { skipped++; continue; }
    const post = request.postData || {};
    // An answer from the cache of the browser says nothing about the server.
    if (response.status === 304) { skipped++; continue; }
    const headers = headerMap((request.headers || []).filter((h) => !/^(origin|referer|accept-language|dnt|priority|upgrade-insecure-requests|if-.*|pragma)$/i.test(h.name) && !isPrivate(h.name)), 'name');
    const search = [...url.searchParams].map(([name, value]) => `${encodeURIComponent(name)}=${isPrivate(name) ? withoutPrivate(value, plan.fill, name) : encodeURIComponent(value)}`).join('&');
    const body = recordedBody(post, plan);
    const checks = [{ on: 'status', op: 'equals', value: response.status }];
    if (/json/.test(type)) checks.push({ on: 'header', path: 'content-type', op: 'contains', value: 'json' });
    const steps = [{ type: 'request', name: `${request.method} ${url.pathname}`, method: request.method, url: `{{baseUrl}}${url.pathname}${search ? `?${search}` : ''}`, headers, ...(body.bodyType === 'multipart' ? { headers: Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'content-type')) } : {}), ...body, ...(['GET', 'HEAD'].includes(request.method) ? { bodyType: 'none', body: '' } : {}), ...(response.status >= 300 && response.status < 400 ? { followRedirects: false } : {}), checks }];
    if (response.status < 100) continue;
    groups.set(url.origin, [...(groups.get(url.origin) || []), steps]);
  }
  for (const [origin, items] of groups) {
    const { host } = new URL(origin);
    const before = plan.tests.length;
    plan.group(`Calls to ${host}`, items, split);
    for (const test of plan.tests.slice(before)) test.variables = { baseUrl: origin, ...Object.fromEntries([...plan.fill].filter((name) => JSON.stringify(test.steps).includes(`{{${name}}}`)).map((name) => [name, ''])) };
  }
  if (skipped) plan.warnings.push(`${skipped} images, scripts and similar were left out`);
  if (plan.tests.length) plan.warnings.push('Cookies and credentials of the recording were left out. Add a step that signs in where one is needed.');
  return plan.finish('The file has no API calls');
}

// ---- OpenAPI: does every operation answer as described? ----
function openApi(doc, { split }) {
  const { operations, resolve, base } = openApiOperations(doc);
  const plan = new Plan(doc.info && doc.info.title);
  const byTag = new Map();
  for (const { method, path, operation, parameters } of operations) {
    const wanted = Object.keys(operation.responses || {}).filter((code) => /^2\d\d$/.test(code)).sort()[0];
    const response = wanted ? resolve(operation.responses[wanted]) : null;
    const example = (p) => { const value = p.example ?? (p.schema ? exampleFor(p.schema, resolve) : p.default ?? 'example'); return isObject(value) || Array.isArray(value) ? JSON.stringify(value) : String(value ?? ''); };
    const inside = (where) => parameters.filter((p) => p.in === where && (where === 'path' || p.required));
    let url = path;
    for (const p of inside('path')) url = url.replace(`{${p.name}}`, encodeURIComponent(example(p)));
    const content = operation.requestBody ? (resolve(operation.requestBody) || {}).content || {} : {};
    const [type, media] = Object.entries(content).find(([name]) => /json/i.test(name)) || Object.entries(content)[0] || [];
    const old = parameters.find((p) => p.in === 'body');
    const sample = media ? media.example ?? (media.examples ? (resolve(Object.values(media.examples)[0]) || {}).value : undefined) ?? (media.schema ? exampleFor(media.schema, resolve) : undefined) : old && old.schema ? exampleFor(old.schema, resolve) : undefined;
    const answers = response && (response.content ? (Object.entries(response.content).find(([name]) => /json/i.test(name)) || [])[1] : response.schema ? { schema: response.schema } : null);
    const schema = answers && answers.schema ? inlined(answers.schema, resolve) : null;
    const auth = signIn(doc, operation, resolve);
    for (const name of auth.names) plan.fill.add(name);
    const step = {
      type: 'request', name: String(operation.summary || operation.operationId || `${method} ${path}`).slice(0, 200), method, url: `{{baseUrl}}${url}`, headers: Object.fromEntries(inside('header').map((p) => [p.name, example(p)])), query: Object.fromEntries(inside('query').map((p) => [p.name, example(p)])),
      ...(sample === undefined ? { bodyType: 'none' } : /urlencoded/.test(type || '') ? { bodyType: 'form', body: textOf(sample) } : /multipart/.test(type || '') ? { bodyType: 'multipart', body: textOf(sample) } : { bodyType: 'json', body: textOf(sample) }),
      ...(auth.auth ? { auth: auth.auth } : {}),
      checks: [wanted ? { on: 'status', op: 'equals', value: Number(wanted) } : { on: 'status', op: '<', value: 400 }, ...(schema ? [{ on: 'body', path: '', op: 'schema', value: schema }] : [])],
    };
    const tag = String((operation.tags || [])[0] || 'All operations');
    byTag.set(tag, [...(byTag.get(tag) || []), [step]]);
  }
  for (const [tag, items] of byTag) {
    const before = plan.tests.length;
    plan.group(tag, items, split);
    for (const test of plan.tests.slice(before)) { test.variables = { baseUrl: base || 'http://localhost:3000', ...Object.fromEntries(['token', 'user', 'password', 'apiKey'].filter((name) => plan.fill.has(name) && JSON.stringify(test.steps).includes(`{{${name}}}`)).map((name) => [name, ''])) }; for (const step of test.steps) step.continueOnFailure = true; }
  }
  if (plan.tests.length) plan.warnings.push('Ids and other values are made-up examples. Replace them with ones that exist, or with values saved from earlier steps.');
  return plan.finish('The document has no operations');
}
// The first way to sign in that is described, with variables for what is private.
function signIn(doc, operation, resolve) {
  const [first] = operation.security || doc.security || [];
  const [name] = Object.keys(first || {});
  const scheme = name && resolve(((doc.components || {}).securitySchemes || doc.securityDefinitions || {})[name]);
  if (!scheme) return { names: [] };
  if (scheme.type === 'apiKey') return scheme.in === 'cookie' ? { names: [] } : { auth: { type: 'apikey', name: scheme.name, in: scheme.in === 'query' ? 'query' : 'header', token: '{{apiKey}}' }, names: ['apiKey'] };
  if (scheme.type === 'basic' || (scheme.type === 'http' && /^basic$/i.test(scheme.scheme))) return { auth: { type: 'basic', user: '{{user}}', pass: '{{password}}' }, names: ['user', 'password'] };
  return { auth: { type: 'bearer', token: '{{token}}' }, names: ['token'] };
}
// A schema that stands on its own. One that contains itself is left open there.
function inlined(schema, resolve, path = [], budget = { left: 3000 }) {
  const real = resolve(schema);
  if (!real || typeof real !== 'object') return real ?? {};
  if (path.includes(real) || budget.left-- <= 0 || path.length > 40) return {};
  const inner = [...path, real];
  const walk = (value) => inlined(value, resolve, inner, budget);
  const out = {};
  for (const [key, value] of Object.entries(real)) {
    if (['example', 'examples', 'xml', 'externalDocs', 'discriminator', 'deprecated', 'nullable', 'readOnly', 'writeOnly', '$defs'].includes(key)) continue;
    if (key === 'properties' || key === 'patternProperties') out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, walk(child)]));
    else if (['allOf', 'anyOf', 'oneOf'].includes(key)) out[key] = value.map(walk);
    else if (['items', 'additionalProperties', 'not'].includes(key) && isObject(value)) out[key] = walk(value);
    else if (key === 'exclusiveMinimum' && typeof value === 'boolean') { if (value) { out.exclusiveMinimum = real.minimum; delete out.minimum; } } else if (key === 'exclusiveMaximum' && typeof value === 'boolean') { if (value) { out.exclusiveMaximum = real.maximum; delete out.maximum; } } else out[key] = value;
  }
  if (real.nullable) { const { ...rest } = out; return { anyOf: [rest, { type: 'null' }] }; }
  return out;
}

// ---- curl commands and .http files ----
function curl(text) {
  const plan = new Plan('curl');
  const commands = text.replace(/\\\r?\n/g, ' ').split(/\r?\n(?=\s*curl\s)/).map((part) => part.trim()).filter((part) => /^curl\s/.test(part));
  const steps = commands.map((command) => {
    const { method, url, headers, body, form, file } = parseCurl(command);
    if (file || (form && Object.values(form).some((value) => isObject(value)))) plan.files++;
    const type = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type');
    const { host, pathname } = new URL(url);
    return { type: 'request', name: `${method} ${pathname}`, method, url: templates(url), headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !SKIP_HEADER.test(name))), ...(form ? { bodyType: 'multipart', body: textOf(form) } : body ? { bodyType: type && /json/i.test(type[1]) ? 'json' : 'text', body } : { bodyType: 'none' }), host };
  });
  plan.name = steps.length ? steps[0].host : 'curl';
  plan.suite = '';
  plan.test(steps.length === 1 ? steps[0].name : `Calls to ${plan.name}`, steps.map(({ host: _host, ...step }) => step));
  return plan.finish('There is no curl command');
}
function httpFile(text) {
  const plan = new Plan('Requests', '');
  const variables = [];
  const steps = [];
  for (const [i, block] of text.replace(/\r\n/g, '\n').split(/^###/m).entries()) {
    const lines = block.split('\n');
    let name = i ? lines.shift().trim() : ''; // what stands before the first "###" has no title
    const handlers = [];
    while (lines.length && !/^\s*(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|QUERY)\s+\S|[A-Z]{3,12}\s+(?:https?:|\/|\{\{)|https?:\/\/|\{\{)/.test(lines[0])) {
      const line = lines.shift().trim();
      const variable = /^@([\w.-]+)\s*=\s*(.*)$/.exec(line);
      const title = /^(?:#|\/\/)\s*@name\s+(.+)$/.exec(line);
      if (variable) variables.push({ name: variable[1], value: templates(variable[2]) });
      if (title) [, name] = title;
    }
    if (!lines.length) continue;
    const [, method = 'GET', url] = /^\s*(?:([A-Z]+)\s+)?(\S.*?)(?:\s+HTTP\/[\d.]+)?\s*$/.exec(lines.shift()) || [];
    if (!url) continue;
    if (!METHODS.includes(method)) { plan.others++; continue; }
    let address = url;
    while (lines.length && /^\s+[?&]/.test(lines[0])) address += lines.shift().trim();
    const headers = {};
    while (lines.length && lines[0].trim()) { const line = lines.shift(); const at = line.indexOf(':'); if (at > 0 && !/^\s*(#|\/\/)/.test(line)) headers[line.slice(0, at).trim()] = templates(line.slice(at + 1).trim()); }
    const host = Object.entries(headers).find(([key]) => key.toLowerCase() === 'host');
    if (address.startsWith('/') && host) address = `http://${host[1]}${address}`;
    else if (!/^(https?:|\/|\{\{)/i.test(address)) address = `http://${address}`;
    let body = lines.join('\n').replace(/^>\s*\{%([\s\S]*?)%\}/gm, (_all, script) => { handlers.push(script); return ''; }).trim();
    if (/^<\s/.test(body)) { plan.warnings.push(`"${name || address}" reads its body from a file, which was left out`); body = ''; }
    const type = Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type');
    // client.test("…", () => client.assert(response.status === 200)) of JetBrains
    const script = handlers.join('\n').replace(/client\.assert\(\s*([^,\n]+?)\s*===?\s*([^,)\n]+)(?:,[^\n]*)?\)\s*;?/g, 'expect($1).to.equal($2);').replace(/client\.global\.set/g, 'pm.globals.set').replace(/client\.test/g, 'pm.test');
    steps.push(plan.step({ type: 'request', name: name || `${method} ${address.replace(/^(https?:\/\/[^/]+|\{\{[^}]+\}\})/, '') || '/'}`, method, url: templates(address), headers: Object.fromEntries(Object.entries(headers).filter(([key]) => !SKIP_HEADER.test(key))), ...(body ? { bodyType: (type && /json/i.test(type[1])) || (!type && /^[[{]/.test(body)) ? 'json' : 'text', body: templates(body) } : { bodyType: 'none' }) }, { after: script }));
  }
  plan.group(steps.length === 1 ? steps[0].find((s) => s.type === 'request').name : 'Requests', steps, 'folder');
  for (const test of plan.tests) test.variables = Object.fromEntries(variables.map((v) => [variableName(v.name), v.value]));
  return plan.finish('The file has no requests');
}

const KINDS = { postman: 'Postman collection', 'postman-environment': 'Postman environment', insomnia: 'Insomnia', hoppscotch: 'Hoppscotch collection', bruno: 'Bruno request', har: 'HAR recording', openapi: 'OpenAPI', curl: 'curl', http: '.http file', sidegate: 'Sidegate test' };
function detect(text) {
  if (/^\s*(?:#[^\n]*\n\s*)*curl\s/.test(text)) return ['curl', text];
  if (/^(meta|get|post|put|patch|delete|vars)\s*\{\r?\n/m.test(text) && !/^\s*[[{]/.test(text)) return ['bruno', text];
  if (/^\s*(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S/m.test(text) && !/^\s*[[{]/.test(text) && !/^(\s*#[^\n]*\n)*\s*(openapi|swagger|sidegate|name|type|steps|tests)\s*:/.test(text)) return ['http', text];
  const doc = parseDocument(text);
  if (doc.openapi || doc.swagger) return ['openapi', doc];
  if (doc.log && Array.isArray(doc.log.entries)) return ['har', doc];
  if (doc.info && doc.item) return ['postman', doc];
  if (doc.collection && doc.collection.item) return ['postman', doc.collection];
  if (Array.isArray(doc.values) && (doc._postman_variable_scope || doc.name)) return ['postman-environment', doc];
  if (Array.isArray(doc.resources) || /insomnia/.test(String(doc.type || '')) || /insomnia/.test(String(doc._type || ''))) return ['insomnia', doc];
  if ([].concat(doc).every((item) => item && (item.requests || item.folders))) return ['hoppscotch', doc];
  if (doc.tests || doc.steps || (Array.isArray(doc) && doc.every((item) => item && item.steps))) return ['sidegate', doc];
  throw new ImportError('Not recognised. Use a Postman, Insomnia, Hoppscotch, Bruno, OpenAPI or HAR file, a .http file or curl commands.');
}

// One bad check or request does not cost the rest: it is taken out and told.
function repaired(raw, lost) {
  let test = raw;
  for (let round = 0; round < 4; round++) {
    const { value, problems } = normalize(test);
    if (!problems) return { value: value.steps.length || !(raw.steps || []).length ? value : null, problem: lost.at(-1) };
    const [[where, message]] = Object.entries(problems);
    const bad = new Map();
    for (const [path, text] of Object.entries(problems)) {
      const [, list, at, part, index] = /^(steps|cleanup)\.(\d+)(?:\.(checks|save)\.(\d+))?/.exec(path) || [];
      if (!list) return { value: null, problem: `${where}: ${message}` };
      const step = (bad.get(`${list}.${at}`) || bad.set(`${list}.${at}`, { list, at: Number(at), whole: false, checks: new Set(), save: new Set() }).get(`${list}.${at}`));
      if (part) step[part].add(Number(index)); else step.whole = true;
      const source = test[list][at] || {};
      lost.push(`${String(source.name || source.type || `step ${Number(at) + 1}`).slice(0, 60)}: ${text}`);
    }
    test = { ...test };
    for (const list of ['steps', 'cleanup']) {
      if (!Array.isArray(test[list])) continue;
      test[list] = test[list].flatMap((step, i) => { const found = bad.get(`${list}.${i}`); if (!found) return [step]; if (found.whole) return []; return [{ ...step, ...(Array.isArray(step.checks) ? { checks: step.checks.filter((_c, n) => !found.checks.has(n)) } : {}), ...(Array.isArray(step.save) ? { save: step.save.filter((_c, n) => !found.save.has(n)) } : {}) }]; });
    }
  }
  return { value: null, problem: 'it could not be read' };
}

// → { kind, label, name, tests: [definition], environments, warnings }
export function planTests(text, { suite, split = 'folder' } = {}) {
  if (!String(text || '').trim()) throw new ImportError('Nothing to import');
  const [kind, doc] = detect(String(text).replace(/^\ufeff/, ''));
  let plan;
  try {
    if (kind === 'sidegate') {
      plan = new Plan('Sidegate', '');
      plan.tests = Array.isArray(doc) ? doc : doc.steps ? [doc] : doc.tests;
      plan.environments = (Array.isArray(doc.environments) ? doc.environments : []).map(readEnvironment);
    } else plan = { postman, 'postman-environment': postmanEnvironment, insomnia, hoppscotch, bruno, har, openapi: openApi, curl, http: httpFile }[kind](doc, { split });
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError(`The document does not have the expected structure: ${error.message}`, { cause: error });
  }
  // Every test goes through the same check as one written by hand, and one that
  // does not pass is reported instead of stopping the rest.
  const tests = [];
  const names = new Set();
  const lost = [];
  for (const raw of plan.tests) {
    const { value, problem } = repaired({ ...raw, ...(suite ? { suite } : {}) }, lost);
    if (!value) { plan.warnings.push(`"${String(raw && raw.name || 'A test').slice(0, 100)}" was left out: ${problem}`); continue; }
    let { name } = value;
    for (let n = 2; names.has(name); n++) name = `${value.name} (${n})`;
    names.add(name);
    tests.push({ ...value, name });
  }
  if (lost.length) plan.warnings.push(`${lost.length} ${lost.length === 1 ? 'part does' : 'parts do'} not fit here and ${lost.length === 1 ? 'was' : 'were'} left out: ${lost.slice(0, 5).join('; ')}${lost.length > 5 ? '…' : ''}`);
  if (!tests.length && !plan.environments.length) throw new ImportError(plan.warnings.at(-1) || 'Nothing to import');
  return { kind, label: KINDS[kind], name: plan.name, tests, environments: plan.environments, warnings: plan.warnings };
}

// { name, variables: { a: 1 }, secrets: { b: … } } or the long form
export function readEnvironment(env) {
  const list = (values, secret) => Object.entries(isObject(values) ? values : {}).map(([name, value]) => ({ name, value, ...(secret ? { secret: true } : {}) }));
  return { name: String(env.name || 'Environment'), variables: [...(Array.isArray(env.variables) ? env.variables : list(env.variables)), ...list(env.secrets, true)] };
}
