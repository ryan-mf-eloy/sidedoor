// The one path into the admin API, for HTTP requests and for MCP tools alike:
// match, validate, run in order, announce what changed.
import { ApiError } from './router.js';
import { ROUTES } from './specs.js';
import { ownerOf } from './owner.js';
import { validate } from '../lib/schema.js';

export function matchRoute(router, method, path) {
  const match = router.match(method, path);
  if (!match) throw new ApiError(404, 'Not found');
  if (match.methodNotAllowed) throw new ApiError(405, 'Method not allowed');
  return { ...match, spec: ROUTES[`${match.method} ${match.pattern}`] || {} };
}

function translate(error) {
  if (error instanceof ApiError) return error;
  const message = String(error && error.message || '');
  if (/FOREIGN KEY constraint failed/.test(message)) return new ApiError(400, 'A referenced item does not exist');
  if (/UNIQUE constraint failed/.test(message)) return new ApiError(409, 'That already exists');
  if (/CHECK constraint failed|datatype mismatch/.test(message)) return new ApiError(400, 'A field has an unsupported value');
  if (/database is locked|SQLITE_BUSY/.test(message)) return new ApiError(503, 'The database is busy, try again');
  return error;
}

// actor: { kind: 'ui' | 'api' | 'agent', id?, name?, client? }
export async function callRoute(ctx, method, path, { query = {}, body = {}, actor = { kind: 'api' }, limits, req, res } = {}) {
  const { handler, params, spec } = matchRoute(ctx.router, method, path);
  if (spec.body) {
    const checked = validate(spec.body, body == null ? {} : body);
    if (checked.fields) throw new ApiError(400, Object.values(checked.fields)[0] === 'Unknown field' ? 'Unknown field' : 'Validation failed', checked.fields);
    body = checked.value;
  }
  const owner = spec.owner ? ownerOf(ctx.store, spec.owner, params.id) : { endpointId: null, workspaceId: null };
  let result;
  try { result = await handler({ ctx, params, query, body, req, res, actor, limits }); }
  catch (error) { throw translate(error); }
  if (spec.entity) {
    const id = params.id && spec.action !== 'created' ? params.id : result && result.id || null;
    const endpointId = owner.endpointId || (spec.entity === 'endpoint' ? id : null);
    const workspaceId = owner.workspaceId || result && (result.workspaceId || result.workspace_id) || body && body.workspaceId || null;
    ctx.events.broadcast('change', { entity: spec.entity, action: spec.action, id, endpointId, workspaceId, actor });
  }
  return result;
}
