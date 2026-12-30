// Where a request would really end up, followed through our own endpoints. Used to
// ask a person first, and to hold a run to what was allowed.
// api: { ctx, inside(workspaceId) }
import { isLoopbackHost, slugOf } from '../lib/target.js';

export const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
export const isLocal = (url) => { try { return isLoopbackHost(new URL(url).hostname); } catch { return false; } };

export const scenariosOf = (ep) => [ep, ...(ep.routes || [])].flatMap((route) => route.scenarios || []);

// Whether an address is our own traffic port, and which endpoint it leads to.
// A template in the endpoint's place could lead anywhere, so it leads to none.
export function ownAddress(url, api) {
  let parsed;
  try { parsed = new URL(url.replace(/\{\{[^{}]*\}\}/g, '\u0001')); } catch { return null; }
  if (!isLoopbackHost(parsed.hostname) || (Number(parsed.port) || 80) !== Number(api.ctx.ingestPort)) return null;
  const slug = slugOf(parsed.pathname);
  return { endpoint: /%01/.test(slug) ? null : api.ctx.store.getEndpointBySlug(slug) };
}

// Where a request to this endpoint may end up besides Sidegate itself, followed
// through other endpoints of ours that pass it on.
export function destinationsOf(ep, api, seen = new Set()) {
  if (seen.has(ep.id)) return [];
  seen.add(ep.id);
  const out = [];
  const forward = ep.forwardTarget || ep.forward_target;
  if (forward) out.push(forward);
  if (ep.record && ep.record.mode !== 'off') out.push(ep.record.target);
  for (const scenario of scenariosOf(ep)) for (const event of scenario.events || []) if (event.enabled) out.push(event.request.url);
  return [...new Set(out.flatMap((url) => reaches(url, api, seen)))];
}
export function reaches(url, api, seen) {
  if (!isLocal(url)) return [originOf(url) || url.slice(0, 200)];
  const own = ownAddress(url, api);
  if (!own) return [];
  if (!own.endpoint) return ['an unknown endpoint of Sidegate'];
  if (!api.inside(own.endpoint.workspace_id)) return ['an endpoint in another workspace'];
  return destinationsOf(api.ctx.store.getEndpoint(own.endpoint.id), api, seen);
}
// Places that are no address: another workspace or an unknown endpoint. A person
// decides on these each time, whatever the agent may do otherwise.
export const crosses = (out) => out.some((place) => !/^https?:/.test(place));
