// Store first, answer second. A provider only treats a delivery as done when it
// gets a success status, so a request that could not be stored must not get one.
export function createRecorder(ctx, ep, base, respond) {
  return (status, headers, body, extra = {}) => {
    let row;
    try {
      row = ctx.store.tx(() => {
        const saved = ctx.store.insertRequest({ ...base, status, responseStatus: status, ...extra });
        ctx.store.bumpActivity(ep.id, base.receivedAt);
        return saved;
      });
    } catch (error) {
      const message = String(error && error.message || error);
      // eslint-disable-next-line no-console
      console.error('[sidedoor] capture failed:', message);
      ctx.events.broadcast('capture_error', { endpointId: ep.id, message });
      respond(503, { 'Content-Type': 'application/json', 'Retry-After': '5' }, JSON.stringify({ error: 'request could not be stored' }));
      return null;
    }
    respond(status, headers, body);
    ctx.events.broadcast('request', { endpointId: ep.id, request: row });
    return row;
  };
}

const LABEL_LIMIT = 200;
function label(value) {
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, LABEL_LIMIT);
  return typeof value === 'number' ? String(value) : null;
}

// Event name shown in the feed. Providers either put it at the top level
// (Stripe, Shopify) or inside an `event` object (PagerDuty, RevenueCat).
export function eventLabelFor(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const nested = [body.event, body.subscription].filter((item) => item && typeof item === 'object' && !Array.isArray(item));
  return label(body.type) || label(body.event) || label(body.event_type)
    || nested.map((item) => label(item.event_type) || label(item.type)).find(Boolean) || null;
}
