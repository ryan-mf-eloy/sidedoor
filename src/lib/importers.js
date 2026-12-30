// Turns descriptions of an API into a plan of mock servers. Nothing is created
// here: the plan is shown first, then applied by config.js.
import YAML from 'yaml';
import { slugify } from './ids.js';

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const MAX_ROUTES = 500;
const DROP = /^(authorization|cookie|set-cookie|x-api-key|proxy-authorization)$/i;
const NOT_RESPONSE = /^(content-length|content-encoding|transfer-encoding|connection|date|server|keep-alive|set-cookie)$/i;

export class ImportError extends Error {}

export function parseDocument(text) {
  const source = String(text || '').trim();
  if (!source) throw new ImportError('Nothing to import');
  try { return JSON.parse(source); } catch { /* perhaps YAML */ }
  try {
    const value = YAML.parse(source, { maxAliasCount: 200 });
    if (value && typeof value === 'object') {
      // An anchor that holds itself is a circle, which nothing after this expects.
      try { JSON.stringify(value); } catch { throw new Error('a part of the document refers to itself'); }
      return value;
    }
  } catch (error) { throw new ImportError(`Not valid JSON or YAML: ${error.message.split('\n')[0]}`); }
  throw new ImportError('Not valid JSON or YAML');
}

export function detectKind(text) {
  if (/^\s*curl\s/.test(text)) return 'curl';
  const doc = parseDocument(text);
  if (doc.openapi || doc.swagger) return 'openapi';
  if (doc.log && Array.isArray(doc.log.entries)) return 'har';
  if (doc.info && doc.item) return 'postman';
  if (doc.sidegate || doc.sidedoor) return 'sidegate';
  throw new ImportError('Not recognised. Use an OpenAPI, Swagger, Postman or HAR document, a Sidegate file or a curl command.');
}

// ---- OpenAPI 3.x and Swagger 2 ----
function resolver(doc) {
  return function resolve(node, depth = 0) {
    if (!node || typeof node !== 'object' || !node.$ref) return node;
    if (depth > 20) return {};
    if (!String(node.$ref).startsWith('#/')) throw new ImportError(`External references are not supported: ${node.$ref}`);
    const target = node.$ref.slice(2).split('/').map((p) => decodeURIComponent(p).replace(/~1/g, '/').replace(/~0/g, '~')).reduce((o, k) => (o == null ? o : o[k]), doc);
    if (target === undefined) throw new ImportError(`Reference not found: ${node.$ref}`);
    return resolve(target, depth + 1);
  };
}

const FORMATS = { 'date-time': '2027-01-15T12:00:00Z', date: '2027-01-15', email: 'ana@example.com', uuid: '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90', uri: 'https://example.com', url: 'https://example.com', ipv4: '192.0.2.1', byte: 'ZXhhbXBsZQ==', password: 'example' };
function textFor(schema) {
  if (FORMATS[schema.format]) return FORMATS[schema.format];
  const min = schema.minLength || 0;
  // Simple patterns of the kind [a-zA-Z0-9]{26,35} are followed.
  const simple = /^\^?(\\d|\[[^\]]+\])\{(\d+)(?:,\d*)?\}\$?$/.exec(schema.pattern || '');
  if (simple) return (simple[1] === '\\d' || simple[1] === '[0-9]' ? '1' : 'a').repeat(Math.min(1000, Number(simple[2]) || 1));
  const base = 'example';
  return min > base.length ? base.padEnd(Math.min(min, 1000), 'x') : base.slice(0, schema.maxLength ?? base.length);
}
// `path` holds the schemas being expanded, so one that contains itself ends there;
// `budget` limits the size of one example.
export function exampleFor(input, resolve, depth = 0, path = [], budget = { left: 2000 }) {
  const schema = resolve(input) || {};
  if (path.includes(schema) || budget.left-- <= 0) return null;
  const inner = [...path, schema];
  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (depth > 8) return null;
  if (schema.allOf) return schema.allOf.map((s) => exampleFor(s, resolve, depth + 1, inner, budget)).reduce((a, b) => (b && typeof b === 'object' && !Array.isArray(b) ? { ...a, ...b } : a), schema.properties ? exampleFor({ ...schema, allOf: undefined }, resolve, depth + 1, inner, budget) : {});
  if (schema.oneOf || schema.anyOf) return exampleFor((schema.oneOf || schema.anyOf)[0], resolve, depth + 1, inner, budget);
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  if (type === 'object' || schema.properties) return Object.fromEntries(Object.entries(schema.properties || {}).filter(([, v]) => !(resolve(v) || {}).writeOnly).map(([k, v]) => [k, exampleFor(v, resolve, depth + 1, inner, budget)]));
  if (type === 'array') return [exampleFor(schema.items || {}, resolve, depth + 1, inner, budget)];
  if (type === 'integer' || type === 'number') return schema.minimum ?? (type === 'integer' ? 1 : 1.5);
  if (type === 'boolean') return true;
  return type === 'string' || !type ? textFor(schema) : null;
}

// Every operation with its parameters, for the tests made from a description.
export function openApiOperations(doc) {
  const resolve = resolver(doc);
  const operations = [];
  for (const [path, rawItem] of Object.entries(doc.paths || {})) {
    const item = resolve(rawItem) || {};
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation || operations.length >= MAX_ROUTES) continue;
      const parameters = new Map();
      for (const raw of [...(item.parameters || []), ...(operation.parameters || [])]) { const p = resolve(raw); if (p && p.name) parameters.set(`${p.in} ${p.name}`, p); }
      operations.push({ method: method.toUpperCase(), path, operation, parameters: [...parameters.values()] });
    }
  }
  let base = doc.servers && doc.servers[0] && doc.servers[0].url || (doc.host ? `${(doc.schemes || ['https'])[0]}://${doc.host}${doc.basePath || ''}` : '');
  const variables = doc.servers && doc.servers[0] && doc.servers[0].variables || {};
  base = base.replace(/\{([^}]+)\}/g, (_all, name) => (variables[name] || {}).default ?? name).replace(/\/$/, '');
  return { operations, resolve, base: /^https?:/.test(base) ? base : '' };
}

function fromOpenApi(doc) {
  const resolve = resolver(doc);
  const warnings = [];
  const routes = [];
  for (const [path, rawItem] of Object.entries(doc.paths || {})) {
    const item = resolve(rawItem) || {};
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      if (routes.length >= MAX_ROUTES) { warnings.push(`Only the first ${MAX_ROUTES} operations were read`); return finish(); }
      const scenarios = [];
      for (const [code, rawResponse] of Object.entries(operation.responses || {})) {
        const response = resolve(rawResponse) || {};
        const status = code === 'default' ? 500 : /^[1-5]XX$/i.test(code) ? Number(code[0]) * 100 : Number(code);
        if (!(status >= 200 && status <= 599)) continue;
        const content = response.content ? Object.entries(response.content) : response.schema || response.examples ? [[(operation.produces || doc.produces || ['application/json'])[0], { schema: response.schema, example: response.examples && Object.values(response.examples)[0] }]] : [];
        const [contentType, media] = content.find(([type]) => /json/i.test(type)) || content[0] || ['application/json', null];
        const named = media && media.examples ? Object.entries(media.examples).map(([name, value]) => [name, (resolve(value) || {}).value]).filter(([, value]) => value !== undefined) : [];
        const add = (name, value) => scenarios.push({ name: name.slice(0, 120), status, contentType: contentType.split(';')[0], body: value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2) });
        const label = `${status}${response.description ? ` ${String(response.description).split('\n')[0].slice(0, 80)}` : ''}`;
        if (media && media.example !== undefined) add(label, media.example);
        else if (named.length) for (const [name, value] of named.slice(0, 10)) add(named.length > 1 ? `${status} ${name}` : label, value);
        else add(label, media && media.schema ? exampleFor(media.schema, resolve) : undefined);
      }
      scenarios.sort((a, b) => a.status - b.status);
      if (!scenarios.length) scenarios.push({ name: '200', status: 200, contentType: 'application/json', body: '{}' });
      routes.push({ name: String(operation.summary || operation.operationId || '').slice(0, 120), methods: [method.toUpperCase()], path: path.replace(/\{([^}]+)\}/g, (_all, name) => `{${name.replace(/[^\w-]/g, '_')}}`), scenarios });
    }
  }
  return finish();
  function finish() {
    if (!routes.length) throw new ImportError('The document has no operations');
    return { name: String(doc.info && doc.info.title || 'Imported API').slice(0, 120), routes, warnings };
  }
}

// ---- Postman 2.x ----
function fromPostman(doc) {
  const warnings = [];
  const routes = new Map();
  const variables = Object.fromEntries((doc.variable || []).map((v) => [v.key, v.value]));
  const visit = (items) => {
    for (const item of items || []) {
      if (item.item) { visit(item.item); continue; }
      const request = item.request;
      if (!request || routes.size >= MAX_ROUTES) continue;
      const url = typeof request.url === 'string' ? { raw: request.url } : request.url || {};
      const segments = Array.isArray(url.path) ? url.path : String(url.raw || '').replace(/^(\{\{[^}]+\}\}|https?:\/\/[^/]+)/, '').split('?')[0].split('/').filter(Boolean);
      const path = `/${segments.map((s) => (typeof s === 'object' ? s.value : s)).map((s) => { const v = /^\{\{(.+)\}\}$/.exec(s); return v ? variables[v[1]] || `:${v[1].replace(/[^\w-]/g, '_')}` : s; }).join('/')}`;
      const method = String(request.method || 'GET').toUpperCase();
      const scenarios = (item.response || []).map((r) => ({ name: String(r.name || r.code).slice(0, 120), status: r.code || 200, contentType: headerValue(r.header, 'content-type') || 'application/json', body: r.body || '' }));
      const key = `${method} ${path}`;
      if (routes.has(key)) routes.get(key).scenarios.push(...scenarios);
      else routes.set(key, { name: String(item.name || '').slice(0, 120), methods: [method], path, scenarios });
    }
  };
  visit(doc.item);
  if (!routes.size) throw new ImportError('The collection has no requests');
  const list = [...routes.values()];
  const empty = list.filter((r) => !r.scenarios.length);
  if (empty.length) warnings.push(`${empty.length} requests have no saved example and answer with an empty object`);
  for (const route of empty) route.scenarios.push({ name: '200', status: 200, contentType: 'application/json', body: '{}' });
  return { name: String(doc.info.name || 'Imported collection').slice(0, 120), routes: list, warnings };
}
function headerValue(list, name) { const h = (list || []).find((x) => String(x.key || x.name).toLowerCase() === name); return h ? String(h.value).split(';')[0] : null; }

// ---- HAR: what a browser really received ----
function fromHar(doc) {
  const routes = new Map();
  const hosts = new Set();
  for (const { request, response } of doc.log.entries.slice(0, 5000)) {
    if (!request || !response || response.status < 200) continue;
    const type = String(response.content && response.content.mimeType || '').split(';')[0];
    if (/^(image|font|text\/css|text\/javascript|application\/javascript|video|audio)/.test(type)) continue;
    let url;
    try { url = new URL(request.url); } catch { continue; }
    hosts.add(url.host);
    const key = `${request.method} ${url.pathname}`;
    if (!routes.has(key)) { if (routes.size >= MAX_ROUTES) continue; routes.set(key, { name: '', methods: [request.method], path: url.pathname, scenarios: [] }); }
    const encoded = response.content && response.content.encoding === 'base64';
    const body = response.content && response.content.text ? (encoded ? Buffer.from(response.content.text, 'base64').toString('utf8') : response.content.text) : '';
    const { scenarios } = routes.get(key);
    if (!scenarios.some((s) => s.status === response.status && s.body === body) && scenarios.length < 20) {
      scenarios.push({ name: `${response.status} #${scenarios.length + 1}`, status: response.status, contentType: type || 'application/json', body, headers: Object.fromEntries((response.headers || []).filter((h) => !NOT_RESPONSE.test(h.name) && !DROP.test(h.name)).map((h) => [h.name, h.value])) });
    }
  }
  if (!routes.size) throw new ImportError('The file has no API calls');
  return { name: [...hosts][0] || 'Recorded API', routes: [...routes.values()], warnings: hosts.size > 1 ? [`Calls to ${hosts.size} hosts were joined into one mock`] : [] };
}

// ---- curl ----
export function parseCurl(text) {
  const parts = [];
  const source = String(text).replace(/\\\r?\n/g, ' ');
  for (const m of source.matchAll(/\$'((?:[^'\\]|\\.)*)'|'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)|([^\s'"\\]+)/g)) {
    const joined = m.index > 0 && !/\s/.test(source[m.index - 1]);
    const value = m[1] !== undefined ? m[1].replace(/\\(n|t|r|'|\\)/g, (_a, c) => ({ n: '\n', t: '\t', r: '\r' }[c] || c)) : m[2] ?? (m[3] !== undefined ? m[3].replace(/\\(["\\$`])/g, '$1') : m[4] ?? m[5]);
    if (joined && parts.length) parts[parts.length - 1] += value; else parts.push(value);
  }
  if (parts.shift() !== 'curl') throw new ImportError('Not a curl command');
  const out = { method: null, url: null, headers: {}, body: null };
  const data = [];
  let get = false;
  for (let i = 0; i < parts.length; i++) {
    const [flag, inline] = /^--[\w-]+=/.test(parts[i]) ? [parts[i].slice(0, parts[i].indexOf('=')), parts[i].slice(parts[i].indexOf('=') + 1)] : [parts[i], null];
    const next = () => inline ?? parts[++i] ?? '';
    if (flag === '-X' || flag === '--request') out.method = next().toUpperCase();
    else if (flag === '-H' || flag === '--header') { const h = next(); const at = h.indexOf(':'); if (at > 0) out.headers[h.slice(0, at).trim()] = h.slice(at + 1).trim(); }
    else if (['-d', '--data', '--data-raw', '--data-binary', '--data-ascii'].includes(flag)) { const value = next(); if (value.startsWith('@') && flag !== '--data-raw') out.file = true; else data.push(value); }
    else if (flag === '-G' || flag === '--get') get = true;
    else if (flag === '-I' || flag === '--head') out.method ||= 'HEAD';
    else if (flag === '-F' || flag === '--form' || flag === '--form-string') { const v = next(); const at = v.indexOf('='); const value = v.slice(at + 1); if (at > 0) (out.form ||= {})[v.slice(0, at)] = flag !== '--form-string' && value.startsWith('@') ? { filename: value.slice(1).split(';')[0].split('/').at(-1), content: '' } : value; }
    else if (flag === '--data-urlencode') { const v = next(); const at = v.indexOf('='); data.push(at < 0 ? encodeURIComponent(v) : `${v.slice(0, at)}=${encodeURIComponent(v.slice(at + 1))}`); }
    else if (flag === '--json') { data.push(next()); out.headers['Content-Type'] ||= 'application/json'; }
    else if (flag === '-u' || flag === '--user') out.headers.Authorization = `Basic ${Buffer.from(next()).toString('base64')}`;
    else if (flag === '-b' || flag === '--cookie') out.headers.Cookie = next();
    else if (flag === '-A' || flag === '--user-agent') out.headers['User-Agent'] = next();
    else if (flag === '--url') out.url = next();
    else if (['-o', '--output', '-m', '--max-time', '--connect-timeout', '-e', '--referer', '-x', '--proxy', '--cacert', '--cert', '--key', '-w', '--write-out'].includes(flag)) next();
    else if (!flag.startsWith('-') && !out.url) out.url = flag;
  }
  if (!out.url) throw new ImportError('The curl command has no address');
  if (!/^https?:\/\//.test(out.url)) out.url = `http://${out.url}`;
  if (get && data.length) { out.url += `${out.url.includes('?') ? '&' : '?'}${data.join('&')}`; data.length = 0; out.method ||= 'GET'; }
  if (data.length) { out.body = data.join('&'); if (!Object.keys(out.headers).some((h) => h.toLowerCase() === 'content-type')) out.headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
  out.method ||= data.length || out.form || out.file ? 'POST' : 'GET';
  try { new URL(out.url); } catch { throw new ImportError('The curl command has no valid address'); }
  return out;
}
function fromCurl(text) {
  const { method, url } = parseCurl(text);
  const { host, pathname } = new URL(url);
  return { name: `${host}`.slice(0, 120), routes: [{ name: '', methods: [method], path: pathname, scenarios: [{ name: '200', status: 200, contentType: 'application/json', body: '{}' }] }], warnings: ['A curl command describes the request only. Fill in the response.'] };
}

// → { kind, name, slug, routes: [{ name, methods, path, scenarios }], warnings }
export function planImport(text, { name } = {}) {
  const kind = detectKind(text);
  if (kind === 'sidegate') throw new ImportError('This is a Sidegate file: apply it instead of importing it');
  let plan;
  try { plan = kind === 'curl' ? fromCurl(text) : { openapi: fromOpenApi, postman: fromPostman, har: fromHar }[kind](parseDocument(text)); }
  catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError(`The document does not have the expected structure: ${error.message}`, { cause: error });
  }
  if (name) plan.name = name;
  return { kind, ...plan, slug: slugify(plan.name) || 'imported-api' };
}
