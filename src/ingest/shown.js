// What templates and rules may see of a request. A credential that has done its
// job is hidden from them: anything they produce can be read by whoever calls the
// mock, and by agents.
import { hopCount } from '../lib/target.js';
import { storedSecrets } from '../lib/secrets.js';

const HIDDEN = '[credential]';
const STANDARD = /^(authorization|proxy-authorization|cookie|x-api-key)$/i;
const replace = (map, test) => Object.fromEntries(Object.entries(map || {}).map(([name, value]) => [name, test(name, value) ? HIDDEN : value]));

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
  return { rules, templates };
}
