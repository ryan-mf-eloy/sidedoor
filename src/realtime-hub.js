// Multiplexes the realtime ingest protocols without changing the legacy HTTP
// request handler. Every accepted connection receives a durable transcript;
// sockets themselves remain intentionally process-local and are never resumed.
import { coverMessage, viewOf } from './ingest/shown.js';
import { renderValue } from './lib/template.js';
import { Server as SocketIOServer } from 'socket.io';
import WebSocket, { WebSocketServer } from 'ws';
import { useServer } from 'graphql-ws/use/ws';
import { GraphQLError, execute as graphqlExecute } from 'graphql';
import { verifyAuth, failStatus } from './lib/auth.js';
import { clampStatus } from './ingest/status.js';
import { clientAddress } from './ingest/handler.js';
import {
  safeRealtimeHeaders,
  safeRealtimePayload,
  payloadMatches,
  payloadText,
} from './lib/realtime.js';
import {
  analyzeGraphqlOperation,
  executeIntrospection,
  fixtureEventStream,
  fixtureNotFoundResult,
  fixtureResult,
  inspectorOnlyResult,
  isIntrospectionOperation,
  selectGraphqlFixture,
  sleep,
} from './lib/graphql.js';

const MAX_REALTIME_FRAME_BYTES = 16 * 1024 * 1024;
const SOCKET_IO_PATH = '/_sidegate/socket.io/';
const OLD_SOCKET_IO_PATH = '/_sidedoor/socket.io/';
const HEARTBEAT_MS = 30_000;
const CLOSE_GRACE_MS = 1_000;
const MAX_QUEUED = 1_000;

function reportError(where, error) {
  // eslint-disable-next-line no-console
  console.error(`[sidegate] realtime ${where}:`, error && error.message || error);
}

function requestUrl(req) {
  return new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
}

function rejectUpgrade(socket, status, message) {
  const text = String(message || 'Rejected').replace(/[\r\n]/g, ' ').slice(0, 160);
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: 0\r\n\r\n`);
  } finally {
    socket.destroy();
  }
}

function originAllowed(config, origin) {
  const allowed = config && config.allowedOrigins || ['*'];
  if (allowed.includes('*')) return true;
  if (!origin) return false;
  return allowed.includes(origin);
}

function objectPath(source, path) {
  let current = source;
  for (const key of String(path || '').split('.').filter(Boolean)) {
    if (!current || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function protocolAuthContext(endpoint, payload) {
  const value = objectPath(payload || {}, endpoint.config.realtime.protocolAuthPath);
  const auth = endpoint.config.auth || {};
  const headers = {};
  const query = {};
  if (value != null && value !== '') {
    if (auth.method === 'apikey') {
      if (auth.apiKeyLoc === 'query') query[auth.apiKeyName || 'X-Api-Key'] = String(value);
      else headers[auth.apiKeyName || 'X-Api-Key'] = String(value);
    } else {
      headers[auth.header || 'Authorization'] = String(value);
    }
  }
  return { headers, query };
}

function jsonPayload(value) {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    const text = JSON.stringify(value);
    return text == null ? '' : text;
  } catch { return ''; }
}

function messageKind(value, binary = false) {
  if (binary) return 'binary';
  if (typeof value === 'object' && value !== null) return 'json';
  if (typeof value === 'string') {
    try { JSON.parse(value); return 'json'; } catch { return 'text'; }
  }
  return 'message';
}

// Real size of a Socket.IO payload, counting binary attachments as sent.
function measure(value) {
  let attachments = 0, binary = false;
  const text = JSON.stringify(value === undefined ? null : value, function replace(key, item) {
    const original = this[key];
    if (Buffer.isBuffer(original) || original instanceof ArrayBuffer || ArrayBuffer.isView(original)) {
      binary = true;
      attachments += original.byteLength;
      return null;
    }
    return item;
  });
  return { size: attachments + Buffer.byteLength(text || ''), binary };
}

function parsedPayload(value) {
  const raw = Buffer.isBuffer(value) ? value.toString('utf8') : value;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

function graphQLError(message, code) {
  return new GraphQLError(message, { extensions: { code } });
}

function resultError(result) {
  return result && result.errors && result.errors[0]
    ? graphQLError(result.errors[0].message, result.errors[0].extensions && result.errors[0].extensions.code || 'SIDEGATE_GRAPHQL_ERROR')
    : graphQLError('GraphQL fixture not found', 'SIDEGATE_FIXTURE_NOT_FOUND');
}

export class RealtimeHub {
  constructor(ctx) {
    this.ctx = ctx;
    this.connections = new Map();
    this.wsMeta = new WeakMap();
    this.ingestServer = null;
    this.rawWss = null;
    this.graphqlWss = null;
    this.socketIo = null;
    this.graphqlDisposable = null;
  }

  attach(server) {
    if (this.ingestServer) return;
    this.ingestServer = server;
    const maxPayload = Math.max(1024, Number(this.ctx.config.maxRealtimeFrameBytes) || MAX_REALTIME_FRAME_BYTES);
    this.rawWss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload });
    this.graphqlWss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload });
    this.rawWss.on('connection', (socket, req) => this.accept(socket, () => this.openRawSocket(socket, req)));

    this.graphqlDisposable = useServer({
      onConnect: async (gqlContext) => this.onGraphqlConnect(gqlContext),
      onSubscribe: async (gqlContext, _id, payload) => this.onGraphqlSubscribe(gqlContext, payload),
      execute: async (args) => this.executeGraphql(args),
      subscribe: async (args) => this.subscribeGraphql(args),
      onNext: async (gqlContext, _id, payload, _args, result) => {
        const live = this.liveForGraphql(gqlContext);
        if (live) this.log(live, { direction: 'out', kind: 'graphql_next', operationName: payload.operationName || '', payload: result });
      },
      onError: async (gqlContext, _id, payload, errors) => {
        const live = this.liveForGraphql(gqlContext);
        if (live) this.log(live, { direction: 'out', kind: 'graphql_error', operationName: payload.operationName || '', payload: errors.map((error) => error.toJSON ? error.toJSON() : { message: error.message }) });
      },
      onComplete: async (gqlContext, _id, payload) => {
        const live = this.liveForGraphql(gqlContext);
        if (live) this.log(live, { direction: 'out', kind: 'graphql_complete', operationName: payload.operationName || '', payload: { complete: true } });
      },
      onClose: async (gqlContext, code, reason) => {
        const live = this.liveForGraphql(gqlContext);
        if (live) this.closeLive(live, { code, reason: live.closeReason || reason || 'closed', state: live.rejected ? 'rejected' : 'closed' });
      },
    }, this.graphqlWss, HEARTBEAT_MS);
    this.graphqlWss.on('connection', (socket) => this.accept(socket, () => this.observeGraphqlSocket(socket)));
    // Drop raw sockets whose peer vanished without closing. graphql-ws and
    // Socket.IO run their own heartbeats.
    this.heartbeat = setInterval(() => {
      for (const socket of this.rawWss.clients) {
        if (socket.sidegateAlive === false) { socket.terminate(); continue; }
        socket.sidegateAlive = false;
        socket.ping();
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref();

    this.socketIo = new SocketIOServer(server, {
      path: SOCKET_IO_PATH,
      transports: ['polling', 'websocket'],
      allowEIO3: false,
      cleanupEmptyChildNamespaces: true,
      maxHttpBufferSize: maxPayload,
      perMessageDeflate: false,
      httpCompression: false,
      cookie: false,
      // RealtimeHub owns every non-Socket.IO upgrade and rejects unknown
      // paths itself. Disable Engine.IO's delayed fallback destroyer so it
      // cannot race a valid raw WebSocket or GraphQL upgrade.
      destroyUpgrade: false,
      cors: {
        origin: (origin, done) => done(null, this.socketIoOriginAllowed(origin)),
        credentials: false,
        methods: ['GET', 'POST'],
      },
    });
    // Clients written when the program was called Sidedoor. Runs before Engine.IO,
    // which compares the raw request target.
    const accept = (req) => { if (String(req.url).startsWith(OLD_SOCKET_IO_PATH)) req.url = SOCKET_IO_PATH + req.url.slice(OLD_SOCKET_IO_PATH.length); };
    server.prependListener('request', accept);
    server.prependListener('upgrade', accept);
    const namespaces = this.socketIo.of((name, _auth, next) => {
      try {
        const slug = String(name || '').replace(/^\//, '');
        const endpoint = slug && this.ctx.store.getEndpointBySlug(slug);
        next(null, !!(endpoint && endpoint.protocol === 'socketio'));
      } catch (error) { reportError('namespace', error); next(null, false); }
    });
    namespaces.use((socket, next) => {
      let problem;
      try { problem = this.socketIoProblem(socket); }
      catch (error) { reportError('handshake', error); problem = 'Unavailable'; }
      return problem ? next(new Error(problem)) : next();
    });
    namespaces.on('connection', (socket) => {
      try { this.openSocketIo(socket); }
      catch (error) { reportError('connection', error); socket.disconnect(true); }
    });

    server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head));
  }

  socketIoProblem(socket) {
    const endpoint = this.endpointForSocketIo(socket);
    if (!endpoint) return 'Unknown Socket.IO namespace';
    const check = this.authorizeHandshake(endpoint, socket.handshake, { protocol: 'socketio' });
    if (!check.ok) return check.reason;
    if (['protocol_init', 'both'].includes(endpoint.config.realtime.authSource)) {
      const protocolCheck = this.authorizeProtocol(endpoint, socket.handshake.auth || {});
      if (!protocolCheck.ok) {
        this.recordRejected(endpoint, 'socketio', socket.handshake, protocolCheck.reason);
        return protocolCheck.reason;
      }
    }
    return null;
  }

  socketIoOriginAllowed(origin) {
    return this.ctx.store.realtimeConfigs('socketio').some((config) => originAllowed(config, origin));
  }

  endpointForSocketIo(socket) {
    const slug = String(socket.nsp && socket.nsp.name || '').replace(/^\//, '');
    const endpoint = slug && this.ctx.store.getEndpointBySlug(slug);
    return endpoint && endpoint.protocol === 'socketio' ? endpoint : null;
  }

  // A failure while opening one connection closes that connection only.
  accept(socket, open) {
    try { open(); }
    catch (error) {
      reportError('connection', error);
      socket.on('error', () => {});
      try { socket.close(1011, 'internal_error'); } catch { socket.terminate(); }
    }
  }

  // Messages of one connection are handled one after another, connect actions
  // first, so replies keep the order of the conversation.
  enqueue(live, handler) {
    if (live.queued >= MAX_QUEUED) return this.closeLive(live, { code: 1013, reason: 'too_many_pending_messages' });
    live.queued++;
    live.queue = live.queue.then(() => this.guard(live, handler)).finally(() => { live.queued--; });
    return live.queue;
  }

  markActive(live) {
    const now = Date.now();
    if (now - (live.activeAt || 0) < 1000) return;
    live.activeAt = now;
    this.ctx.store.touchEndpoint(live.endpoint.id, now);
  }

  // Runs a message handler so that no input can escape as an uncaught error.
  async guard(live, handler) {
    try { await handler(); }
    catch (error) {
      reportError('message', error);
      this.closeLive(live, { code: 1011, reason: 'internal_error' });
    }
  }

  handleUpgrade(req, socket, head) {
    // Until a protocol library takes the socket over nobody else listens for
    // its errors, and an unhandled one would end the process.
    const onError = () => socket.destroy();
    socket.on('error', onError);
    try { this.routeUpgrade(req, socket, head, onError); }
    catch (error) { reportError('upgrade', error); rejectUpgrade(socket, 503, 'Unavailable'); }
  }

  routeUpgrade(req, socket, head, onError) {
    let url;
    try { url = requestUrl(req); } catch { return rejectUpgrade(socket, 400, 'Bad Request'); }
    // Engine.IO compares the raw request target, so decide the same way: a path
    // that only looks like ours after normalization would be left unanswered.
    if (String(req.url).startsWith(SOCKET_IO_PATH)) return;
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length !== 1) return rejectUpgrade(socket, 404, 'Not Found');
    const endpoint = this.ctx.store.getEndpointBySlug(segments[0]);
    if (!endpoint || !['websocket', 'graphql'].includes(endpoint.protocol)) return rejectUpgrade(socket, 404, 'Not Found');
    const authorized = this.authorizeHandshake(endpoint, { headers: req.headers, query: Object.fromEntries(url.searchParams.entries()), address: clientAddress(req, this.ctx.config).ip }, { protocol: endpoint.protocol });
    if (!authorized.ok) return rejectUpgrade(socket, authorized.status, authorized.reason);
    const target = endpoint.protocol === 'graphql' ? this.graphqlWss : this.rawWss;
    target.handleUpgrade(req, socket, head, (ws) => {
      socket.removeListener('error', onError);
      this.wsMeta.set(ws, { endpoint, req, url });
      target.emit('connection', ws, req);
    });
  }

  authorizeHandshake(endpoint, handshake, { protocol }) {
    const cfg = endpoint.config;
    const realtime = cfg.realtime;
    const headers = handshake.headers || {};
    const query = handshake.query || {};
    const origin = headers.origin;
    if (!originAllowed(realtime, origin)) {
      this.recordRejected(endpoint, protocol, handshake, 'origin_not_allowed');
      return { ok: false, status: 403, reason: 'Origin not allowed' };
    }
    const source = protocol === 'websocket' ? 'handshake' : realtime.authSource;
    if (source === 'handshake' || source === 'both') {
      const auth = verifyAuth(cfg.auth, { headers, query });
      if (!auth.ok) {
        this.recordRejected(endpoint, protocol, handshake, `auth:${auth.reason}`);
        return { ok: false, status: failStatus(cfg.auth), reason: 'Unauthorized' };
      }
    }
    if (cfg.rate.enabled) {
      const result = this.ctx.rateLimiter.check(endpoint.id, cfg.rate, { ip: this.addressOf(handshake), headers }, Date.now());
      if (!result.allowed) {
        this.recordRejected(endpoint, protocol, handshake, 'rate_limited');
        return { ok: false, status: clampStatus(cfg.rate.status, 429), reason: 'Rate limited' };
      }
    }
    if (this.ctx.store.countOpenRealtimeSessions(endpoint.id) >= realtime.maxConnections) {
      this.recordRejected(endpoint, protocol, handshake, 'connection_limit');
      return { ok: false, status: 429, reason: 'Connection limit reached' };
    }
    return { ok: true };
  }

  // Socket.IO handshakes carry the peer address; behind the local proxy the real
  // client is in the forwarded header.
  addressOf(handshake) {
    return clientAddress({ headers: handshake.headers || {}, socket: { remoteAddress: handshake.address } }, this.ctx.config).ip;
  }

  authorizeProtocol(endpoint, payload) {
    const credentials = protocolAuthContext(endpoint, payload);
    const auth = verifyAuth(endpoint.config.auth, credentials);
    return auth.ok ? { ok: true } : { ok: false, reason: `auth:${auth.reason}` };
  }

  recordRejected(endpoint, protocol, handshake, reason) {
    const session = this.ctx.store.createRealtimeSession({
      endpointId: endpoint.id,
      protocol,
      transport: protocol === 'socketio' ? 'socket.io' : 'websocket',
      remoteIp: this.addressOf(handshake),
      headers: safeRealtimeHeaders(handshake.headers || {}),
    });
    const closed = this.ctx.store.closeRealtimeSession(session.id, { state: 'rejected', reason });
    this.ctx.events.broadcast('realtime_session', { endpointId: endpoint.id, session: closed });
    return closed;
  }

  createLive(endpoint, { protocol, transport, source = 'ingest', req, close }) {
    const session = this.ctx.store.createRealtimeSession({
      endpointId: endpoint.id,
      protocol,
      transport,
      source,
      remoteIp: req ? clientAddress(req, this.ctx.config).ip : '',
      headers: safeRealtimeHeaders(req && req.headers || {}),
    });
    const live = {
      id: session.id,
      endpoint,
      protocol,
      transport,
      source,
      close,
      closed: false,
      script: endpoint.type === 'mock' ? this.ctx.store.listRealtimeScripts(endpoint.id).find((script) => script.enabled) || null : null,
      stepIndex: 0,
      rate: { start: Date.now(), count: 0 },
      idleTimer: null,
    };
    live.queue = Promise.resolve();
    live.queued = 0;
    this.connections.set(live.id, live);
    this.markActive(live);
    this.scheduleIdle(live);
    this.ctx.events.broadcast('realtime_session', { endpointId: endpoint.id, session });
    return live;
  }

  scheduleIdle(live) {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    const timeout = Number(live.endpoint.config.realtime.idleTimeoutMs) || 0;
    if (!timeout || live.closed) return;
    live.idleTimer = setTimeout(() => this.closeLive(live, { code: 1001, reason: 'idle_timeout' }), timeout);
    if (live.idleTimer.unref) live.idleTimer.unref();
  }

  touch(live) {
    this.scheduleIdle(live);
    const cfg = live.endpoint.config.realtime.messageRate;
    if (!cfg.enabled) return true;
    const windows = { second: 1000, minute: 60000, hour: 3600000 };
    const now = Date.now();
    const duration = windows[cfg.window] || 60000;
    if (now - live.rate.start >= duration) live.rate = { start: now, count: 0 };
    live.rate.count++;
    if (live.rate.count <= cfg.limit) return true;
    this.log(live, { direction: 'system', kind: 'rate_limit', payload: { limit: cfg.limit, window: cfg.window } });
    this.closeLive(live, { code: 1008, reason: 'message_rate_limited' });
    return false;
  }

  log(live, data) {
    if (!live || live.closed && data.kind !== 'close') return null;
    if (data.direction === 'out') this.scheduleIdle(live);
    try {
      this.markActive(live); return this.persistMessage(live, data); }
    catch (error) {
      reportError('transcript', error);
      this.closeLive(live, { code: 1011, reason: 'capture_failed' });
      return null;
    }
  }

  persistMessage(live, data) {
    const safe = safeRealtimePayload(data.payload == null ? '' : data.payload, live.endpoint.config.realtime.maxPayloadCaptureBytes, data.size);
    const message = this.ctx.store.appendRealtimeMessage(live.id, {
      direction: data.direction,
      kind: data.kind,
      eventName: data.eventName || null,
      operationName: data.operationName || null,
      payload: safe.payload,
      payloadSize: safe.size,
      truncated: safe.truncated,
    }, live.endpoint.config.realtime.maxMessagesPerSession);
    if (message) this.ctx.events.broadcast('realtime_message', { endpointId: live.endpoint.id, sessionId: live.id, message });
    return message;
  }

  closeLive(live, { code = null, reason = 'closed', state = 'closed' } = {}) {
    if (!live || live.closed) return;
    live.closed = true;
    live.closeReason = reason;
    if (live.idleTimer) clearTimeout(live.idleTimer);
    this.connections.delete(live.id);
    try { if (live.close) live.close(code, reason); }
    catch { try { if (live.socket && live.socket.terminate) live.socket.terminate(); } catch { /* socket already gone */ } }
    try {
      const session = this.ctx.store.closeRealtimeSession(live.id, { code, reason, state });
      if (session) this.ctx.events.broadcast('realtime_session', { endpointId: live.endpoint.id, session });
    } catch (error) { reportError('close', error); }
  }

  openRawSocket(socket, req) {
    const meta = this.wsMeta.get(socket);
    if (!meta) return socket.close(1011, 'Missing endpoint');
    const live = this.createLive(meta.endpoint, {
      protocol: 'websocket', transport: 'websocket', req,
      close: (code, reason) => socket.readyState === WebSocket.OPEN && socket.close(code || 1000, reason),
    });
    live.socket = socket;
    socket.on('error', () => this.closeLive(live, { reason: 'socket_error' }));
    socket.on('close', (code, reason) => this.closeLive(live, { code, reason: live.closeReason || String(reason || 'closed'), state: live.rejected ? 'rejected' : 'closed' }));
    socket.on('ping', () => this.scheduleIdle(live));
    socket.on('pong', () => { socket.sidegateAlive = true; });
    socket.on('message', (data, binary) => this.guard(live, async () => {
      socket.sidegateAlive = true;
      if (live.closed || !this.touch(live)) return;
      const size = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
      if (size > live.endpoint.config.realtime.maxMessageBytes) return this.closeLive(live, { code: 1009, reason: 'message_too_large' });
      const payload = binary ? Buffer.from(data) : parsedPayload(data);
      const text = binary ? payloadText(payload) : String(data);
      this.log(live, { direction: 'in', kind: messageKind(payload, binary), payload: typeof payload === 'object' && !binary ? text : payload, size });
      this.enqueue(live, () => this.applyScriptInput(live, { payload, text: binary || typeof payload === 'string' ? text : payloadText(payload), kind: 'message' }));
    }));
    this.enqueue(live, () => this.runConnectActions(live));
  }

  async runConnectActions(live) {
    if (live.script && live.script.connectActions.length) await this.executeActions(live, live.script.connectActions);
  }

  scriptInputMatches(step, input) {
    const match = step.match || {};
    if (match.kind === 'event' && match.event !== input.eventName) return false;
    if (match.text && match.text !== input.text) return false;
    return match.payload == null || payloadMatches(match.payload, input.payload);
  }

  // Scripts may answer with parts of what the client sent.
  fill(payload, context) {
    try { return renderValue(payload, context); } catch { return payload; }
  }

  async applyScriptInput(live, input) {
    if (live.endpoint.type !== 'mock' || !live.script) return true;
    const step = live.script.steps[live.stepIndex];
    if (!step || !this.scriptInputMatches(step, input)) {
      this.log(live, { direction: 'system', kind: 'script_mismatch', payload: { expected: step && step.match || null, received: input.eventName || input.payload } });
      if (live.protocol === 'socketio' && live.socket) live.socket.emit('sidegate:error', { code: 'SIDEGATE_SCRIPT_MISMATCH' });
      else if (live.socket && live.socket.readyState === WebSocket.OPEN) live.socket.send(JSON.stringify({ error: 'SIDEGATE_SCRIPT_MISMATCH' }));
      this.closeLive(live, { code: 1008, reason: 'script_mismatch' });
      return false;
    }
    live.stepIndex++;
    await this.executeActions(live, step.actions || [], input);
    return true;
  }

  async executeActions(live, actions, input = {}) {
    const context = { message: coverMessage(this.ctx, input.payload), request: { headers: viewOf(this.ctx, live.endpoint, { headers: live.req && live.req.headers || {}, query: {} }).templates.headers } };
    for (const original of actions || []) {
      const action = original.payload === undefined ? original : { ...original, payload: this.fill(original.payload, context) };
      if (live.closed) return;
      if (!live.skipDelays) await sleep(action.delayMs);
      if (live.closed) return;
      if (action.type === 'close') {
        this.log(live, { direction: 'system', kind: 'close', payload: { code: action.code, reason: action.reason } });
        this.closeLive(live, { code: action.code, reason: action.reason || 'script_close' });
      } else if (action.type === 'terminate') {
        this.log(live, { direction: 'system', kind: 'close', payload: { terminated: true } });
        const socket = live.socket && (live.protocol === 'socketio' ? live.socket.conn : live.socket);
        this.closeLive(live, { reason: 'script_terminate' });
        if (socket && socket.terminate) socket.terminate();
        else if (socket && socket.close) socket.close(true);
      } else if (action.type === 'ack') {
        if (live.ack) live.ack(action.payload);
      } else if (action.type === 'emit') {
        if (live.socket && live.protocol === 'socketio') live.socket.emit(action.event, action.payload);
        this.log(live, { direction: 'out', kind: 'event', eventName: action.event, payload: action.payload });
      } else if (action.type === 'send') {
        const body = jsonPayload(action.payload);
        if (live.socket && live.protocol === 'socketio') live.socket.emit('message', action.payload);
        else if (live.socket && live.socket.readyState === WebSocket.OPEN) live.socket.send(body);
        this.log(live, { direction: 'out', kind: messageKind(action.payload), payload: action.payload });
      }
    }
  }

  openSocketIo(socket) {
    const endpoint = this.endpointForSocketIo(socket);
    if (!endpoint) return socket.disconnect(true);
    const live = this.createLive(endpoint, {
      protocol: 'socketio', transport: socket.conn.transport.name || 'polling', req: { headers: socket.handshake.headers, socket: socket.conn.request.socket },
      close: () => socket.disconnect(true),
    });
    live.socket = socket;
    this.log(live, { direction: 'system', kind: 'connected', payload: { transport: socket.conn.transport.name || 'polling' } });
    socket.on('error', () => this.closeLive(live, { reason: 'socket_error' }));
    socket.on('disconnect', (reason) => this.closeLive(live, { reason: live.closeReason || reason || 'disconnected' }));
    socket.conn.on('upgrade', () => {
      live.transport = socket.conn.transport.name || 'websocket';
      this.log(live, { direction: 'system', kind: 'transport_upgrade', payload: { transport: live.transport } });
    });
    socket.onAny((eventName, ...args) => this.guard(live, async () => {
      if (live.closed || !this.touch(live)) return;
      const acknowledgement = typeof args[args.length - 1] === 'function' ? args.pop() : null;
      const payload = args.length <= 1 ? args[0] : args;
      const { size, binary } = measure(payload);
      if (size > endpoint.config.realtime.maxMessageBytes) return this.closeLive(live, { reason: 'message_too_large' });
      this.log(live, { direction: 'in', kind: binary ? 'binary' : 'event', eventName, payload, size });
      this.enqueue(live, async () => {
        const reply = (response) => {
          live.ack = null;
          if (!acknowledgement) return;
          acknowledgement(response);
          this.log(live, { direction: 'out', kind: 'ack', eventName, payload: response });
        };
        live.ack = reply;
        const matched = await this.applyScriptInput(live, { kind: 'event', eventName, payload, text: payloadText(payload) });
        if (live.ack) reply(matched ? { ok: true } : { ok: false, error: 'SIDEGATE_SCRIPT_MISMATCH' });
      });
    }));
    this.enqueue(live, () => this.runConnectActions(live));
  }

  observeGraphqlSocket(socket) {
    const meta = this.wsMeta.get(socket);
    if (!meta) return socket.close(1011, 'Missing endpoint');
    const live = this.createLive(meta.endpoint, {
      protocol: 'graphql', transport: 'websocket', req: meta.req,
      close: (code, reason) => socket.readyState === WebSocket.OPEN && socket.close(code || 1000, reason),
    });
    live.socket = socket;
    socket.on('ping', () => this.scheduleIdle(live));
    socket.on('message', (data) => this.guard(live, () => {
      if (live.closed || !this.touch(live)) return;
      const size = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
      if (size > live.endpoint.config.realtime.maxMessageBytes) return this.closeLive(live, { code: 1009, reason: 'message_too_large' });
      let payload;
      try { payload = JSON.parse(String(data)); } catch { payload = String(data); }
      if (!payload || payload.type !== 'subscribe') this.log(live, { direction: 'in', kind: 'graphql_protocol', payload: String(data), size });
    }));
    socket.on('error', () => this.closeLive(live, { reason: 'socket_error' }));
    socket.on('close', (code, reason) => this.closeLive(live, { code, reason: live.closeReason || String(reason || 'closed'), state: live.rejected ? 'rejected' : 'closed' }));
  }

  liveForGraphql(gqlContext) {
    return gqlContext && gqlContext.extra && this.wsMeta.get(gqlContext.extra.socket)
      && [...this.connections.values()].find((live) => live.socket === gqlContext.extra.socket);
  }

  async onGraphqlConnect(gqlContext) {
    const live = this.liveForGraphql(gqlContext);
    if (!live) return false;
    const source = live.endpoint.config.realtime.authSource;
    if (source === 'protocol_init' || source === 'both') {
      const auth = this.authorizeProtocol(live.endpoint, gqlContext.connectionParams || {});
      if (!auth.ok) {
        live.closeReason = auth.reason;
        live.rejected = true;
        return false;
      }
    }
    this.log(live, { direction: 'out', kind: 'graphql_ack', payload: { acknowledged: true } });
    return true;
  }

  async onGraphqlSubscribe(gqlContext, payload) {
    const live = this.liveForGraphql(gqlContext);
    if (!live) return [graphQLError('Connection is unavailable', 'SIDEGATE_CONNECTION_CLOSED')];
    const stored = this.ctx.store.getGraphqlSchema(live.endpoint.id);
    let operation;
    try {
      operation = analyzeGraphqlOperation({ sdl: stored.sdl, query: payload.query, variables: payload.variables || {}, operationName: payload.operationName });
    } catch (error) {
      return [graphQLError(error.message, 'SIDEGATE_SCHEMA_INVALID')];
    }
    this.log(live, { direction: 'in', kind: 'graphql_operation', operationName: payload.operationName || '', payload });
    if (operation.errors.length) return operation.errors;
    const contextValue = { operation, fixture: null, introspection: isIntrospectionOperation(operation) };
    if (!contextValue.introspection) {
      const fixture = selectGraphqlFixture(this.ctx.store.listGraphqlFixtures(live.endpoint.id), operation);
      if (!fixture) return [resultError(live.endpoint.type === 'inspector' ? inspectorOnlyResult() : fixtureNotFoundResult())];
      contextValue.fixture = fixture;
    }
    return {
      schema: operation.schema,
      document: operation.document,
      operationName: operation.operationName || undefined,
      variableValues: operation.variables,
      contextValue,
    };
  }

  async executeGraphql(args) {
    const context = args.contextValue || {};
    if (context.introspection) return executeIntrospection(context.operation);
    if (!context.fixture) return fixtureNotFoundResult();
    await sleep(context.fixture.delayMs);
    return fixtureResult(context.operation, context.fixture);
  }

  async subscribeGraphql(args) {
    const context = args.contextValue || {};
    if (context.introspection) return graphqlExecute(args);
    if (!context.fixture) return fixtureNotFoundResult();
    return fixtureEventStream(context.fixture);
  }

  async runTest(endpoint, body = {}) {
    if (endpoint.protocol === 'graphql') return this.runGraphqlTest(endpoint, body);
    const live = this.createLive(endpoint, {
      protocol: endpoint.protocol,
      transport: 'test',
      source: 'test',
      close: null,
    });
    live.skipDelays = body.skipDelays !== false;
    const messages = Array.isArray(body.messages) ? body.messages : [];
    this.log(live, { direction: 'system', kind: 'test_started', payload: { messages: messages.length } });
    await this.runConnectActions(live);
    for (const item of messages) {
      if (live.closed) break;
      const payload = item && typeof item === 'object' && Object.prototype.hasOwnProperty.call(item, 'payload') ? item.payload : item;
      const eventName = item && typeof item === 'object' ? item.event || item.eventName : null;
      const input = endpoint.protocol === 'socketio'
        ? { kind: 'event', eventName: String(eventName || 'message'), payload, text: payloadText(payload) }
        : { kind: 'message', payload, text: payloadText(payload) };
      this.log(live, { direction: 'in', kind: input.kind === 'event' ? 'event' : messageKind(payload), eventName: input.eventName, payload });
      await this.applyScriptInput(live, input);
    }
    if (!live.closed) this.closeLive(live, { reason: 'test_completed' });
    return this.ctx.store.getRealtimeSession(live.id, { details: true });
  }

  async runGraphqlTest(endpoint, body = {}) {
    const live = this.createLive(endpoint, { protocol: 'graphql', transport: 'test', source: 'test', close: null });
    const stored = this.ctx.store.getGraphqlSchema(endpoint.id);
    let result;
    try {
      const operation = analyzeGraphqlOperation({ sdl: stored.sdl, query: body.query, variables: body.variables || {}, operationName: body.operationName });
      this.log(live, { direction: 'in', kind: 'graphql_operation', operationName: body.operationName || '', payload: body });
      if (operation.errors.length) result = { errors: operation.errors.map((error) => ({ message: error.message, extensions: error.extensions })) };
      else if (isIntrospectionOperation(operation)) result = await executeIntrospection(operation);
      else {
        const fixture = selectGraphqlFixture(this.ctx.store.listGraphqlFixtures(endpoint.id), operation);
        if (!fixture) result = endpoint.type === 'inspector' ? inspectorOnlyResult() : fixtureNotFoundResult();
        else if (operation.operationType === 'subscription') {
          for await (const next of fixtureEventStream(fixture)) {
            this.log(live, { direction: 'out', kind: 'graphql_next', operationName: body.operationName || '', payload: next });
          }
          this.log(live, { direction: 'out', kind: 'graphql_complete', operationName: body.operationName || '', payload: { complete: true } });
          this.closeLive(live, { reason: 'test_completed' });
          return this.ctx.store.getRealtimeSession(live.id, { details: true });
        } else { await sleep(fixture.delayMs); result = await fixtureResult(operation, fixture); }
      }
    } catch (error) {
      result = { errors: [{ message: error.message, extensions: { code: 'SIDEGATE_SCHEMA_INVALID' } }] };
    }
    this.log(live, { direction: 'out', kind: 'graphql_next', operationName: body.operationName || '', payload: result });
    this.closeLive(live, { reason: 'test_completed' });
    return this.ctx.store.getRealtimeSession(live.id, { details: true });
  }

  disconnect(sessionId) {
    const live = this.connections.get(sessionId);
    if (live) {
      this.closeLive(live, { code: 1001, reason: 'admin_disconnect' });
      return this.ctx.store.getRealtimeSession(sessionId);
    }
    const current = this.ctx.store.getRealtimeSession(sessionId);
    if (!current || current.state !== 'connected') return current;
    const session = this.ctx.store.closeRealtimeSession(sessionId, { code: 1001, reason: 'admin_disconnect' });
    if (session) this.ctx.events.broadcast('realtime_session', { endpointId: session.endpointId, session });
    return session;
  }

  // Applies changed settings and scripts to connections that are already open.
  // The position in a script is kept only while that script still exists.
  refreshEndpoint(endpointId) {
    const endpoint = this.ctx.store.getEndpoint(endpointId);
    if (!endpoint) return;
    for (const live of this.connections.values()) {
      if (live.endpoint.id === endpointId) { live.endpoint = endpoint; this.scheduleIdle(live); }
    }
  }

  disconnectEndpoint(endpointId, reason = 'admin_disconnect') {
    let count = 0;
    for (const live of [...this.connections.values()]) {
      if (live.endpoint.id !== endpointId) continue;
      count++;
      this.closeLive(live, { code: 1001, reason });
    }
    return count;
  }

  async close() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    // Peers get a moment to complete the closing handshake, then are cut off.
    const kill = setTimeout(() => {
      for (const wss of [this.rawWss, this.graphqlWss]) for (const socket of wss ? wss.clients : []) socket.terminate();
    }, CLOSE_GRACE_MS);
    kill.unref();
    for (const live of [...this.connections.values()]) this.closeLive(live, { code: 1001, reason: 'server_shutdown' });
    // An instance that never got its ports must not touch the sessions of the
    // one that is running on the same database.
    try { if (this.ctx.running) this.ctx.store.closeOpenRealtimeSessions(); } catch (error) { reportError('shutdown', error); }
    try { if (this.graphqlDisposable) await this.graphqlDisposable.dispose(); } catch { /* server is closing */ }
    try { if (this.rawWss) this.rawWss.close(); } catch { /* already closed */ }
    try { if (this.socketIo) await this.socketIo.close(); } catch { /* already closed */ }
  }
}

export { SOCKET_IO_PATH };
