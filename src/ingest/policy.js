// Access rules shared by webhooks, HTTP mocks and GraphQL over HTTP.
import { verifyAuth, failStatus } from '../lib/auth.js';
import { verify as verifyHmac } from '../lib/hmac.js';
import { clampStatus } from './status.js';
import { problemsWith } from '../lib/jsonSchema.js';

// → null when there is no schema or the body fits it.
export function checkSchema(validation, rc) {
  if (!validation || !validation.schema) return null;
  const problems = problemsWith(validation.schema, rc.bodyObj === undefined ? null : rc.bodyObj);
  return problems.length ? { reject: !!validation.reject, problems, note: `schema: ${problems.slice(0, 3).join('; ')}`.slice(0, 500) } : null;
}

// → { signature, refusal: null | { status, headers, error, extra } }
export function checkAccess(ctx, ep, rc) {
  const cfg = ep.config;
  const auth = verifyAuth(cfg.auth, { headers: rc.headers, query: rc.query });
  if (!auth.ok) {
    return { signature: null, refusal: { kind: 'auth', status: failStatus(cfg.auth), headers: {}, body: { error: 'unauthorized', reason: auth.reason }, extra: { outcome: 'unauthorized', note: auth.reason } } };
  }
  let signature = null;
  let note = null;
  if (cfg.hmac.enabled) {
    const checked = verifyHmac(cfg.hmac, { headers: rc.headers, rawBody: rc.rawBytes, query: rc.query, form: rc.form, urls: rc.publicUrls, now: rc.receivedAt });
    signature = checked.result;
    note = checked.reason || null;
    if (checked.result === 'invalid' && cfg.hmac.reject) {
      return { signature, refusal: { kind: 'signature', status: 401, headers: {}, body: { error: 'invalid signature' }, extra: { outcome: 'unauthorized', signature, note } } };
    }
  }
  if (cfg.rate.enabled) {
    const limit = ctx.rateLimiter.check(ep.id, cfg.rate, { ip: rc.ip, headers: rc.headers }, rc.receivedAt);
    if (!limit.allowed) {
      const headers = cfg.rate.retryAfter && limit.retryAfter ? { 'Retry-After': String(limit.retryAfter) } : {};
      // Floods are counted, not archived: the body is left out.
      return { signature, refusal: { kind: 'rate', status: clampStatus(cfg.rate.status, 429), headers, body: { error: 'rate_limited', retryAfter: limit.retryAfter }, extra: { outcome: 'rate_limited', signature, body: null, bodyRaw: null } } };
    }
  }
  return { signature, note: signature === 'invalid' ? note : null, refusal: null };
}
