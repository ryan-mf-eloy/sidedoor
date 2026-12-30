// The template language used everywhere: responses, webhook answers, callbacks
// and realtime messages. Values and a fixed set of functions only; nothing a
// person writes is ever run as code.
//
//   {{request.body.customer.id}}   {{params.id}}   {{state.total}}
//   {{now}}  {{now "+1d"}}  {{randomInt 1 100}}  {{oneOf "a" "b"}}  {{fake.cpf}}
//   {{request.query.page | default 1}}   {{request.body | hash}}
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { fake } from './fake.js';

export class TemplateError extends Error {
  constructor(message) { super(message); this.name = 'TemplateError'; }
}

const TOKEN = /\{\{([^{}]{1,2000})\}\}/g;
const own = (value, key) => value != null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key);

function lookup(value, path) {
  let current = value;
  for (const part of path) {
    if (!own(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
function moment(format, offset) {
  let at = Date.now();
  if (offset) {
    const parts = [...String(offset).matchAll(/([+-]?)(\d+)([smhd])/g)];
    if (!parts.length) throw new TemplateError(`"${offset}" is not a time offset. Use for example "+1d" or "-30m"`);
    for (const [, sign, amount, unit] of parts) at += (sign === '-' ? -1 : 1) * Number(amount) * UNITS[unit];
  }
  if (format === 'unix') return Math.floor(at / 1000);
  if (format === 'ms') return at;
  const iso = new Date(at).toISOString();
  return format === 'date' ? iso.slice(0, 10) : iso;
}

const asText = (value) => (value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value));
const FUNCTIONS = {
  randomUuid: () => randomUUID(),
  uuid: () => randomUUID(),
  randomInt: ([min = 0, max = 1_000_000]) => { if (!(Number(max) >= Number(min))) throw new TemplateError('randomInt needs a minimum and a maximum'); return randomInt(Math.ceil(Number(min)), Math.floor(Number(max)) + 1); },
  oneOf: (options) => { if (!options.length) throw new TemplateError('oneOf needs at least one value'); return options[randomInt(options.length)]; },
  now: ([offset]) => moment('iso', offset),
  // A remembered value whose name is put together from parts.
  stateOf: (parts, context) => { const key = parts.map(asText).join(''); return own(context.state, key) ? context.state[key] : undefined; },
  'now.unix': ([offset]) => moment('unix', offset),
  'now.ms': ([offset]) => moment('ms', offset),
  'now.date': ([offset]) => moment('date', offset),
  // Names from before this language existed.
  pendingPaymentId: () => `pending-${randomUUID()}`,
  paidPaymentId: () => `paid-${randomUUID()}`,
  refundedPaymentId: () => `refunded-${randomUUID()}`,
  deniedPaymentId: () => `denied-${randomUUID()}`,
};
const FILTERS = {
  default: (value, [fallback]) => (value === undefined || value === null || value === '' ? fallback : value),
  json: (value) => JSON.stringify(value === undefined ? null : value),
  upper: (value) => asText(value).toUpperCase(),
  lower: (value) => asText(value).toLowerCase(),
  base64: (value) => Buffer.from(asText(value)).toString('base64'),
  hash: (value, [algorithm = 'sha256']) => { if (!['sha1', 'sha256', 'sha512', 'md5'].includes(algorithm)) throw new TemplateError(`Unknown hash "${algorithm}"`); return createHash(algorithm).update(asText(value)).digest('hex'); },
  number: (value) => { const n = value && typeof value === 'object' ? NaN : Number(value); if (!Number.isFinite(n)) throw new TemplateError(`"${asText(value)}" is not a number`); return n; },
  string: asText,
  // Marks a value that replaces the quotes around it: "{{request.body.items | raw}}".
  raw: (value) => value,
  get: (value, [path = '']) => lookup(value, String(path).split('.')),
  slice: (value, [from = 0, to]) => asText(value).slice(Number(from), to === undefined ? undefined : Number(to)),
  length: (value) => (value == null ? 0 : value.length ?? Object.keys(value).length),
};

function words(text) {
  const out = [];
  for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\|)|([^\s|"']+)/g)) {
    if (match[1] !== undefined || match[2] !== undefined) out.push({ literal: (match[1] ?? match[2]).replace(/\\(.)/g, '$1') });
    else if (match[3]) out.push({ pipe: true });
    else out.push({ word: match[4] });
  }
  return out;
}
const argument = (token, context) => {
  if ('literal' in token) return token.literal;
  if (/^-?\d+(\.\d+)?$/.test(token.word)) return Number(token.word);
  if (token.word === 'true' || token.word === 'false') return token.word === 'true';
  if (token.word === 'null') return null;
  return variable(token.word, context);
};

function variable(name, context) {
  if (name === '$pathPaymentId') { const m = /^\/1\/sales\/([^/?]+)/.exec(String(context.request && context.request.subpath || '')); return m ? m[1] : ''; }
  if (name.startsWith('$body.')) return lookup(context.request && context.request.bodyJson, name.slice(6).split('.'));
  if (name.startsWith('fake.')) return fake(name.slice(5));
  const [root, section, ...rest] = name.split('.');
  if (root === 'params' || root === 'state' || root === 'message' || root === 'variables') {
    if (section === undefined) return context[root];
    return own(context[root], [section, ...rest].join('.')) ? context[root][[section, ...rest].join('.')] : lookup(context[root], [section, ...rest]);
  }
  if (root === 'counter' && section === undefined) return context.counter;
  if (context.find && root !== 'request' && root !== 'response') return context.find(name);
  if (root !== 'request' && root !== 'response') throw new TemplateError(`Unknown template variable "${name}"`);
  const data = context[root] || {};
  if (section === 'body') return rest.length ? lookup(data.bodyJson, rest) : data.body;
  if (section === 'headers') return rest.length ? data.headers && data.headers[rest.join('.').toLowerCase()] : undefined;
  if (section === 'query') return rest.length ? (own(data.query, rest.join('.')) ? data.query[rest.join('.')] : lookup(data.query, rest)) : data.query;
  if (section === 'params') return lookup(context.params, rest);
  return section && !rest.length ? lookup(data, [section]) : undefined;
}

export function evaluate(expression, context) {
  const tokens = words(expression.trim());
  const groups = [[]];
  for (const token of tokens) { if (token.pipe) groups.push([]); else groups.at(-1).push(token); }
  const [head, ...args] = groups.shift();
  if (!head) throw new TemplateError('Empty template expression');
  let value;
  if ('literal' in head) value = head.literal;
  // Where variables have names of their own (tests), they come before functions.
  else if (context.find && !args.length && context.find(head.word) !== undefined) value = context.find(head.word);
  else if (Object.hasOwn(FUNCTIONS, head.word)) value = FUNCTIONS[head.word](args.map((a) => argument(a, context)), context);
  else {
    if (args.length) throw new TemplateError(`Unknown function "${head.word}"`);
    value = argument(head, context);
  }
  for (const [filter, ...options] of groups) {
    if (!filter || !Object.hasOwn(FILTERS, filter.word || '')) throw new TemplateError(`Unknown filter "${filter ? filter.word || filter.literal : ''}"`);
    value = FILTERS[filter.word](value, options.map((o) => argument(o, context)));
  }
  return value;
}

// The value of a text that is nothing but one expression, or its rendering.
const parsedBody = (expression, context) => { const m = /^\s*(request|response)\.body\s*$/.exec(expression); const part = m && context[m[1]]; return part && part.bodyJson !== undefined ? { json: part.bodyJson, text: part.body } : null; };
export function renderValue(value, context) {
  if (typeof value === 'string') {
    const whole = /^\{\{([^{}]+)\}\}$/.exec(value);
    if (!whole) return render(value, context);
    const body = parsedBody(whole[1], context);
    return body ? body.json : evaluate(whole[1], context);
  }
  if (Array.isArray(value)) return value.map((item) => renderValue(item, context));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renderValue(item, context) ?? null]));
  return value;
}

// Is `index` inside a JSON string of `source`? Tokens themselves are skipped.
function* stringState(source) {
  let inside = false;
  let i = 0;
  while (true) {
    const target = yield inside;
    for (; i < target; i++) {
      if (source[i] === '\\' && inside) i++;
      else if (source[i] === '"') inside = !inside;
    }
  }
}

// json: keep the result valid JSON. Text placed inside quotes is escaped, and a
// value outside quotes keeps its type.
// strict: a missing value is an error (callbacks); otherwise it renders empty and
// is reported in `warnings` (responses).
// open: other braces are part of the text (GraphQL, templates of the reader).
export function render(template, context, { json = false, strict = false, open = false, warnings = [] } = {}) {
  let source = template == null ? '' : String(template);
  if (!source.includes('{{')) return source;
  if (json) source = source.replace(/"\{\{([^{}]*\|\s*(?:number|raw)\s*)\}\}"/g, (_all, inner) => `{{${inner.replace(/\\"/g, '"')}}}`);
  const state = json ? stringState(source) : null;
  if (state) state.next();
  const out = source.replace(TOKEN, (whole, expression, offset) => {
    let quoted = false;
    if (state) quoted = state.next(offset).value;
    let value;
    // Inside a JSON string the arguments arrive with their quotes escaped.
    try { value = evaluate(quoted ? expression.replace(/\\"/g, '"') : expression, context); }
    catch (error) {
      if (strict || !(error instanceof TemplateError)) throw error;
      warnings.push(error.message);
      return whole;
    }
    if (value === undefined) {
      if (strict) throw new TemplateError(context.find ? `"${expression.trim()}" has no value` : `Unknown template variable "${expression.trim()}"`);
      warnings.push(`{{${expression.trim()}}} has no value in this request`);
    }
    if (!json) return asText(value);
    if (!quoted) { const body = parsedBody(expression, context); if (body) return body.text; }
    if (quoted) return JSON.stringify(asText(value)).slice(1, -1);
    // Written without quotes, a number from the address is meant as a number.
    if (typeof value === 'string' && /^\s*(params|request\.(query|params|headers))\.[\w-]+\s*$/.test(expression) && /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(value)) return value;
    if (typeof value === 'string' && context.isNumber && context.isNumber(value)) return value;
    return value === undefined ? 'null' : JSON.stringify(value);
  });
  // Compact JSON ends nested objects with the same braces.
  if (strict && !open && (json ? /\{\{/ : /\{\{|\}\}/).test(source.replace(TOKEN, ''))) throw new TemplateError('Invalid template syntax');
  return out;
}

export const isJsonType = (contentType) => /[/+]json\b/i.test(String(contentType || ''));
