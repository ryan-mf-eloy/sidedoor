// What callbacks sent once more are filled with. A finished run keeps nothing of
// the request that caused it, so it is read from the captured request again.
import { buildEventContext } from '../lib/eventTemplate.js';
import { slugOf } from '../lib/target.js';
import { findRoute } from './mock.js';
import { viewOf } from './shown.js';

const NEEDS_DATA = /\{\{[^{}]*\b(request|response|params)\b/;
const needsData = ({ request }) => [request.url, request.payload, ...Object.values(request.headers || {})].some((text) => NEEDS_DATA.test(String(text || '')));

// → a context, or null when the callbacks need a request that is gone.
export function contextAgain(ctx, run, events) {
  const { store } = ctx;
  const ep = store.getEndpoint(run.endpointId);
  const request = run.requestId ? store.getRequest(run.requestId) : null;
  if (!ep || !request) return events.some(needsData) ? null : buildEventContext({ state: ep ? store.getState(ep.id) : {} });
  const { templates } = viewOf(ctx, ep, { ...request, rawBody: request.body, bodyObj: undefined });
  const subpath = request.path.split('?')[0].replace(new RegExp(`^/*${slugOf(request.path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), '') || '/';
  const found = findRoute(ep, request.method, subpath);
  return buildEventContext({
    params: found && found.params || {}, state: store.getState(ep.id),
    request: { method: request.method, path: request.path, subpath, headers: templates.headers, query: templates.query, body: templates.rawBody },
    response: { status: request.responseStatus || request.status, headers: request.responseHeaders, body: request.responseBody },
  });
}
