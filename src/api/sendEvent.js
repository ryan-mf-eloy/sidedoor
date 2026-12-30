// Sends an event the way its provider would: fresh ids, right headers, valid
// signature. The destination is one of our endpoints or any address.
import { randomUUID } from 'node:crypto';
import { ApiError } from './router.js';
import { HMAC_PRESETS, buildOutboundHmacHeaders } from '../lib/hmac.js';
import { eventText, findEvent } from '../lib/eventCatalog.js';
import { multiMap } from '../lib/body.js';
import { TemplateError, isJsonType, render } from '../lib/template.js';
import { sendRequest } from '../lib/proxy.js';
import { TAG_HEADER, slugOf, targetProblem } from '../lib/target.js';

// What would be sent: the event of the catalogue, or a given body.
export function renderEvent({ provider, type, body, headers = {}, query = {}, literal = false, find }) {
  const found = provider ? findEvent(provider, type) : null;
  if (provider && !found) throw new ApiError(400, 'Unknown provider', { provider: 'Not in the catalogue' });
  if (type && found && !found.event && body === undefined) throw new ApiError(400, 'Unknown event', { type: `Known: ${found.provider.events.map((e) => e.type).join(', ')}` });
  const event = found && found.event || {};
  const extra = { 'Content-Type': 'application/json', 'User-Agent': 'Sidegate', ...event.headers, ...headers };
  const params = new URLSearchParams();
  let payload;
  try {
    for (const [key, value] of Object.entries({ ...event.query, ...query })) params.set(key, render(String(value), { find }, { strict: true }));
    const context = { request: { query: multiMap(params) }, find };
    payload = literal ? body : render(body !== undefined ? body : event.body ? eventText(event.body) : '{"type":"sidegate.test"}', context, { json: isJsonType(extra['Content-Type']), strict: true });
  } catch (error) { if (error instanceof TemplateError) throw new ApiError(400, error.message, { body: error.message }); throw error; }
  return { found, payload, params, extra };
}

export async function sendProviderEvent(ctx, { provider, type, endpointId, target, body, headers = {}, query = {}, secret, sign = true, method = 'POST', path = '', authenticate = true, literal = false, tamper = false, find, signedAgoMs = 0 }) {
  const { found, payload, params, extra } = renderEvent({ provider, type, body, headers, query, literal, find });
  const ep = endpointId ? ctx.store.getEndpoint(endpointId) : null;
  if (endpointId && !ep) throw new ApiError(404, 'Endpoint not found');
  if (!ep && !target) throw new ApiError(400, 'Choose an endpoint or an address', { target: 'Required' });
  if (ep && !['http', 'graphql'].includes(ep.protocol)) throw new ApiError(400, 'This endpoint does not take HTTP requests');
  const to = target || `http://127.0.0.1:${ctx.ingestPort}/${ep.slug}${path}`;
  // The path of a test may not climb out of the endpoint it is for.
  if (ep && !target && (path && !path.startsWith('/') || slugOf(new URL(to).pathname) !== ep.slug)) throw new ApiError(400, 'The path must start with / and stay inside the endpoint', { path: 'Not valid' });
  const problem = targetProblem(to, { adminPort: ctx.adminPort });
  if (problem) throw new ApiError(400, problem, { target: problem });

  const own = ep && !target;
  const { auth, hmac } = ep ? ep.config : {};
  if (own && authenticate && auth.enabled) {
    if (auth.method === 'bearer') extra[auth.header || 'Authorization'] = `Bearer ${auth.token}`;
    if (auth.method === 'basic') extra.Authorization = `Basic ${Buffer.from(`${auth.user}:${auth.pass}`).toString('base64')}`;
    if (auth.method === 'apikey') { if (auth.apiKeyLoc === 'query') params.set(auth.apiKeyName, auth.token); else extra[auth.apiKeyName] = auth.token; }
  } else if (found && found.provider.auth && secret) extra[found.provider.auth.apiKeyName] = secret;
  const search = params.size ? `?${params}` : '';
  const signing = secret && found && found.provider.signature ? { enabled: true, provider: found.provider.signature, secret }
    : ep && hmac.enabled && hmac.secret ? hmac : null;
  let signed = false;
  if (sign && signing && HMAC_PRESETS[signing.provider] && HMAC_PRESETS[signing.provider].scheme !== 'discord') {
    Object.assign(extra, buildOutboundHmacHeaders(signing, { body: payload, url: to + search, query: Object.fromEntries(params), now: Date.now() - signedAgoMs }));
    signed = true;
  }
  const tag = randomUUID();
  if (own) { ctx.tags.set(tag, { from: 'test', id: null }); extra[TAG_HEADER] = tag; }
  const sent = await sendRequest({ target: to, method, extraHeaders: extra, body: Buffer.from(tamper ? `${payload} ` : payload), rawQuery: search, adminPort: ctx.adminPort, timeoutMs: 65_000 });
  const { id = null } = ctx.tags.get(tag) || {};
  const captured = own && id ? ctx.store.getRequest(id) : null;
  ctx.tags.delete(tag);
  return {
    ok: sent.ok, status: sent.ok ? sent.status : null, error: sent.error, durationMs: sent.durationMs, target: sent.target, signed, sentBody: payload, sentHeaders: extra,
    headers: sent.headers, body: sent.text == null ? null : sent.text.slice(0, 40_000), requestId: captured ? captured.id : null, outcome: captured ? captured.outcome : null, signature: captured ? captured.signature : null,
  };
}
