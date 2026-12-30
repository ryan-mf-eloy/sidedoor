// Managing agents: for the person using Sidedoor, never for the agents.
import { ApiError } from './router.js';
import { PRESETS, SCOPES } from '../mcp/policy.js';
import { clientCatalogue, install } from '../mcp/clients.js';

export function addAgentRoutes(r) {
  const known = (agent) => { if (!agent) throw new ApiError(404, 'Agent not found'); return agent; };
  const checkWorkspaces = (ctx, ids) => { for (const id of ids || []) if (!ctx.store.getWorkspace(id)) throw new ApiError(400, 'Unknown workspace', { workspaces: 'Not found' }); };

  r.get('/agents', ({ ctx }) => ({ stopped: ctx.agents.stopped, agents: ctx.agents.list() }));
  r.get('/agents/options', ({ ctx }) => ({ presets: PRESETS, scopes: SCOPES, clients: clientCatalogue(ctx) }));
  r.get('/agents/audit', ({ ctx, query }) => ctx.agents.audit(query));
  r.post('/agents', ({ ctx, body }) => { checkWorkspaces(ctx, body.workspaces); return ctx.agents.create(body); });
  r.post('/agents/stop', ({ ctx, body }) => { ctx.agents.setStopped(body.stopped); return { stopped: ctx.agents.stopped }; });
  r.post('/agents/install', async ({ ctx, body }) => {
    try { return await install(body.client, { dryRun: body.dryRun !== false, agentId: body.agentId, ctx }); }
    catch (error) { throw new ApiError(400, error.message); }
  });
  r.patch('/agents/:id', ({ ctx, params, body }) => { checkWorkspaces(ctx, body.workspaces); return known(ctx.agents.update(params.id, body)); });
  r.post('/agents/:id/rotate', ({ ctx, params }) => known(ctx.agents.rotate(params.id)));
  r.delete('/agents/:id', ({ ctx, params }) => { known(ctx.agents.revoke(params.id)); return { ok: true }; });
  r.get('/approvals', ({ ctx, query }) => ctx.agents.listApprovals(query.status));
  r.post('/approvals/:id/decision', ({ ctx, params, body, actor }) => {
    // Decisions belong on the screen, where the person sees what they approve.
    if (actor.kind !== 'ui') throw new ApiError(403, 'Decide in the Sidedoor window');
    const approval = ctx.agents.decide(params.id, body.decision);
    if (!approval) throw new ApiError(409, 'This request was already decided or has expired');
    return approval;
  });
  // The command-line bridge asks for access on first use.
  r.post('/pairing', ({ ctx, body }) => {
    const pairing = ctx.agents.requestPairing(body);
    if (!pairing) throw new ApiError(429, 'Too many agents are waiting for approval. Decide on them in Sidedoor first.');
    return pairing;
  });
}
