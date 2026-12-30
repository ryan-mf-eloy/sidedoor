// Ingest dispatch. Every request to the funnel-exposed port lands here: resolve
// the endpoint by its first path segment (globally-unique slug), read the body,
// and hand off to the webhook or mock pipeline.
import { multiMap, readableBody } from '../lib/body.js';
import { isLoopbackHost } from '../lib/target.js';
import { captureBase, eventLabelFor, requestSummary } from './capture.js';
import { verifyAuth } from '../lib/auth.js';
import { HOP_HEADER, MAX_HOPS, TAG_HEADER, hopCount, slugOf } from '../lib/target.js';
import { BodyBudget, readBody } from './body.js';
import { handleWebhook } from './webhook.js';
import { findRoute, handleMock } from './mock.js';
import { handleGraphqlHttp } from './graphql.js';

// X-Forwarded-For is only believed from a proxy on this machine (Tailscale
// Funnel) or when SIDEGATE_TRUST_PROXY says one is in front; anyone else could
// use it to dodge per-IP limits.
export function clientAddress(req, config) {
  const plain = (value) => String(value || '').replace(/^::ffff:/, '').replace(/^::1$/, '127.0.0.1');
  const peer = plain(req.socket && req.socket.remoteAddress);
  const forwarded = req.headers && req.headers['x-forwarded-for'];
  if (forwarded && (config.trustProxy || isLoopbackHost(peer))) return { ip: plain(String(forwarded).split(',')[0].trim()), proxied: true };
  return { ip: peer, proxied: false };
}

// Requests that will be refused anyway keep a body only when it is small enough
// to be useful for debugging; larger ones are never buffered.
const UNAUTHENTICATED_BODY_LIMIT = 64 * 1024;
// Wrong credentials per address and minute before attempts stop being checked.
const AUTH_FAILURES = { enabled: true, limit: 60, burst: 0, window: 'minute', key: 'ip' };

function answersOptions(ctx, url) {
  const ep = ctx.store.getEndpointForTraffic(slugOf(url.pathname));
  if (!ep || ep.type !== 'mock' || ep.protocol !== 'http') return false;
  const found = findRoute(ep, 'OPTIONS', `/${url.pathname.split('/').filter(Boolean).slice(1).join('/')}`);
  return !!(found && found.route && found.route.methods.includes('OPTIONS'));
}

export function createIngestHandler(ctx) {
  const budget = ctx.bodyBudget || (ctx.bodyBudget = new BodyBudget(ctx.config.maxInflightBytes));
  return async (req, res) => {
    const respond = (status, headers, body) => {
      if (res.writableEnded) return;
      const h = { ...(headers || {}) };
      const own = new Set(Object.keys(h).map((name) => name.toLowerCase()));
      if (!own.has('access-control-allow-origin')) h['Access-Control-Allow-Origin'] = '*';
      if (!own.has('access-control-expose-headers')) h['Access-Control-Expose-Headers'] = 'Allow,Retry-After';
      // Text beyond Latin-1 travels as UTF-8 bytes; Node refuses it otherwise.
      for (const [name, value] of Object.entries(h)) if (typeof value === 'string' && /[^\x00-\xff]/.test(value)) h[name] = Buffer.from(value, 'utf8').toString('latin1');
      res.writeHead(status, h);
      res.end(body == null ? undefined : body);
    };

    let url;
    // A fixed base: a hostile Host or a path starting with // must not change
    // which endpoint is meant.
    try { url = new URL(`http://ingest${String(req.url).replace(/^\/*/, '/')}`); }
    catch { return respond(400, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'bad request' })); }

    // CORS preflight, answered without capture. Other OPTIONS requests, such as the
    // handshake of CloudEvents, are traffic; so are preflights a mock has a route for.
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method'] && !answersOptions(ctx, url)) {
      return respond(204, {
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,QUERY,OPTIONS',
        'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*',
        'Access-Control-Max-Age': '600',
      });
    }

    // Set by Sidegate itself, to know which request came of a test it sent.
    const tag = req.headers[TAG_HEADER];
    if (tag && ctx.tags.has(tag)) {
      delete req.headers[TAG_HEADER];
      const at = req.rawHeaders.findIndex((name, i) => i % 2 === 0 && name.toLowerCase() === TAG_HEADER);
      req.rawHeaders.splice(at, 2);
    }
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      return respond(200, { 'Content-Type': 'application/json' }, JSON.stringify({ service: 'sidegate-ingest', hint: 'POST to /<slug>' }));
    }

    const slug = slugOf(url.pathname);
    const ep = ctx.store.getEndpointForTraffic(slug);
    if (!ep) {
      return respond(404, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'no endpoint for /' + slug }));
    }

    const jsonHeaders = { 'Content-Type': 'application/json' };
    if (hopCount(req.headers) > MAX_HOPS) {
      return respond(508, jsonHeaders, JSON.stringify({ error: 'forwarding loop detected', header: HOP_HEADER }));
    }

    const receivedAt = Date.now();
    const { ip, proxied } = clientAddress(req, ctx.config);
    const query = multiMap(url.searchParams);
    const authenticated = verifyAuth(ep.config.auth, { headers: req.headers, query }).ok;
    if (!authenticated && !ctx.rateLimiter.check(`auth:${ep.id}`, AUTH_FAILURES, { ip }, receivedAt).allowed) {
      req.resume();
      return respond(429, { ...jsonHeaders, 'Retry-After': '60' }, JSON.stringify({ error: 'too many failed attempts' }));
    }
    const cap = authenticated ? ctx.config.maxBodyBytes : Math.min(ctx.config.maxBodyBytes, UNAUTHENTICATED_BODY_LIMIT);
    const { bytes, size, state } = await readBody(req, cap, budget);
    if (state === 'aborted') return; // the client left mid-upload: there is no request to record
    if (state === 'overloaded') return respond(503, { ...jsonHeaders, 'Retry-After': '1' }, JSON.stringify({ error: 'too many uploads in progress' }));

    const rawPairs = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) rawPairs.push([req.rawHeaders[i], req.rawHeaders[i + 1]]);
    const readable = readableBody(bytes, req.headers, ctx.config.maxBodyBytes);
    const proto = proxied && req.headers['x-forwarded-proto'] || 'http';
    const funnel = ctx.store.getFunnel();
    const rc = {
      res,
      tag: tag && ctx.tags.has(tag) ? tag : null,
      method: req.method,
      path: url.pathname,
      subpath: '/' + segments.slice(1).join('/'),
      rawSubpath: url.pathname.slice(1).includes('/') ? url.pathname.slice(url.pathname.indexOf('/', 1)) : '',
      headers: req.headers,
      rawHeaders: rawPairs,
      query,
      rawQuery: url.search,
      rawBytes: bytes,
      rawBody: readable.text,
      bodyExact: readable.exact,
      bodyObj: readable.value,
      form: readable.form,
      proto,
      // Addresses the sender may have used, for signatures that cover the URL.
      publicUrls: [funnel && funnel.base_url, `${proto}://${req.headers.host || 'localhost'}`, `https://${req.headers.host || 'localhost'}`].filter(Boolean).map((origin) => origin + req.url),
      ip,
      size,
      receivedAt,
      contentType: req.headers['content-type'] || null,
    };
    // Outside the normal pipeline, but still worth seeing in the feed.
    const recordOnly = (status, outcome, note) => {
      try {
        const row = ctx.store.insertRequest({ ...captureBase(ep, rc), status, responseStatus: status, outcome, note, eventLabel: eventLabelFor(rc.bodyObj) || `${rc.method} ${rc.path}` });
        ctx.store.bumpActivity(ep.id, receivedAt);
        ctx.events.broadcast('request', { endpointId: ep.id, request: requestSummary(row) });
      } catch { /* already answering with an error */ }
    };
    if (state === 'too_large' && authenticated) {
      recordOnly(413, 'too_large', `body is larger than ${cap} bytes`);
      return respond(413, jsonHeaders, JSON.stringify({ error: 'payload too large' }));
    }

    try {
      if (ep.protocol === 'graphql') return await handleGraphqlHttp(ctx, ep, rc, respond);
      if (ep.protocol !== 'http') {
        return respond(426, { 'Content-Type': 'application/json', Upgrade: 'websocket' }, JSON.stringify({ error: 'upgrade_required', protocol: ep.protocol }));
      }
      if (ep.type === 'mock') await handleMock(ctx, ep, rc, respond);
      else await handleWebhook(ctx, ep, rc, respond);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[sidegate] ingest error:', e && e.stack || e);
      recordOnly(500, 'error', String(e && e.message || e).slice(0, 500));
      respond(500, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'ingest error' }));
    }
  };
}

export { clampStatus } from './status.js';
