// Mock pipeline: enforce auth + rate limiting, resolve the scenario (matching
// rule override → sequential rotation → active), apply the artificial delay,
// and return the configured response while capturing the request.
import { resolveScenarioRule } from '../lib/match.js';
import { clampStatus } from './status.js';
import { captureBase, createRecorder } from './capture.js';
import { checkAccess } from './policy.js';
import { allowedMethods, methodMatches, pathMatches, renderScenarioBody } from '../lib/mockPath.js';
import { buildEventContext } from '../lib/eventTemplate.js';

const JSON_H = { 'Content-Type': 'application/json' };
const MAX_DELAY = 60000;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function scenarioHeaders(sc) {
  const h = { ...(sc.headers || {}) };
  const hasCT = Object.keys(h).some((k) => k.toLowerCase() === 'content-type');
  if (!hasCT) h['Content-Type'] = sc.contentType || 'application/json';
  return h;
}

export function pickScenario(store, ep, mctx) {
  const scenarios = ep.scenarios || store.listScenarios(ep.id);
  if (!scenarios.length) return { scenario: null };
  const hit = resolveScenarioRule(ep.matchRules || store.listMatchRules(ep.id), mctx);
  if (hit) {
    const sc = scenarios.find((s) => s.id === hit.scenarioId);
    if (sc) return { scenario: sc, ruleId: hit.ruleId, source: 'rule' };
  }
  if (ep.mode === 'sequence') {
    const idx = store.advanceSeqCursor(ep.id, scenarios.length);
    return { scenario: scenarios[idx], source: 'sequence' };
  }
  return { scenario: scenarios.find((s) => s.active) || scenarios[0], source: 'active' };
}

export async function handleMock(ctx, ep, rc, respond) {
  const store = ctx.store;
  const record = createRecorder(ctx, ep, captureBase(ep, rc), respond);

  // 0. Method + path must match this mock's configured shape (exact or prefix).
  if (!methodMatches(ep, rc.method)) {
    const allow = allowedMethods(ep).join(', ') || ep.method || '';
    record(405, { ...JSON_H, Allow: allow }, JSON.stringify({ error: 'method_not_allowed', expected: allow }), { outcome: 'unmatched', eventLabel: 'Method not allowed' });
    return;
  }
  if (ep.path && !pathMatches(ep, rc.subpath || '/')) {
    record(404, JSON_H, JSON.stringify({ error: 'not_found', expected: ep.path, pathMode: ep.path_mode || 'exact' }), { outcome: 'unmatched', eventLabel: 'Path not found' });
    return;
  }

  // 1. Auth, signature and rate limit
  const { signature, refusal } = checkAccess(ctx, ep, rc);
  if (refusal) {
    const body = JSON.stringify(refusal.body);
    record(refusal.status, { ...JSON_H, ...refusal.headers }, body, { eventLabel: refusal.kind === 'rate' ? 'Rate limited' : 'Unauthorized', ...refusal.extra, responseBody: body });
    return;
  }

  // 2. Scenario resolution
  const mctx = { method: rc.method, path: rc.path, subpath: rc.subpath, headers: rc.headers, query: rc.query, bodyObj: rc.bodyObj };
  const { scenario, ruleId } = pickScenario(store, ep, mctx);
  if (!scenario) {
    record(200, JSON_H, JSON.stringify({}), { outcome: 'mock', eventLabel: 'No scenario', responseBody: '{}' });
    return;
  }

  // 3. Delay
  const delay = Math.min(Math.max(0, Number(scenario.delay) || 0), MAX_DELAY);
  if (delay > 0) {
    if (!record.begin({ scenarioId: scenario.id, eventLabel: scenario.name })) return;
    await sleep(delay);
  }

  // 4. Respond with the scenario
  const st = clampStatus(scenario.status, 200);
  const headers = scenarioHeaders(scenario);
  const body = scenario.body == null ? '' : renderScenarioBody(String(scenario.body), mctx);
  const captured = record(st, headers, body, {
    responseHeaders: headers, responseBody: body,
    outcome: 'mock', signature, ruleId: ruleId || null, scenarioId: scenario.id, eventLabel: scenario.name,
  });
  if (!captured) return;
  // The response has been written and its valid call captured before event
  // work begins. Scheduling only persists jobs and wakes the dispatcher; it
  // never waits for an outbound connection on the mock request path.
  try {
    const scenarioEvents = store.listScenarioEvents(scenario.id).filter((event) => event.enabled);
    const run = store.createEventRun({
      endpointId: ep.id,
      scenarioId: scenario.id,
      requestId: captured.id,
      source: 'ingest',
      events: scenarioEvents,
      context: buildEventContext({
        request: {
          method: rc.method, path: rc.path, subpath: rc.subpath, headers: rc.headers,
          query: rc.query, body: rc.rawBody, bodyJson: rc.bodyObj,
        },
        response: { status: st, headers, body },
      }),
    });
    if (run) {
      ctx.events.broadcast('delivery', { endpointId: ep.id, run });
      if (ctx.dispatcher) ctx.dispatcher.wake();
    }
  } catch (error) {
    // A queue persistence problem must not replace a response that was already
    // delivered successfully. The error is intentionally not enriched with
    // request data, which may contain credentials.
    // eslint-disable-next-line no-console
    console.error('[sidedoor] event scheduling error:', error && error.message || error);
  }
}
