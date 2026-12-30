// Addresses live in the hash: #/w/<workspace>/<screen>/…?filters. Parsing and
// building are pure so they can be tested without a browser.

const SCREENS = [
  ['dashboard', 'dashboard'],
  ['webhooks', 'webhooks'],
  ['mocks', 'mocks'],
  ['new', 'new/:kind'],
  ['endpoint', 'endpoints/:id/:tab'],
  ['request', 'endpoints/:id/requests/:request'],
  ['compare', 'endpoints/:id/compare/:a/:b'],
  ['access', 'public-access'],
  ['agents', 'agents/:tab'],
  ['agent-item', 'agents/:tab/:item'],
  ['settings', 'settings'],
  ['help', 'help'],
  ['tests', 'tests'],
  ['workflows', 'workflows'],
  ['workflow', 'workflows/:workflow'],
  ['test-runs', 'test-runs'],
  ['test-environments', 'test-environments'],
  ['test', 'tests/:test/:part'],
  ['test-run', 'test-runs/:run'],
].map(([name, pattern]) => ({ name, pattern, parts: pattern.split('/') }));

const LEGACY = { inspector: 'traffic', mock: 'behavior', realtime: 'traffic', settings: 'settings', request: 'traffic' };

export function parseHash(hash) {
  const [path, search = ''] = String(hash || '').replace(/^#\/?/, '').split('?');
  const query = Object.fromEntries(new URLSearchParams(search));
  const parts = path.split('/').filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  let workspace = null;
  if (parts[0] === 'w' && parts[1]) [, workspace] = parts.splice(0, 2);
  if (!parts.length) return { name: 'dashboard', params: {}, query, workspace };
  // Addresses of earlier versions carried the ids in the query.
  if (query.ep && Object.hasOwn(LEGACY, parts[0])) {
    if (query.req) return { name: 'request', params: { id: query.ep, request: query.req }, query: {}, workspace };
    return { name: 'endpoint', params: { id: query.ep, tab: LEGACY[parts[0]] === 'settings' && query.tab === 'rules' ? 'behavior' : LEGACY[parts[0]] }, query: query.tab ? { section: query.tab } : {}, workspace };
  }
  if (parts[0] === 'agents' && parts.length === 1) parts.push('list');
  if ((parts[0] === 'endpoints' || parts[0] === 'tests') && parts.length === 2) parts.push('');
  // The most specific pattern first: "requests/<id>" is not a tab.
  for (const screen of [...SCREENS].sort((a, b) => b.parts.length - a.parts.length)) {
    if (screen.parts.length !== parts.length) continue;
    const params = {};
    if (screen.parts.every((part, i) => (part.startsWith(':') ? ((params[part.slice(1)] = parts[i]), true) : part === parts[i]))) {
      return { name: screen.name === 'agent-item' ? 'agents' : screen.name, params, query, workspace };
    }
  }
  return { name: 'not-found', params: {}, query, workspace };
}

export function buildHash(name, params = {}, query = {}, workspace = null) {
  const screen = SCREENS.find((item) => item.name === name);
  const path = screen.parts.map((part) => (part.startsWith(':') ? encodeURIComponent(params[part.slice(1)] ?? '') : part)).join('/').replace(/\/+$/, '');
  const search = new URLSearchParams(Object.entries(query).filter(([, value]) => value != null && value !== '')).toString();
  return `#/${workspace ? `w/${encodeURIComponent(workspace)}/` : ''}${path}${search ? `?${search}` : ''}`;
}
