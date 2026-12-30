// What templates and rules may see of a request. A credential that has done its
// job is hidden from them: anything they produce can be read by whoever calls the
// mock, and by agents.
import { hopCount } from '../lib/target.js';
import { storedSecrets } from '../lib/secrets.js';
import { HIDDEN, formsOf, hiddenValues, without } from '../tests/hidden.js';

const STANDARD = /^(authorization|proxy-authorization|cookie|x-api-key)$/i;
const replace = (map, test) => Object.fromEntries(Object.entries(map || {}).map(([name, value]) => [name, test(name, value) ? HIDDEN : value]));

// Only where agents can change a mock is there someone to hide this from.
const watched = (ctx) => !!(ctx.agents && ctx.agents.any());
export const coverMessage = (ctx, value) => (watched(ctx) ? without(value, hiddenValues(ctx.db)) : value);
// The same for a stored request.
export function coverFor(ctx, ep) {
  const secrets = [...new Set([...[...storedSecrets(ctx.db)].flatMap(formsOf), ...hiddenValues(ctx.db)])].sort((a, b) => b.length - a.length);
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
  const kept = watched(ctx) ? hiddenValues(ctx.db) : [];
  if (kept.length) {
    const cover = (view) => { const out = { ...view }; for (const key of ['rawBody', 'bodyObj', 'path', 'subpath', 'headers', 'query']) if (out[key] !== undefined) out[key] = without(out[key], kept); return out; };
    // A rule that asks for part of a value would answer questions about it.
    rules.partial = cover(rules);
    return { rules, templates: cover(templates) };
  }
  return { rules, templates };
}
