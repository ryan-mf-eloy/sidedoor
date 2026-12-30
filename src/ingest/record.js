// A mock in front of a real API. In "record" mode every request goes to the real
// API and its answer is kept as a scenario; in "fallback" mode only requests no
// route answers do. Turned off, the recordings answer on their own.
import { hopCount } from '../lib/target.js';
import { allowedMethods } from '../lib/mockPath.js';
import { sendRequest } from '../lib/proxy.js';

const NOT_KEPT = /^(set-cookie|date|server|via|age|alt-svc|cf-|x-request-id|x-amz|authorization|proxy-|www-authenticate|strict-transport|report-to|nel$)/i;
const MAX_KEPT = 1_000_000;

export async function passToReal(ctx, ep, rc, record, extra) {
  const { target, mode } = ep.record;
  if (!record.begin({ ...extra, forwardedTo: target, eventLabel: 'Real API' })) return;
  const sent = await sendRequest({
    target, method: rc.method, rawHeaders: rc.rawHeaders, body: rc.rawBytes, subpath: rc.rawSubpath, rawQuery: rc.rawQuery,
    hop: hopCount(rc.headers), adminPort: ctx.adminPort, timeoutMs: 30_000, maxResponseBytes: ctx.config.maxBodyBytes,
  });
  if (!sent.ok) {
    const body = JSON.stringify({ error: 'the real API did not answer', reason: sent.error });
    record(502, { 'Content-Type': 'application/json' }, body, { ...extra, outcome: 'forward_failed', note: sent.error, responseBody: body });
    return;
  }
  let note = null;
  if (mode === 'record') {
    try { note = keep(ctx.store, ep, rc, sent); if (note === null) ctx.events.broadcast('change', { entity: 'endpoint', action: 'updated', id: ep.id, endpointId: ep.id }); }
    catch (error) { note = `not recorded: ${error.message}`; }
  }
  record(sent.status, sent.headers, sent.bytes, { ...extra, outcome: 'forwarded', forwardedTo: target, eventLabel: mode === 'record' && !note ? 'Recorded' : 'Real API', note, responseHeaders: sent.headers, responseBody: sent.text });
}

// → null when kept, otherwise why not.
function keep(store, ep, rc, sent) {
  if (sent.text === null) return 'not recorded: the answer is not text';
  if (sent.text.length > MAX_KEPT) return 'not recorded: the answer is too large';
  const headers = Object.fromEntries(Object.entries(sent.headers).filter(([name]) => !NOT_KEPT.test(name)));
  const path = rc.subpath || '/';
  if (path.split('/').some((part) => { let p = part; try { p = decodeURIComponent(part); } catch { /* as it is */ } return /^(\*|:.+|\{.+\})$/.test(p); })) return 'not recorded: the path looks like a pattern';
  const pairs = Object.entries(rc.query || {}).filter(([name]) => !/token|key|secret|signature|password/i.test(name)).sort();
  const name = pairs.length ? `?${pairs.map(([k, v]) => `${k}=${v}`).join('&')}`.slice(0, 120) : 'Recorded';
  const contentType = headers['content-type'] || 'text/plain';
  // Kept as it is: braces in a real answer are not our templates.
  const fields = { name, status: sent.status, headers, contentType, body: sent.text, behavior: { raw: true } };
  store.tx(() => {
    // Another request may have been recorded meanwhile, so look again.
    const routes = store.listRoutes(ep.id);
    const isMain = ep.path === path && (allowedMethods(ep).includes(rc.method));
    let route = isMain ? { id: null } : routes.find((r) => r.path === path && r.methods.includes(rc.method));
    if (!route) {
      if (routes.length >= 500) throw new Error('this mock already has 500 routes');
      route = store.addRoute(ep.id, { name: 'Recorded', methods: [rc.method], path });
    }
    const scenarios = store.listScenarios(ep.id).filter((s) => s.routeId === route.id);
    const same = scenarios.find((s) => s.name === name);
    if (same) { store.updateScenario(same.id, fields); return; }
    if (scenarios.length >= 100) throw new Error('this route already has 100 answers');
    const scenario = store.addScenario(ep.id, { ...fields, routeId: route.id, active: !scenarios.length });
    if (!pairs.length) store.activateScenario(ep.id, scenario.id);
    if (pairs.length) {
      const [first, ...rest] = pairs.map(([key, value]) => ({ when: 'query', key, op: 'equals', value: String(value) }));
      store.addMatchRule(ep.id, { ...first, then: scenario.id, routeId: route.id, conditions: rest.length ? { match: 'all', items: rest } : null });
      // The recording that asks for most is tried first.
      const rules = store.listMatchRules(ep.id).filter((rule) => rule.routeId === route.id);
      const weight = (rule) => (rule.conditions && rule.conditions.items ? rule.conditions.items.length : 0);
      store.orderMatchRules([...rules].sort((a, b) => weight(b) - weight(a) || a.position - b.position).map((rule) => rule.id));
    }
  });
  return null;
}
