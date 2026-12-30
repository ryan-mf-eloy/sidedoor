// Applies a configuration file through the ordinary API handlers, so everything
// in it is validated exactly like the same change made on screen.
import { ApiError } from './router.js';
import { diffConfig, fillVariables, markApplied } from '../lib/configFile.js';

export async function applyConfig(call, store, doc, { workspaceId, prune = false, env = process.env } = {}) {
  const plan = diffConfig(store, workspaceId, doc, { prune, env });
  const missing = new Set();
  const wanted = new Map(doc.endpoints.map((ep) => [ep.slug, ep]));
  const problems = [];
  const done = [];
  for (const { slug } of [...plan.create, ...plan.update]) {
    const entry = fillVariables(wanted.get(slug), env, missing);
    try { await applyEndpoint(call, store, entry, workspaceId); done.push(entry); }
    catch (error) {
      if (!(error instanceof ApiError)) throw error;
      problems.push({ slug, error: error.message, fields: error.fields });
    }
  }
  for (const { slug } of plan.remove) await call('DELETE', `/endpoints/${store.getEndpointBySlug(slug).id}`);
  markApplied(store, workspaceId, done);
  return { ...plan, problems, missingVariables: [...missing] };
}

async function applyEndpoint(call, store, ep, workspaceId) {
  const old = store.getEndpointBySlug(ep.slug);
  if (old && old.workspace_id !== workspaceId) throw new ApiError(409, `The slug "${ep.slug}" is used in another workspace`);
  if (old && (old.type !== ep.type || old.protocol !== (ep.protocol || 'http'))) throw new ApiError(409, `"${ep.slug}" exists with another type or protocol. Delete it or use another slug`);
  // Built under a temporary slug and then swapped in, so a mistake in the file
  // leaves the working endpoint alone. History stays with the endpoint.
  const auth = ep.auth ? { enabled: true, ...ep.auth } : { enabled: false };
  const hmac = ep.signature ? { enabled: true, ...ep.signature } : { enabled: false };
  const rate = ep.rate ? { enabled: true, ...ep.rate } : { enabled: false };
  const [main, ...others] = ep.routes || [];
  const settings = {
    name: ep.name || ep.slug, ...(ep.project ? { projectName: ep.project } : {}), auth, hmac, rate, retention: ep.retention || null,
    ...(ep.type === 'inspector' && !ep.protocol ? { forwardTarget: ep.forwardTarget || null, forwardOptions: ep.forwardOptions || {}, rules: ep.rules || [], ruleMatch: ep.ruleMatch || 'all', answer: ep.answer || null, validation: ep.validation || null } : {}),
    ...(ep.realtime ? { realtime: ep.realtime } : {}), ...(ep.sdl ? { sdl: ep.sdl } : {}),
    ...(main ? { method: (main.methods || ['GET'])[0], allowedMethods: (main.methods || []).length > 1 ? main.methods : null, path: main.path, pathMode: main.pathMode || 'exact', mode: main.mode || 'single', selection: main.selection || {}, validation: main.validation || null, record: ep.record || null } : {}),
  };
  const id = old ? old.id : (await call('POST', '/endpoints', { body: { type: ep.type, name: settings.name, slug: ep.slug, workspaceId, ...(ep.protocol ? { protocol: ep.protocol, ...(ep.sdl ? { sdl: ep.sdl } : {}) } : {}), ...(main ? { path: main.path, method: settings.method } : {}) } })).id;
  try {
    await call('PATCH', `/endpoints/${id}`, { body: settings });
    if (main) {
      const before = store.getEndpoint(id);
      await fillRoute(call, id, null, main);
      for (const route of others) {
        const { scenarios, rules, ...fields } = route;
        const added = await call('POST', `/endpoints/${id}/routes`, { body: { ...fields, scenarios: [] } });
        await fillRoute(call, id, added.id, route);
      }
      // Old parts go last, once all new ones exist.
      for (const route of before.routes) await call('DELETE', `/routes/${route.id}`);
      for (const rule of before.matchRules) await call('DELETE', `/match-rules/${rule.id}`);
      for (const scenario of before.scenarios) await call('DELETE', `/scenarios/${scenario.id}`);
    }
    if (ep.protocol === 'graphql') {
      const before = store.listGraphqlFixtures(id);
      for (const fixture of ep.fixtures || []) await call('POST', `/endpoints/${id}/graphql/fixtures`, { body: fixture });
      for (const fixture of before) await call('DELETE', `/graphql-fixtures/${fixture.id}`);
    } else if (ep.protocol && ep.type === 'mock') {
      const before = store.listRealtimeScripts(id);
      for (const { steps, ...script } of ep.scripts || []) {
        const added = await call('POST', `/endpoints/${id}/realtime-scripts`, { body: script });
        for (const step of steps || []) await call('POST', `/realtime-scripts/${added.id}/steps`, { body: step });
      }
      for (const script of before) await call('DELETE', `/realtime-scripts/${script.id}`);
    }
  } catch (error) {
    if (!old) await call('DELETE', `/endpoints/${id}`);
    throw error;
  }
}

async function fillRoute(call, endpointId, routeId, route) {
  const ids = new Map();
  const list = route.scenarios && route.scenarios.length ? route.scenarios : [{ name: 'Default', body: {} }];
  for (const [i, { callbacks, ...scenario }] of list.entries()) {
    const active = scenario.active || (!list.some((s) => s.active) && i === 0);
    const added = await call('POST', `/endpoints/${endpointId}/scenarios`, { body: { ...scenario, active, ...(routeId ? { routeId } : {}) } });
    ids.set(scenario.name, added.id);
    for (const { request = {}, ...callback } of callbacks || []) {
      const { signature, auth, ...rest } = request;
      await call('POST', `/scenarios/${added.id}/events`, { body: { ...callback, request: { ...rest, ...(auth ? { auth: { enabled: true, ...auth } } : {}), ...(signature ? { hmac: { enabled: true, ...signature } } : {}) } } });
    }
  }
  for (const rule of route.rules || []) {
    if (!ids.has(rule.then)) throw new ApiError(400, `A rule of ${route.path} points to the unknown scenario "${rule.then}"`);
    await call('POST', `/endpoints/${endpointId}/match-rules`, { body: { ...rule, then: ids.get(rule.then), ...(routeId ? { routeId } : {}) } });
  }
}
