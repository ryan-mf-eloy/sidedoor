// What a running test asks a mock to do. Kept in memory only, so the setup of the
// mock is never changed and nothing is left over when the test ends.
const main = (routeId) => routeId || 'main';
const of = (ctx, endpointId) => { if (!ctx.forced.has(endpointId)) ctx.forced.set(endpointId, { answers: new Map(), failures: 0, status: 500 }); return ctx.forced.get(endpointId); };

export const forceScenario = (ctx, endpointId, routeId, scenarioId) => { of(ctx, endpointId).answers.set(main(routeId), scenarioId); };
export const forceFailures = (ctx, endpointId, times, status = 500) => { Object.assign(of(ctx, endpointId), { failures: times, status }); };
export const release = (ctx, endpointId) => { if (endpointId) ctx.forced.delete(endpointId); else ctx.forced.clear(); };

export const forcedScenario = (ctx, endpointId, routeId) => { const found = ctx.forced && ctx.forced.get(endpointId); return found ? found.answers.get(main(routeId)) : undefined; };
// The status to fail with, or 0.
export function forcedFailure(ctx, endpointId) {
  const found = ctx.forced && ctx.forced.get(endpointId);
  if (!found || found.failures < 1) return 0;
  found.failures--;
  return found.status;
}
