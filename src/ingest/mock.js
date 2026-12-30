// HTTP mock pipeline: find the route, enforce access, choose a scenario, and
// answer with it, including the ways real servers misbehave.
import { randomInt } from 'node:crypto';
import { resolveScenarioRule } from '../lib/match.js';
import { allowedMethods, matchPath, responseContext } from '../lib/mockPath.js';
import { evaluate, isJsonType, render, renderValue } from '../lib/template.js';
import { buildEventContext } from '../lib/eventTemplate.js';
import { clampStatus } from './status.js';
import { captureBase, createRecorder } from './capture.js';
import { checkAccess, checkSchema } from './policy.js';
import { passToReal } from './record.js';
import { viewOf } from './shown.js';
import { forcedFailure, forcedScenario } from './forced.js';

const JSON_H = { 'Content-Type': 'application/json' };
const MAX_DELAY = 60_000;
const HANG_MS = 120_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function routesOf(ep) {
  const main = { id: null, methods: allowedMethods(ep), path: ep.path || '/', pathMode: ep.path_mode || 'exact', mode: ep.mode, selection: ep.selection || {}, enabled: true };
  return [main, ...(ep.routes || []).filter((route) => route.enabled)];
}

// → { route, params } | { allow: [...] } when only the method differs | null
export function findRoute(ep, method, subpath) {
  const routes = routesOf(ep);
  // The bare address of a mock with a single route answers for it.
  if (routes.length === 1 && subpath === '/' && routes[0].pathMode === 'exact' && !/[:{*]/.test(routes[0].path)) {
    return routes[0].methods.length && !routes[0].methods.includes(method) ? { allow: routes[0].methods } : { route: routes[0], params: {} };
  }
  const hits = routes.map((route) => ({ route, match: matchPath(route.path, route.pathMode, subpath) })).filter((hit) => hit.match).sort((a, b) => (a.match.score < b.match.score ? 1 : a.match.score > b.match.score ? -1 : 0));
  const hit = hits.find(({ route }) => !route.methods.length || route.methods.includes(method));
  if (hit) return { route: hit.route, params: hit.match.params };
  return hits.length ? { allow: [...new Set(hits.flatMap(({ route }) => route.methods))] } : null;
}

function inSequence(store, ep, route, mctx) {
  const { onEnd = 'repeat', key } = route.selection;
  // Each scenario may count for several calls in a row.
  const steps = route.scenarios.flatMap((s) => Array(Math.max(1, s.behavior.times || 1)).fill(s));
  let who = '';
  if (key) { try { who = String(evaluate(key, responseContext(mctx)) ?? ''); } catch { who = ''; } }
  const step = store.nextStep(ep.id, `${route.id || 'main'}|${who}`.slice(0, 500));
  if (step < steps.length) return steps[step];
  if (onEnd === 'stay') return steps.at(-1);
  if (onEnd === 'default') return route.scenarios.find((s) => s.active) || route.scenarios[0];
  return steps[step % steps.length];
}
function atRandom(route) {
  const weights = route.scenarios.map((s) => s.behavior.weight ?? 1);
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return route.scenarios[0];
  let at = randomInt(Math.ceil(total * 1000)) / 1000;
  return route.scenarios.find((_s, i) => (at -= weights[i]) < 0) || route.scenarios.at(-1);
}
function pickScenario(ctx, ep, route, mctx, shown) {
  const { store } = ctx;
  if (!route.scenarios.length) return { scenario: null };
  const forced = forcedScenario(ctx, ep.id, route.id);
  const chosen = forced && route.scenarios.find((s) => s.id === forced);
  if (chosen) return { scenario: chosen };
  const hit = resolveScenarioRule(route.matchRules, mctx);
  const ruled = hit && route.scenarios.find((s) => s.id === hit.scenarioId);
  if (ruled) return { scenario: ruled, ruleId: hit.ruleId };
  if (route.selection.random) return { scenario: atRandom(route) };
  if (route.mode === 'sequence') return { scenario: inSequence(store, ep, route, shown) };
  return { scenario: route.scenarios.find((s) => s.active) || route.scenarios[0] };
}

const amount = (value) => (value && typeof value === 'object' ? 0 : Number(value) || 0);
const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
// Declarative memory: set, add, merge or remove values when a scenario answers.
export function applyActions(store, endpointId, actions, context, warnings = []) {
  for (const action of actions || []) {
    let value;
    let key;
    try { value = renderValue(action.value, context); key = render(action.key, context).slice(0, 300); }
    catch (error) { warnings.push(error.message); continue; }
    const before = Object.hasOwn(context.state, key) ? context.state[key] : undefined;
    if (action.op === 'delete') { delete context.state[key]; store.setState(endpointId, key, undefined); continue; }
    if (action.op === 'add') value = amount(before) + (value === undefined ? 1 : amount(value));
    if (action.op === 'merge') value = { ...plain(before), ...plain(value) };
    context.state[key] = value === undefined ? null : value;
    if (!store.setState(endpointId, key, context.state[key])) warnings.push(`${key} was not remembered: too large`);
  }
}

// Ways to fail below the level of a status code.
async function misbehave(fault, rc, status, headers, body) {
  const { res } = rc;
  const { socket } = res;
  if (fault === 'hang') { await Promise.race([sleep(HANG_MS), new Promise((resolve) => res.once('close', resolve))]); socket.destroy(); }
  else if (fault === 'close') socket.destroy();
  else if (fault === 'reset') { if (socket.resetAndDestroy) socket.resetAndDestroy(); else socket.destroy(); }
  else if (fault === 'truncate') {
    const bytes = Buffer.from(body || 'truncated');
    res.writeHead(status, { ...headers, 'Content-Length': bytes.length + 64 });
    res.write(bytes.subarray(0, Math.ceil(bytes.length / 2)), () => socket.destroy());
  } else if (fault === 'invalid-json') { res.writeHead(status, headers); res.end(`${String(body).slice(0, Math.max(1, Math.floor(String(body).length / 2)))}`); }
  else if (fault === 'slow') {
    const bytes = Buffer.from(body || '');
    res.writeHead(status, headers);
    for (let i = 0; i < bytes.length && !res.destroyed; i += Math.max(1, Math.ceil(bytes.length / 20))) { res.write(bytes.subarray(i, i + Math.max(1, Math.ceil(bytes.length / 20)))); await sleep(250); }
    res.end();
  }
}

// A run keeps its own copy of what its callbacks need. Copying everything a mock
// remembers would multiply it with each call, so only the values used are kept.
function withUsedState(events, state, context) {
  const used = new Set();
  const watched = new Proxy(state, {
    getOwnPropertyDescriptor(target, key) { if (Object.hasOwn(target, key)) used.add(key); return Reflect.getOwnPropertyDescriptor(target, key); },
    ownKeys(target) { for (const key of Object.keys(target)) used.add(key); return Reflect.ownKeys(target); },
  });
  for (const { request } of events) {
    for (const text of [request.url, request.payload, ...Object.values(request.headers || {})]) {
      if (typeof text !== 'string' || !text.includes('state')) continue;
      try { render(text, { ...context, state: watched }, { json: isJsonType(request.contentType) }); } catch { /* reported when it is delivered */ }
    }
  }
  return { ...context, state: Object.fromEntries([...used].map((key) => [key, state[key]])) };
}

async function stream(events, rc, status, headers, context, sse) {
  const { res } = rc;
  res.writeHead(status, { ...headers, 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  let sent = '';
  for (const event of events) {
    if (event.delayMs) await sleep(Math.min(event.delayMs, MAX_DELAY));
    if (res.destroyed) break;
    const data = render(typeof event.data === 'string' ? event.data : JSON.stringify(event.data ?? ''), context, { json: typeof event.data !== 'string' });
    const line = (text) => String(text).replace(/[\r\n\0]+/g, ' ');
    const frame = sse ? `${event.id ? `id: ${line(event.id)}\n` : ''}${event.event ? `event: ${line(event.event)}\n` : ''}${data.split(/\r\n|\r|\n/).map((line) => `data: ${line}`).join('\n')}\n\n` : `${data}\n`;
    sent += frame;
    res.write(frame);
  }
  res.end();
  return sent;
}

export async function handleMock(ctx, ep, rc, respond) {
  const { store } = ctx;
  const record = createRecorder(ctx, ep, captureBase(ep, rc), respond);
  const refuse = (status, body, extra) => { const text = JSON.stringify(body); record(status, { ...JSON_H, ...extra.headers }, text, { ...extra.record, responseBody: text, responseHeaders: JSON_H }); };

  const found = findRoute(ep, rc.method, rc.subpath || '/');
  if (ep.record && (ep.record.mode === 'record' || (ep.record.mode === 'fallback' && !(found && found.route)))) {
    const { signature, refusal } = checkAccess(ctx, ep, rc);
    if (refusal) return void refuse(refusal.status, refusal.body, { headers: refusal.headers, record: refusal.extra });
    return passToReal(ctx, ep, rc, record, { signature });
  }
  if (!found) return void refuse(404, { error: 'not_found', message: 'No route of this mock has that path', routes: routesOf(ep).slice(0, 20).map((r) => `${r.methods.join('|') || '*'} ${r.path}`) }, { record: { outcome: 'unmatched', eventLabel: 'Path not found' } });
  if (found.allow) { const allow = found.allow.join(', '); return void refuse(405, { error: 'method_not_allowed', expected: allow }, { headers: { Allow: allow }, record: { outcome: 'unmatched', eventLabel: 'Method not allowed' } }); }
  const { route, params } = found;
  store.loadRoute(ep.id, route);

  const { signature, refusal } = checkAccess(ctx, ep, rc);
  if (refusal) return void refuse(refusal.status, refusal.body, { headers: refusal.headers, record: { eventLabel: refusal.kind === 'rate' ? 'Rate limited' : 'Unauthorized', ...refusal.extra } });

  const checked = checkSchema(route.id ? route.validation : ep.validation, rc);
  if (checked && checked.reject) return void refuse(422, { error: 'does not match the schema', problems: checked.problems }, { record: { outcome: 'invalid', signature, note: checked.note, routeId: route.id, eventLabel: 'Schema mismatch' } });

  const view = viewOf(ctx, ep, rc);
  const state = store.getState(ep.id);
  const mctx = { ...view.rules, params, state };
  const shown = { ...view.templates, params, state };
  const failing = forcedFailure(ctx, ep.id) || (store.takeFailure(ep.id) ? 500 : 0);
  if (failing) return void refuse(failing, { error: 'simulated failure' }, { record: { outcome: 'mock', signature, eventLabel: 'Simulated failure', routeId: route.id } });
  mctx.render = (template) => render(template, responseContext(shown));
  const { scenario, ruleId } = pickScenario(ctx, ep, route, mctx, shown);
  if (!scenario) return void refuse(200, {}, { record: { outcome: 'mock', eventLabel: 'No scenario', routeId: route.id } });

  const { behavior } = scenario;
  const common = { signature, ruleId: ruleId || null, scenarioId: scenario.id, routeId: route.id, eventLabel: scenario.name };
  const base = Math.max(0, Number(scenario.delay) || 0);
  const delay = Math.min(MAX_DELAY, behavior.delayMax > base ? randomInt(base, behavior.delayMax + 1) : base);
  if (delay > 0 || behavior.fault || behavior.stream) {
    if (!record.begin(common)) return;
    if (delay) await sleep(delay);
  }

  const warnings = [];
  const context = responseContext(shown);
  applyActions(store, ep.id, behavior.actions, context, warnings);
  const status = clampStatus(scenario.status, 200);
  const headers = {};
  for (const [name, value] of Object.entries(scenario.headers || {})) headers[name] = (behavior.raw ? String(value) : render(String(value), context, { warnings })).replace(/[\x00-\x08\x0a-\x1f\x7f]+/g, ' ');
  if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) headers['Content-Type'] = scenario.contentType || 'application/json';
  const type = headers[Object.keys(headers).find((name) => name.toLowerCase() === 'content-type')];
  const text = scenario.body == null ? '' : String(scenario.body);
  const body = behavior.raw ? text : render(text, context, { json: isJsonType(type), warnings });
  const saved = { outcome: 'mock', ...common, responseHeaders: headers, responseBody: body, note: [checked && checked.note, warnings.length && `template: ${[...new Set(warnings)].slice(0, 3).join('; ')}`].filter(Boolean).join(' · ') || null };

  // These answer on the socket themselves, so the record only stores.
  const answered = createAnsweredRecorder(record);
  let captured;
  if (behavior.stream) {
    const sse = !/ndjson/i.test(type);
    const sent = await stream(behavior.stream, rc, status, { ...headers, 'Content-Type': sse ? 'text/event-stream; charset=utf-8' : type }, context, sse);
    captured = answered(status, headers, sent, { ...saved, responseBody: sent });
  } else if (behavior.fault) {
    await misbehave(behavior.fault, rc, status, headers, body);
    const nothing = ['close', 'reset', 'hang'].includes(behavior.fault);
    captured = answered(nothing ? 0 : status, nothing ? {} : headers, nothing ? '' : body, { ...saved, ...(nothing ? { responseHeaders: {}, responseBody: '' } : {}), note: `fault: ${behavior.fault}` });
  } else captured = record(status, headers, body, saved);
  if (!captured) return;

  // The answer is out. Scheduling only stores jobs and wakes the dispatcher.
  try {
    const events = scenario.events.filter((event) => event.enabled);
    if (!events.length) return;
    const run = store.createEventRun({
      endpointId: ep.id, scenarioId: scenario.id, requestId: captured.id, source: 'ingest', events,
      context: withUsedState(events, context.state, buildEventContext({
        params, state: {},
        request: { method: rc.method, path: rc.path, subpath: rc.subpath, headers: shown.headers, query: shown.query, body: rc.rawBody, bodyJson: rc.bodyObj },
        response: { status, headers, body },
      })),
    });
    if (run) {
      ctx.events.broadcast('delivery', { endpointId: ep.id, run });
      if (ctx.dispatcher) ctx.dispatcher.wake();
    }
  } catch (error) {
    // Not enriched with request data, which may contain credentials.
    // eslint-disable-next-line no-console
    console.error('[sidegate] event scheduling error:', error && error.message || error);
  }
}

const createAnsweredRecorder = (record) => (status, headers, body, extra) => record(status, headers, body, { ...extra, alreadySent: true });
