// Entry point. Boots the admin server (UI + REST API, localhost-only) and the
// ingest server (webhook/mock runtime, funnel-exposed) sharing one SQLite store.
import './lib/quiet.js';
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join, normalize, extname, sep } from 'node:path';
import { dataDir, loadConfig, localBase } from './config.js';
import { openDb } from './db.js';
import { acquireLock } from './lib/instanceLock.js';
import { startRetention } from './retention.js';
import { Tests } from './tests/service.js';
import { Store } from './store.js';
import { Events } from './events.js';
import { EventDispatcher } from './event-dispatcher.js';
import { RealtimeHub } from './realtime-hub.js';
import { RateLimiter } from './lib/ratelimit.js';
import { Tailscale } from './lib/tailscale.js';
import { Exposure } from './lib/tunnel.js';
import { Agents } from './mcp/agents.js';
import { McpEndpoint } from './mcp/server.js';
import { forgetRuntime, writeRuntime } from './mcp/runtime.js';
import { createApiRouter } from './api/routes.js';
import { callRoute } from './api/call.js';
import { sendJson, readJsonBody, ApiError } from './api/router.js';
import { createIngestHandler } from './ingest/handler.js';
import { SECURITY_HEADERS, adminRequestProblem, ensureAdminToken } from './api/guard.js';

const SHUTDOWN_GRACE_MS = 3_000;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json',
};

function sendError(res, e) {
  if (res.writableEnded) return;
  if (e instanceof ApiError) return sendJson(res, e.status, { error: e.message, code: e.code, fields: e.fields });
  // eslint-disable-next-line no-console
  console.error('[sidegate] handler error:', e && e.stack || e);
  return sendJson(res, 500, { error: 'Internal error', code: 'internal' });
}

// Files of the UI, kept compressed in memory and sent again only when changed.
const assets = new Map();
async function asset(filePath) {
  const info = await stat(filePath);
  if (!info.isFile()) throw new Error('not a file');
  const known = assets.get(filePath);
  if (known && known.mtime === info.mtimeMs && known.size === info.size) return known;
  const data = await readFile(filePath);
  const type = MIME[extname(filePath)] || 'application/octet-stream';
  const packed = /text|javascript|json|svg/.test(type) && data.length > 1000 ? gzipSync(data) : null;
  const entry = { data, packed, type, mtime: info.mtimeMs, size: info.size, etag: `"${createHash('sha256').update(data).digest('base64url').slice(0, 22)}"` };
  assets.set(filePath, entry);
  return entry;
}
function sendAsset(req, res, { data, packed, type, etag }) {
  const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', ETag: etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  const body = packed && /\bgzip\b/.test(req.headers['accept-encoding'] || '') ? packed : data;
  res.writeHead(200, { ...headers, 'Content-Length': body.length, ...(body === packed ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function serveStatic(config, req, res, path) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
  const filePath = normalize(join(config.publicDir, path === '/' ? '/index.html' : path));
  if (!filePath.startsWith(normalize(config.publicDir + sep))) return sendJson(res, 403, { error: 'Forbidden' });
  try { return sendAsset(req, res, await asset(filePath)); } catch { /* not there */ }
  // SPA fallback for extensionless routes; 404 for missing assets.
  if (!extname(path)) { try { return sendAsset(req, res, await asset(join(config.publicDir, 'index.html'))); } catch { /* fall through */ } }
  sendJson(res, 404, { error: 'Not found' });
}

async function dispatchApi(ctx, req, res, url) {
  // /__sd/api/v1 is the published address; the short one is kept for the UI.
  const apiPath = url.pathname.replace(/^\/__sd\/api(\/v1)?(?=\/|$)/, '') || '/';
  try {
    const body = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) ? await readJsonBody(req, ctx.config.maxBodyBytes) : {};
    const client = String(req.headers['x-sidegate-client'] || '').slice(0, 64) || undefined;
    const actor = { kind: req.headers['sec-fetch-site'] ? 'ui' : 'api', client };
    const query = Object.fromEntries(url.searchParams.entries());
    const result = await callRoute(ctx, req.method, apiPath, { query, body, actor, req, res });
    if (result !== undefined && !res.writableEnded) sendJson(res, 200, result);
  } catch (error) { sendError(res, error); }
}

function makeAdminHandler(ctx) {
  return async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    let url;
    try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
    catch { return sendJson(res, 400, { error: 'Bad request' }); }
    const path = url.pathname;
    const problem = adminRequestProblem(req, ctx.config, { api: path.startsWith('/__sd/') || path === '/mcp', open: path === '/__sd/api/health' || path === '/mcp' });
    if (problem) return sendJson(res, problem.status, { error: problem.error, code: problem.code || 'forbidden' });
    try {
      if (path === '/mcp') return await ctx.mcp.handle(req, res);
      if (path === '/__sd/api/events' && req.method === 'GET') { ctx.events.subscribe(res, req.headers['last-event-id'] || url.searchParams.get('lastEventId')); return; }
      if (path === '/__sd/api/health') return sendJson(res, 200, { ok: true, callbacks: ctx.dispatcher && ctx.dispatcher.lastError ? 'paused' : 'ok' });
      if (path.startsWith('/__sd/api/')) return await dispatchApi(ctx, req, res, url);
      return await serveStatic(ctx.config, req, res, path);
    } catch (e) { sendError(res, e); }
  };
}

export function createApp(overrides = {}) {
  const config = loadConfig(overrides);
  const tokenFile = ensureAdminToken(config, config.dbPath === ':memory:' ? dataDir() : dirname(config.dbPath));
  const release = acquireLock(config.dbPath);
  let db;
  try { db = openDb(config.dbPath); } catch (error) { release(); throw error; }
  const store = new Store(db);
  const events = new Events();
  const rateLimiter = new RateLimiter();
  const ctx = { config, db, store, events, rateLimiter, instanceId: randomUUID(), tags: new Map(), forced: new Map() };
  // Same interface as the Tailscale class, plus other tunnels.
  ctx.tailscale = new Exposure({ store, config, events, tailscale: overrides.tailscale || new Tailscale({ store, config, events }), binaries: overrides.tunnelBinaries });
  ctx.tailscale.ingest = () => ctx.ingestPort;
  ctx.dispatcher = overrides.dispatcher || new EventDispatcher({ store, events, ctx, fetchImpl: overrides.eventFetch || globalThis.fetch });
  ctx.realtime = overrides.realtime || new RealtimeHub(ctx);

  ctx.tests = new Tests(ctx);
  ctx.agents = new Agents({ db, events });
  ctx.mcp = new McpEndpoint(ctx);
  const apiRouter = createApiRouter();
  ctx.router = apiRouter;
  const adminServer = http.createServer(makeAdminHandler(ctx));
  const ingestServer = http.createServer({
    // Only WebSocket is an upgrade here. Clients that offer h2c (Java's default
    // HttpClient, curl --http2) are plain HTTP requests and must be captured.
    shouldUpgradeCallback: (req) => /^websocket$/i.test(req.headers.upgrade || ''),
  }, createIngestHandler(ctx));
  const sockets = new Set();
  for (const server of [adminServer, ingestServer]) {
    server.on('connection', (socket) => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  }
  if (ctx.realtime && ctx.realtime.attach) ctx.realtime.attach(ingestServer);

  let pollTimer = null;
  let stopRetention = () => {};

  function listen(server, port, host, variable) {
    return new Promise((resolve, reject) => {
      const fail = (error) => {
        const reason = error.code === 'EADDRINUSE' ? `port ${port} is already in use`
          : error.code === 'EACCES' ? `no permission to use port ${port}` : error.message;
        reject(Object.assign(new Error(`Could not listen on ${host}:${port}: ${reason}. Set ${variable} to use another port.`), { code: error.code }));
      };
      server.once('error', fail);
      server.listen(port, host, () => { server.removeListener('error', fail); resolve(server.address().port); });
    });
  }

  async function start() {
    try {
      ctx.adminPort = await listen(adminServer, config.adminPort, config.adminHost, 'SIDEGATE_PORT');
      ctx.ingestPort = await listen(ingestServer, config.ingestPort, config.ingestHost, 'SIDEGATE_INGEST_PORT');
    } catch (error) {
      await close();
      throw error;
    }
    ctx.running = true;
    // Only now is this known to be the running instance. Connections cannot be
    // resumed after process loss, so give old ones an explicit end state.
    store.closeOpenRealtimeSessions();
    store.interruptPendingRequests();
    stopRetention = startRetention(store);
    if (overrides.announce) writeRuntime(ctx);
    if (ctx.dispatcher && ctx.dispatcher.start) ctx.dispatcher.start();
    ctx.tests.start();
    return app;
  }

  function startFunnelPoll() {
    if (config.funnelPollMs > 0 && ctx.tailscale.refresh) {
      ctx.tailscale.refresh().catch(() => {});
      pollTimer = setInterval(() => ctx.tailscale.refresh().catch(() => {}), config.funnelPollMs);
      if (pollTimer.unref) pollTimer.unref();
    }
  }

  async function close() {
    if (pollTimer) clearInterval(pollTimer);
    stopRetention();
    if (overrides.announce) forgetRuntime(ctx);
    await ctx.tests.close();
    await ctx.mcp.close();
    await ctx.tailscale.close();
    // Starts first: closing Socket.IO also waits for every open connection.
    const deadline = setTimeout(() => { for (const socket of sockets) socket.destroy(); }, SHUTDOWN_GRACE_MS);
    if (ctx.dispatcher && ctx.dispatcher.stop) await ctx.dispatcher.stop();
    if (ctx.realtime && ctx.realtime.close) await ctx.realtime.close();
    events.closeAll();
    const stopped = [adminServer, ingestServer].map((server) => new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(resolve);
      server.closeIdleConnections();
    }));
    await Promise.all(stopped);
    clearTimeout(deadline);
    try { db.close(); } catch { /* already closed */ }
    release();
  }

  const app = { tokenFile, config, db, store, events, rateLimiter, dispatcher: ctx.dispatcher, realtime: ctx.realtime, ctx, adminServer, ingestServer, start, startFunnelPoll, close };
  return app;
}

export async function boot(overrides) {
  let app;
  try { app = createApp({ announce: true, ...overrides }); await app.start(); }
  catch (error) {
    // eslint-disable-next-line no-console
    console.error(`\n  Sidegate could not start.\n  ${error.message}\n`);
    process.exit(1);
  }
  app.startFunnelPoll();
  const { adminHost, adminPort } = app.config;
  const shownHost = adminHost === '0.0.0.0' ? 'localhost' : adminHost;
  const tunnel = app.store.getFunnel();
  const reached = tunnel.active && tunnel.base_url ? `, and ${tunnel.base_url}` : ['0.0.0.0', '::'].includes(app.config.ingestHost) ? '  (this computer and your network)' : '  (this computer only)';
  // eslint-disable-next-line no-console
  console.log(`\n  Sidegate\n  ▸ Interface  http://${shownHost}:${adminPort}\n  ▸ Webhooks and mocks  ${localBase(app.config)}${reached}\n  ▸ Database   ${app.config.dbPath}\n${app.tokenFile ? `  ▸ Sign-in    token stored in ${app.tokenFile}\n` : ''}`);
  let stopping = false;
  const shutdown = async (code) => {
    if (stopping) process.exit(code || 130); // second signal: leave now
    stopping = true;
    await app.close();
    process.exit(code);
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  // Last resort. State after an unexpected error is unknown, so record it and
  // stop cleanly instead of continuing or dying mid-write.
  const crash = (error) => {
    // eslint-disable-next-line no-console
    console.error('[sidegate] unexpected error, shutting down:', error && error.stack || error);
    shutdown(1).catch(() => process.exit(1));
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  return app;
}

// `node src/server.js` and `npm start`; the installed command is bin/sidegate.js.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) boot();
