// Applies a configuration file through the ordinary API handlers, so everything
// in it is validated exactly like the same change made on screen.
import { ApiError } from './router.js';
import { UNSET, clearUnset, diffConfig, fillVariables, markApplied, testChanges, workflowChanges } from '../lib/configFile.js';

export async function applyConfig(call, store, doc, { workspaceId, prune = false, env = process.env } = {}) {
  const plan = diffConfig(store, workspaceId, doc, { prune, env });
  const missing = new Set();
  const wanted = new Map(doc.endpoints.map((ep) => [ep.slug, ep]));
  const problems = [...plan.problems];
  const done = [];
  for (const { slug } of [...plan.create, ...plan.update].filter((item) => !item.kind)) {
    const entry = fillVariables(wanted.get(slug), env, missing);
    try { await atomically(store, () => applyEndpoint(call, store, entry, workspaceId)); done.push(entry); }
    catch (error) {
      if (!(error instanceof ApiError)) throw error;
      problems.push({ slug, error: error.message, fields: error.fields });
    }
  }
  // Tests come last: they speak about the endpoints above.
  const tests = testChanges(store, workspaceId, doc, { prune: prune && !problems.length, env, missing });
  store.tx(() => { for (const item of [...tests.create, ...tests.update, ...tests.remove]) item.apply(); });
  // Then the workflows, which put those tests in order. Nothing of one that has a mistake is kept.
  const workflows = workflowChanges(store, workspaceId, doc, { prune: prune && !problems.length, env, missing });
  for (const { slug, request: [method, path, body] } of [...workflows.create, ...workflows.update, ...workflows.remove]) {
    try { await call(method, path, { body }); } catch (error) { if (!(error instanceof ApiError)) throw error; problems.push({ slug, error: error.message, fields: error.fields }); }
  }
  // Those may only have been wrong because of what they speak about.
  for (const item of workflows.problems) if (!problems.some((other) => other.slug === item.slug)) problems.push(item);
  // Nothing is deleted on the strength of a file that has mistakes.
  if (problems.length) plan.remove = [];
  for (const { slug } of plan.remove.filter((item) => !item.kind)) await call('DELETE', `/endpoints/${store.getEndpointBySlug(slug).id}`);
  markApplied(store, workspaceId, done);
  return { ...plan, problems, missingVariables: [...missing] };
}

// All of an endpoint changes, or nothing. The handlers used here never wait for
// anything outside this process, so no other request runs inside the transaction;
// if one ever does, that is a mistake to notice rather than to hide.
async function atomically(store, work) {
  let elapsed = false;
  const tick = setImmediate(() => { elapsed = true; });
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const result = await work();
    if (elapsed) throw new Error('applying a file must not wait for anything');
    store.db.exec('COMMIT');
    return result;
  } catch (error) {
    store.db.exec('ROLLBACK');
    throw error;
  } finally { clearImmediate(tick); }
}

// Secrets whose variable is not set stay as they are.
function keepSecrets(values, stored) {
  if (!values) return values;
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === UNSET ? (stored && stored[key]) || '' : value]));
}

async function applyEndpoint(call, store, ep, workspaceId) {
  const old = store.getEndpointBySlug(ep.slug);
  if (old && old.workspace_id !== workspaceId) throw new ApiError(409, `The slug "${ep.slug}" is used in another workspace`);
  if (old && (old.type !== ep.type || old.protocol !== (ep.protocol || 'http'))) throw new ApiError(409, `"${ep.slug}" exists with another type or protocol. Delete it or use another slug`);
  const stored = old ? store.getEndpoint(old.id) : null;
  const auth = ep.auth ? { enabled: true, ...keepSecrets(ep.auth, stored && stored.config.auth) } : { enabled: false };
  const hmac = ep.signature ? { enabled: true, ...keepSecrets(ep.signature, stored && stored.config.hmac) } : { enabled: false };
  const rate = ep.rate ? { enabled: true, ...ep.rate } : { enabled: false };
  const [main, ...others] = ep.routes || [];
  const settings = {
    name: ep.name || ep.slug, ...(ep.project ? { projectName: ep.project } : {}), auth, hmac, rate, retention: ep.retention || null,
    ...(ep.type === 'inspector' && !ep.protocol ? { forwardTarget: ep.forwardTarget || null, forwardOptions: ep.forwardOptions || {}, rules: ep.rules || [], ruleMatch: ep.ruleMatch || 'all', answer: ep.answer || null, validation: ep.validation || null } : {}),
    ...(ep.realtime ? { realtime: ep.realtime } : {}), ...(ep.sdl ? { sdl: ep.sdl } : {}),
    ...(main ? { method: (main.methods || ['GET'])[0], allowedMethods: (main.methods || []).length > 1 ? main.methods : null, path: main.path, pathMode: main.pathMode || 'exact', mode: main.mode || 'single', selection: main.selection || {}, validation: main.validation || null, record: ep.record || null } : {}),
  };
  const id = old ? old.id : (await call('POST', '/endpoints', { body: { type: ep.type, name: settings.name, slug: ep.slug, workspaceId, ...(ep.protocol ? { protocol: ep.protocol, ...(ep.sdl ? { sdl: ep.sdl } : {}) } : {}), ...(main ? { path: main.path, method: settings.method } : {}) } })).id;
  if (main && stored) {
    for (const route of stored.routes) store.deleteRoute(route.id);
    for (const rule of stored.matchRules) store.deleteMatchRule(rule.id);
  }
  await call('PATCH', `/endpoints/${id}`, { body: clearUnset(settings) });
  if (main) {
    // The first scenario of a new mock is replaced by those of the file.
    const before = store.getEndpoint(id).scenarios;
    const secrets = new Map(stored ? [stored, ...stored.routes].flatMap((route) => route.scenarios.flatMap((s) => s.events.map((e) => [`${route.path}|${s.name}|${e.name}`, e.request]))) : []);
    await fillRoute(call, id, null, main, secrets);
    for (const scenario of before) store.deleteScenario(scenario.id);
    for (const route of others) {
      const { scenarios, rules, ...fields } = route;
      const added = await call('POST', `/endpoints/${id}/routes`, { body: clearUnset({ ...fields, scenarios: [] }) });
      await fillRoute(call, id, added.id, route, secrets);
    }
  }
  if (ep.protocol === 'graphql') {
    for (const fixture of store.listGraphqlFixtures(id)) await call('DELETE', `/graphql-fixtures/${fixture.id}`);
    for (const fixture of ep.fixtures || []) await call('POST', `/endpoints/${id}/graphql/fixtures`, { body: clearUnset(fixture) });
  } else if (ep.protocol && ep.type === 'mock') {
    for (const script of store.listRealtimeScripts(id)) await call('DELETE', `/realtime-scripts/${script.id}`);
    for (const { steps, ...script } of ep.scripts || []) {
      const added = await call('POST', `/endpoints/${id}/realtime-scripts`, { body: clearUnset(script) });
      for (const step of steps || []) await call('POST', `/realtime-scripts/${added.id}/steps`, { body: clearUnset(step) });
    }
  }
}

async function fillRoute(call, endpointId, routeId, route, secrets) {
  const ids = new Map();
  const names = (route.scenarios || []).map((s) => s.name);
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new ApiError(400, `Two scenarios of ${route.path} are named "${twice}"`);
  const list = route.scenarios && route.scenarios.length ? route.scenarios : [{ name: 'Default', body: {} }];
  for (const [i, { callbacks, ...scenario }] of list.entries()) {
    const active = scenario.active || (!list.some((s) => s.active) && i === 0);
    const added = await call('POST', `/endpoints/${endpointId}/scenarios`, { body: clearUnset({ ...scenario, active, ...(routeId ? { routeId } : {}) }) });
    ids.set(scenario.name, added.id);
    for (const { request = {}, ...callback } of callbacks || []) {
      const { signature, auth, ...rest } = request;
      const known = secrets.get(`${route.path}|${scenario.name}|${callback.name}`) || {};
      await call('POST', `/scenarios/${added.id}/events`, { body: clearUnset({ ...callback, request: { ...rest, ...(auth ? { auth: { enabled: true, ...keepSecrets(auth, known.auth) } } : {}), ...(signature ? { hmac: { enabled: true, ...keepSecrets(signature, known.hmac) } } : {}) } }) });
    }
  }
  for (const rule of route.rules || []) {
    if (!ids.has(rule.then)) throw new ApiError(400, `A rule of ${route.path} points to the unknown scenario "${rule.then}"`);
    await call('POST', `/endpoints/${endpointId}/match-rules`, { body: { ...rule, then: ids.get(rule.then), ...(routeId ? { routeId } : {}) } });
  }
}
