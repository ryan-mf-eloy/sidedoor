// What templates and rules may see of a request. A credential that has done its
// job is hidden from them: anything they produce can be read by whoever calls the
// mock, and by agents.
import { hopCount } from '../lib/target.js';
import { storedSecrets } from '../lib/secrets.js';

const HIDDEN = '[credential]';
const STANDARD = /^(authorization|proxy-authorization|cookie|x-api-key)$/i;
const replace = (map, test) => Object.fromEntries(Object.entries(map || {}).map(([name, value]) => [name, test(name, value) ? HIDDEN : value]));

// Secrets of test environments: a mock could be made to tell them.
function testSecrets(db) {
  const found = [];
  for (const { variables } of db.prepare(`SELECT variables FROM test_environments WHERE variables LIKE '%"secret":true%'`).all()) for (const item of (JSON.parse(variables) || {}).items || []) if (item.secret && String(item.value).length >= 6) found.push(String(item.value));
  return found;
}
const without = (value, secrets) => {
  if (typeof value === 'string') return secrets.reduce((text, secret) => (text.includes(secret) ? text.replaceAll(secret, HIDDEN) : text), value);
  if (Array.isArray(value)) return value.map((item) => without(item, secrets));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, without(item, secrets)])) : value;
};
// The same for a stored request.
export function coverFor(ctx, ep) {
  const secrets = [...storedSecrets(ctx.db)];
  return (row) => { const { headers, query } = viewOf(ctx, ep, row).templates; return { ...row, headers: without(headers, secrets), query: without(query, secrets), path: without(row.path, secrets), body: without(row.body, secrets) }; };
}

export function viewOf(ctx, ep, rc) {
  const { auth } = ep.config;
  const headerName = !auth.enabled ? null : auth.method === 'bearer' ? auth.header || 'Authorization' : auth.method === 'basic' ? 'Authorization' : auth.method === 'apikey' && auth.apiKeyLoc !== 'query' ? auth.apiKeyName : null;
  const queryName = auth.enabled && auth.method === 'apikey' && auth.apiKeyLoc === 'query' ? auth.apiKeyName : null;
  const own = (name) => !!headerName && name.toLowerCase() === headerName.toLowerCase();
  const rules = { ...rc, headers: replace(rc.headers, own), query: replace(rc.query, (name) => name === queryName) };
  // Requests Sidegate passed on may carry credentials of another endpoint.
  const secrets = hopCount(rc.headers) ? [...storedSecrets(ctx.db)] : [];
  const secret = (value) => secrets.some((s) => [].concat(value).some((v) => String(v).includes(s)));
  const templates = { ...rules, headers: replace(rules.headers, (name, value) => STANDARD.test(name) || secret(value)), query: replace(rules.query, (_name, value) => secret(value)) };
  const private_ = testSecrets(ctx.db);
  if (private_.length && private_.some((s) => String(rc.rawBody ?? '').includes(s) || JSON.stringify([rc.path, templates.headers, templates.query]).includes(s))) for (const key of ['rawBody', 'bodyObj', 'path', 'subpath', 'headers', 'query']) if (templates[key] !== undefined) templates[key] = without(templates[key], private_);
  return { rules, templates };
}
