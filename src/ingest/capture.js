// Store first, answer second. A provider only treats a delivery as done when it
// gets a success status, so a request that could not be stored must not get one.
import { isUtf8 } from 'node:buffer';

export const requestSummary = ({ body, bodyBase64, headers, responseBody, responseHeaders, rawHeaders, ...rest }) => ({
  ...rest, bodyPreview: body == null ? null : body.slice(0, 200),
});

export function createRecorder(ctx, ep, base, respond) {
  let pending = null;
  const store = (write) => {
    try { return write(); }
    catch (error) {
      const message = String(error && error.message || error);
      // eslint-disable-next-line no-console
      console.error('[sidegate] capture failed:', message);
      ctx.events.broadcast('capture_error', { endpointId: ep.id, message });
      return null;
    }
  };
  const insert = (fields) => store(() => ctx.store.tx(() => {
    const mark = base.tag ? ctx.tags.get(base.tag) : null;
    const row = ctx.store.insertRequest({ ...base, ...(mark ? { replayOf: mark.from } : {}), ...fields });
    if (mark) mark.id = row.id;
    ctx.store.bumpActivity(ep.id, base.receivedAt);
    return row;
  }));
  const unavailable = () => {
    respond(503, { 'Content-Type': 'application/json', 'Retry-After': '5' }, JSON.stringify({ error: 'request could not be stored' }));
    return null;
  };

  const record = (status, headers, body, { alreadySent = false, ...extra } = {}) => {
    const response = {};
    if (Buffer.isBuffer(body) && !isUtf8(body)) response.responseRaw = body;
    const fields = { status, responseStatus: status, durationMs: Date.now() - base.receivedAt, ...response, ...extra };
    const row = pending ? store(() => ctx.store.finishRequest(pending.id, fields)) : insert(fields);
    if (!row && !pending) return unavailable();
    if (!alreadySent) respond(status, headers, body);
    if (row) ctx.events.broadcast(pending ? 'request_updated' : 'request', { endpointId: ep.id, request: requestSummary(row) });
    return row || pending;
  };

  // For answers that take a while: the request shows up at once and is
  // completed by the later record() call. Returns false when it cannot be
  // stored, after answering the sender.
  record.begin = (extra = {}) => {
    pending = insert({ status: 0, outcome: 'pending', ...extra });
    if (!pending) { unavailable(); return false; }
    ctx.events.broadcast('request', { endpointId: ep.id, request: requestSummary(pending) });
    return true;
  };
  return record;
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
  return label(body.type) || label(body.event) || label(body.event_type) || label(body.action)
    || nested.map((item) => label(item.event_type) || label(item.type)).find(Boolean) || null;
}

// The fields every captured HTTP request shares.
export function captureBase(ep, rc) {
  return {
    tag: rc.tag, endpointId: ep.id, method: rc.method, path: rc.path, ip: rc.ip, size: rc.size, receivedAt: rc.receivedAt,
    contentType: rc.contentType, headers: rc.headers, query: rc.query, body: rc.rawBody,
    bodyRaw: rc.bodyExact ? null : rc.rawBytes, rawHeaders: rc.rawHeaders, rawQuery: rc.rawQuery,
  };
}
