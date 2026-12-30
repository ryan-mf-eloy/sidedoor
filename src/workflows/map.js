// What stands behind the cards of a workflow, read from the tests and endpoints
// themselves: which step calls what, who calls whom, and where the answers go. Nothing
// of it is stored, so it is never out of date.
import { ownAddress } from '../api/reach.js';
import { findRoute } from '../ingest/mock.js';
import { allowedMethods } from '../lib/mockPath.js';
import { withScheme } from '../lib/target.js';
import { titleOf } from '../tests/runner.js';
import { placeOf } from './definition.js';

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const TEMPLATE = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;
const filler = (known) => function fill(value, depth = 0) { return String(value ?? '').replace(TEMPLATE, (all, name) => (depth < 6 && Object.hasOwn(known, name) && known[name] !== '' && typeof known[name] !== 'object' ? fill(known[name], depth + 1) : all)); };
const originOf = (url) => { try { const { origin, protocol } = new URL(url); return /^(https?|wss?):$/.test(protocol) ? origin.replace(/^ws/, 'http') : null; } catch { return null; } };

// Reads each test and endpoint of a workspace once, when it is asked for.
export class Connections {
  constructor(ctx, workspaceId) {
    Object.assign(this, { ctx, workspaceId, api: { ctx, inside: (id) => id === workspaceId }, tests: new Map(), endpoints: new Map() });
    const env = ctx.tests.store.activeEnvironment(workspaceId);
    this.around = Object.fromEntries((env ? env.variables : []).filter((item) => !item.secret && item.value !== '').map((item) => [item.name, item.value]));
    this.secret = new Set((env ? env.variables : []).filter((item) => item.secret).map((item) => item.name));
    this.names = ctx.store.db.prepare('SELECT id, slug, name FROM endpoints WHERE workspace_id=?').all(workspaceId);
  }
  // By id, slug or name, the way a step names it.
  find(reference) { const wanted = String(reference ?? '').trim().replace(/^\//, ''); return wanted ? this.names.find((row) => row.id === wanted || row.slug === wanted) || this.names.find((row) => same(row.name, wanted)) || null : null; }
  raw(id) { if (!this.endpoints.has(id)) { const ep = this.names.some((row) => row.id === id) ? this.ctx.store.getEndpoint(id) : null; this.endpoints.set(id, ep && { ep, view: this.read(ep) }); } return this.endpoints.get(id); }
  endpoint(id) { const found = this.raw(id); return found ? found.view : null; }
  routeOf(ep, method, path) {
    if (ep.type !== 'mock' || ep.protocol !== 'http') return null;
    let hit = null;
    try { hit = findRoute(ep, String(method || 'GET').toUpperCase(), path || '/'); } catch { /* not a path */ }
    return hit && hit.route ? hit.route.id || 'main' : null;
  }

  // An address, or the name of an endpoint → where it leads.
  lead(address, fill, { method = 'POST', byName = false } = {}) {
    const text = String(address ?? '').trim();
    if (!text) return null;
    if (byName && !/^(\w+:\/\/|\{\{|\/.)/.test(withScheme(text))) { const found = this.find(fill(text)); return found ? { endpoint: found.id, route: null } : { missing: text }; }
    const url = withScheme(fill(text.startsWith('/') ? `{{baseUrl}}${text}` : text).trim()).replace(/^ws/i, 'http');
    // What is not known yet stands for one part of the path.
    const own = ownAddress(url, this.api);
    if (own) {
      if (!own.endpoint || own.endpoint.workspace_id !== this.workspaceId) return { missing: url };
      const { ep } = this.raw(own.endpoint.id);
      return { endpoint: ep.id, route: this.routeOf(ep, method, (new URL(url.replace(/\{\{[^{}]*\}\}/g, 'x')).pathname.replace(/^\/+[^/]*/, '')) || '/') };
    }
    return { place: placeOf(text.startsWith('/') ? '{{baseUrl}}' : withScheme(text)), address: originOf(url) };
  }

  test(id) {
    if (this.tests.has(id)) return this.tests.get(id);
    const test = this.ctx.tests.store.get(id);
    if (!test || test.workspaceId !== this.workspaceId) { this.tests.set(id, null); return null; }
    const known = { sidegate: `http://127.0.0.1:${this.ctx.ingestPort}`, ...test.variables, ...((test.data || [])[0] || {}), ...this.around };
    const fill = filler(known);
    const steps = [];
    const target = (step) => {
      if (step.type === 'request') return this.lead(step.url, fill, { method: step.method });
      if (step.type === 'event') return this.lead(step.to, fill, { byName: true });
      if (step.type === 'websocket') return this.lead(step.url, fill, { byName: true });
      if (step.type === 'test') { const other = this.ctx.tests.store.byName(this.workspaceId, fill(step.test)); return other ? { test: other.id } : { missing: step.test }; }
      if (step.type !== 'expect' && step.type !== 'mock') return null;
      const found = this.find(fill(step.endpoint));
      if (!found) return { missing: step.endpoint };
      const { ep } = this.raw(found.id);
      if (step.type === 'expect') return { endpoint: ep.id, route: step.path || step.method ? this.routeOf(ep, step.method || (this.view(ep).routes.find((route) => route.path === step.path) || { methods: ['POST'] }).methods[0] || 'POST', step.path || '/') : null };
      const route = step.route && this.view(ep).routes.find((item) => same(`${item.methods[0]} ${item.path}`, step.route) || same(item.path, step.route) || same(item.name, step.route));
      const answers = !step.route && step.response ? this.view(ep).routes.find((item) => item.responses.some((response) => same(response.name, step.response) || same(response.id, step.response))) : null;
      return { endpoint: ep.id, route: (route || answers || {}).id || null };
    };
    // The card it leads to says which server it is, so the line only needs the path.
    const says = (step, to) => {
      if (step.name || !to || to.missing || !step.url) return fill(titleOf(step)).slice(0, 200);
      return `${step.type === 'request' ? step.method : 'WebSocket'} ${fill(step.url).trim().replace(/^(\w+:\/\/[^/?#]+|\{\{[^{}]*\}\})/, '') || '/'}`.slice(0, 200);
    };
    // beside: this step runs at the same time as others, and where its lane begins and ends.
    // A lane with several steps is shown as these, without a line of its own.
    const repeats = (step) => !!step.each || step.times > 1;
    const laneOf = (step) => (step.type === 'group' && !step.parallel && !step.name && !repeats(step) && step.enabled !== false ? step.steps : [step]);
    const visit = (list, depth, cleanup, beside) => {
      for (const [i, step] of list.entries()) {
        const to = target(step);
        const side = beside && { beside: list.length === 1 ? 'only' : i === 0 ? 'first' : i === list.length - 1 ? 'last' : 'middle' };
        steps.push({ id: step.id, type: step.type, name: says(step, to), depth, ...side, ...(step.type === 'group' ? { runs: repeats(step) ? 'loop' : step.parallel ? 'together' : 'inorder' } : {}), ...(step.enabled === false ? { off: true } : {}), ...(cleanup ? { cleanup } : {}), ...(to ? { to } : {}) });
        if (!step.steps) continue;
        if (step.parallel && !repeats(step)) for (const lane of step.steps) visit(laneOf(lane), depth + 1, cleanup, true); else visit(step.steps, depth + 1, cleanup);
      }
    };
    visit(test.steps, 0, false);
    visit(test.cleanup, 0, true);
    const view = { id: test.id, name: test.name, suite: test.suite, version: test.version, enabled: test.enabled, rows: test.data ? test.data.length : 0, byAgent: !!test.limits, variables: Object.keys(test.variables), steps };
    this.tests.set(id, view);
    return view;
  }

  view(ep) { const kept = this.endpoints.get(ep.id); return (kept && kept.view) || this.read(ep); }
  read(ep) {
    const http = ep.type === 'mock' && ep.protocol === 'http';
    const line = (route) => ({ id: route.id || 'main', methods: route.methods || [], path: route.path || '/', name: route.name || '', ...(route.enabled === false ? { off: true } : {}), mode: route.mode, responses: (route.scenarios || []).map((item) => ({ id: item.id, name: item.name, status: item.status, active: !!item.active })) });
    const all = http ? [{ ...ep, id: null, name: '', enabled: true, methods: allowedMethods(ep), scenarios: ep.scenarios }, ...(ep.routes || [])] : [];
    return { id: ep.id, name: ep.name, slug: ep.slug, type: ep.type, protocol: ep.protocol, requests: ep.requestCount ?? undefined, routes: all.map(line) };
  }
  // Where an endpoint passes things on to: { route, how, to }.
  leads(id) {
    const { ep } = this.raw(id);
    const fill = filler({});
    const out = [];
    const add = (route, how, address) => { const to = address && this.lead(address, fill); if (to && !to.missing) out.push({ route, how, to }); };
    add(null, 'forward', ep.forward_target);
    if (ep.record && ep.record.mode !== 'off') add(null, 'record', ep.record.target);
    for (const route of [ep, ...(ep.routes || [])]) for (const scenario of route.scenarios || []) for (const event of scenario.events || []) if (event.enabled) add(ep.type === 'mock' ? (route === ep ? 'main' : route.id) : null, 'callback', event.request.url);
    return out;
  }
}

// Everything the cards say about each other: { edges, places, absent }.
//   edges: [{ from, row, to, toRow, how }], cards with the line in them
//   absent: per card, what it uses that has no card of its own
const HOW = { request: 'call', websocket: 'call', event: 'event', expect: 'expect', mock: 'steer', test: 'use' };
export function connect(nodes, map) {
  const edges = [];
  const places = {};
  const absent = {};
  const cards = (kind) => nodes.filter((node) => node.kind === kind);
  const tests = cards('test').map((node) => ({ node, test: map.test(node.ref) })).filter((item) => item.test);
  // The same server may be written as {{baseUrl}} in one test and in full in another.
  const alias = new Map();
  const addresses = new Map();
  for (const { test } of tests) for (const { to } of test.steps) if (to && to.place && to.address) { if (to.place !== to.address && !alias.has(to.address)) alias.set(to.address, to.place); const list = addresses.get(to.place) || new Set(); list.add(to.address); addresses.set(to.place, list); }
  const known = (place) => alias.get(place) || place;
  const cardOf = (to) => (to.endpoint ? cards('endpoint').find((node) => node.ref === to.endpoint) : to.place ? cards('place').find((node) => known(node.ref) === known(to.place)) : null);
  const add = (from, row, to, how, extra = {}) => {
    const card = cardOf(to);
    if (card) { edges.push({ from: from.id, row, to: card.id, toRow: to.route || null, how, ...extra }); return; }
    const entry = to.endpoint ? { kind: 'endpoint', ref: to.endpoint, name: (map.endpoint(to.endpoint) || {}).name } : { kind: 'place', ref: known(to.place) };
    const list = absent[from.id] ||= [];
    if (!list.some((item) => item.kind === entry.kind && item.ref === entry.ref)) list.push(entry);
  };
  for (const { node, test } of tests) {
    for (const step of test.steps) {
      if (!step.to || step.to.missing) continue;
      if (step.to.test) { const other = cards('test').find((item) => item.ref === step.to.test && item.id !== node.id); if (other) edges.push({ from: node.id, row: step.id, to: other.id, toRow: null, how: 'use' }); continue; }
      add(node, step.id, step.to, HOW[step.type]);
    }
    // One app is called, and an endpoint is expected to hear of it: so the app calls it.
    const called = [...new Set(test.steps.filter((step) => step.to && step.to.place).map((step) => known(step.to.place)))];
    const app = called.length === 1 && cards('place').find((item) => known(item.ref) === called[0]);
    if (app) for (const step of test.steps) if (step.type === 'expect' && step.to && step.to.endpoint) { const card = cardOf(step.to); if (card && !edges.some((edge) => edge.how === 'app' && edge.from === app.id && edge.to === card.id && edge.toRow === step.to.route)) edges.push({ from: app.id, row: null, to: card.id, toRow: step.to.route || null, how: 'app' }); }
  }
  for (const node of cards('endpoint')) if (map.endpoint(node.ref)) for (const { route, how, to } of map.leads(node.ref)) add(node, route, to, how);
  for (const node of cards('place')) places[node.id] = { addresses: [...(addresses.get(known(node.ref)) || (originOf(node.ref) ? [node.ref] : []))] };
  return { edges, places, absent };
}

// Adds a card for everything these cards use, and for what that leads to in turn.
export function withUses(nodes, ids, map, freeId) {
  const out = [...nodes];
  const wanted = new Set(ids);
  for (let round = 0; round < 4; round++) {
    const { absent } = connect(out, map);
    const fresh = [];
    for (const [id, list] of Object.entries(absent)) if (wanted.has(id)) for (const item of list) if (!fresh.some((other) => other.kind === item.kind && other.ref === item.ref)) fresh.push(item);
    if (!fresh.length) break;
    for (const { kind, ref, name } of fresh) { const node = { id: freeId(out, name || ref, kind), kind, ref, ...(kind === 'endpoint' ? { name } : {}) }; out.push(node); wanted.add(node.id); }
  }
  return out;
}

// The same for a whole workspace, by test: which endpoints and places it uses.
export function uses(test) {
  const seen = new Map();
  for (const step of test.steps) {
    if (!step.to || step.to.missing) continue;
    const [kind, ref] = step.to.endpoint ? ['endpoint', step.to.endpoint] : step.to.test ? ['test', step.to.test] : ['place', step.to.place];
    const key = `${kind} ${ref}`;
    if (!seen.has(key)) seen.set(key, { kind, id: ref, how: new Set() });
    seen.get(key).how.add(HOW[step.type]);
  }
  return [...seen.values()].map((item) => ({ ...item, how: [...item.how] }));
}
