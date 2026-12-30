// Ingest dispatch. Every request to the funnel-exposed port lands here: resolve
// the endpoint by its first path segment (globally-unique slug), read the body,
// and hand off to the webhook or mock pipeline.
import { tryParse } from '../lib/json.js';
import { verifyAuth } from '../lib/auth.js';
import { HOP_HEADER, MAX_HOPS, hopCount } from '../lib/target.js';
import { BodyBudget, readBody } from './body.js';
import { handleWebhook } from './webhook.js';
import { handleMock } from './mock.js';
import { handleGraphqlHttp } from './graphql.js';

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  let ip = xff ? String(xff).split(',')[0].trim() : (req.socket && req.socket.remoteAddress) || '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

// Requests that will be refused anyway keep a body only when it is small enough
// to be useful for debugging; larger ones are never buffered.
const UNAUTHENTICATED_BODY_LIMIT = 64 * 1024;

export function createIngestHandler(ctx) {
  const budget = ctx.bodyBudget || (ctx.bodyBudget = new BodyBudget(ctx.config.maxInflightBytes));
  return async (req, res) => {
    const respond = (status, headers, body) => {
      if (res.writableEnded) return;
      const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Allow,Retry-After', ...(headers || {}) };
      res.writeHead(status, h);
      res.end(body == null ? undefined : body);
    };

    let url;
    try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
    catch { return respond(400, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'bad request' })); }

    // CORS preflight — answered without capture.
    if (req.method === 'OPTIONS') {
      return respond(204, {
        'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,HEAD,QUERY,OPTIONS',
        'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*',
        'Access-Control-Max-Age': '600',
      });
    }

    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      return respond(200, { 'Content-Type': 'application/json' }, JSON.stringify({ service: 'sidedoor-ingest', hint: 'POST to /<slug>' }));
    }

    const slug = segments[0];
    const ep = ctx.store.getEndpointBySlug(slug);
    if (!ep) {
      return respond(404, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'no endpoint for /' + slug }));
    }

    const jsonHeaders = { 'Content-Type': 'application/json' };
    if (hopCount(req.headers) > MAX_HOPS) {
      return respond(508, jsonHeaders, JSON.stringify({ error: 'forwarding loop detected', header: HOP_HEADER }));
    }

    const query = Object.fromEntries(url.searchParams.entries());
    const authenticated = verifyAuth(ep.config.auth, { headers: req.headers, query }).ok;
    const cap = authenticated ? ctx.config.maxBodyBytes : Math.min(ctx.config.maxBodyBytes, UNAUTHENTICATED_BODY_LIMIT);
    const { bytes, size, state } = await readBody(req, cap, budget);
    if (state === 'aborted') return; // the client left mid-upload: there is no request to record
    if (state === 'overloaded') return respond(503, { ...jsonHeaders, 'Retry-After': '1' }, JSON.stringify({ error: 'too many uploads in progress' }));
    if (state === 'too_large' && authenticated) return respond(413, jsonHeaders, JSON.stringify({ error: 'payload too large' }));
    const raw = bytes.toString('utf8');

    const bodyObj = tryParse(raw).value;
    const rc = {
      method: req.method,
      path: url.pathname,
      subpath: '/' + segments.slice(1).join('/'),
      headers: req.headers,
      query,
      rawBody: raw,
      bodyObj: bodyObj !== undefined && typeof bodyObj === 'object' ? bodyObj : (bodyObj !== undefined ? bodyObj : undefined),
      ip: clientIp(req),
      size,
      contentType: req.headers['content-type'] || null,
    };

    try {
      if (ep.protocol === 'graphql') return await handleGraphqlHttp(ctx, ep, rc, respond);
      if (ep.protocol !== 'http') {
        return respond(426, { 'Content-Type': 'application/json', Upgrade: 'websocket' }, JSON.stringify({ error: 'upgrade_required', protocol: ep.protocol }));
      }
      if (ep.type === 'mock') await handleMock(ctx, ep, rc, respond);
      else await handleWebhook(ctx, ep, rc, respond);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[sidedoor] ingest error:', e && e.stack || e);
      respond(500, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'ingest error' }));
    }
  };
}

export function clampStatus(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : dflt;
}
