// All admin REST handlers. Each handler receives a request context (rc) with
// { ctx, params, query, body, req, res } and returns a JSON-serializable value,
// or writes to rc.res directly (downloads/SSE) and returns undefined.
import { randomUUID } from 'node:crypto';
import { Router, ApiError } from './router.js';
import { slugify, newId } from '../lib/ids.js';
import { presetFor } from '../lib/hmac.js';
import { defaultAuth, defaultHmac, defaultRate } from '../store.js';
import { validateInspector, validateMock, isEmpty } from '../lib/validate.js';
import { diffLines, diffSummary } from '../lib/diff.js';
import { pretty } from '../lib/json.js';
import { EVENT_LIMITS, EventConfigError, normalizeScenarioEvent } from '../lib/eventConfig.js';
import { buildEventContext } from '../lib/eventTemplate.js';
import { publicTemplateCatalog } from '../lib/templateCatalog.js';
import {
  REALTIME_PROTOCOLS,
  RealtimeConfigError,
  defaultRealtimeConfig,
  normalizeGraphqlFixture,
  normalizeRealtimeConfig,
  normalizeRealtimeScript,
  normalizeRealtimeStep,
} from '../lib/realtime.js';
import { compileGraphqlSchema, DEFAULT_GRAPHQL_SDL, GraphqlConfigError, validateGraphqlSdl } from '../lib/graphql.js';
import { ownerOf } from './owner.js';
import { callRoute } from './call.js';
import { applyConfig } from './applyConfig.js';
import { sendProviderEvent } from './sendEvent.js';
import { simulateDeliveries } from './simulate.js';
import { PACKS, packText } from '../packs/index.js';
import { TUNNELS, installedTunnels } from '../lib/tunnel.js';
import { TAG_HEADER, targetProblem } from '../lib/target.js';
import { schemaProblem } from '../lib/jsonSchema.js';
import { ImportError, planImport } from '../lib/importers.js';
import { diffConfig, exportConfig, readConfig, toYaml } from '../lib/configFile.js';
import { EVENT_CATALOG, eventText } from '../lib/eventCatalog.js';
import { addAgentRoutes } from './agentRoutes.js';
import { addTestRoutes } from './testRoutes.js';
import { addWorkflowRoutes } from './workflowRoutes.js';
import { history, verifyRequests, waitForRequest } from '../lib/verify.js';
import { SOCKET_IO_PATH } from '../realtime-hub.js';
import { sendRequest } from '../lib/proxy.js';
import { dropMasked, maskAsyncEvent, maskConfig } from '../lib/secrets.js';
import { regexProblem } from '../lib/safeRegex.js';
import { redactHeaders } from '../lib/eventConfig.js';
import { buildOutboundHmacHeaders, getHeader } from '../lib/hmac.js';
import { multiMap } from '../lib/body.js';
import { backupDb } from '../db.js';
import { openApiDocument } from './openapi.js';
import { contextAgain } from '../ingest/again.js';
import { matchPath } from '../lib/mockPath.js';
import { version } from '../cli.js';

// ---- URL helpers ----
function ingestBase(ctx) {
  const host = ctx.config.ingestHost === '0.0.0.0' || ctx.config.ingestHost === '::' ? 'localhost' : ctx.config.ingestHost;
  return `http://${host}:${ctx.ingestPort || ctx.config.ingestPort}`;
}
function baseUrls(ctx) {
  const local = ingestBase(ctx);
  const f = ctx.store.getFunnel();
  const publicBase = f && f.active && f.base_url ? f.base_url : null;
  return { local, publicBase };
}
function epUrls(ctx, ep) {
  const { local, publicBase } = baseUrls(ctx);
  const http = { local: `${local}/${ep.slug}`, public: publicBase ? `${publicBase}/${ep.slug}` : null };
  const ws = (url) => url ? url.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:') : null;
  return {
    ...http,
    websocket: { local: ws(http.local), public: ws(http.public) },
    graphql: { httpLocal: http.local, httpPublic: http.public, wsLocal: ws(http.local), wsPublic: ws(http.public) },
    socketio: { path: SOCKET_IO_PATH, namespace: `/${ep.slug}`, local: local, public: publicBase },
  };
}
function presentEndpoint(ctx, ep) {
  if (!ep) return null;
  return {
    id: ep.id, type: ep.type, protocol: ep.protocol || 'http', name: ep.name, slug: ep.slug,
    workspaceId: ep.workspace_id, projectId: ep.project_id, project: ep.project,
    method: ep.method, path: ep.path, pathMode: ep.path_mode || 'exact', allowedMethods: (() => { try { return ep.allowed_methods ? JSON.parse(ep.allowed_methods) : null; } catch { return null; } })(),
    mode: ep.mode, forwardTarget: ep.forward_target, forwardOptions: ep.forwardOptions, retention: ep.retention, version: ep.version,
    config: maskConfig(ep.config), signed: !!ep.config.hmac.enabled, provider: ep.config.hmac.provider,
    createdAt: ep.created_at, lastActivity: ep.last_activity, requestCount: ep.request_count,
    scenarios: ep.scenarios ? ep.scenarios.map((sc) => ({ ...sc, events: sc.events.map(maskAsyncEvent) })) : undefined, matchRules: ep.matchRules || undefined,
    routes: ep.routes ? ep.routes.map((route) => ({ ...route, scenarios: route.scenarios.map((sc) => ({ ...sc, events: sc.events.map(maskAsyncEvent) })) })) : undefined,
    selection: ep.type === 'mock' ? ep.selection : undefined, answer: ep.answer, record: ep.record, validation: ep.validation, failNext: ep.fail_next,
    urls: epUrls(ctx, ep),
  };
}

// Items may only refer to others in the same workspace or endpoint.
function resolveProject(store, workspaceId, body) {
  if (body.projectId) {
    const project = store.getProject(body.projectId);
    if (!project || project.workspace_id !== workspaceId) throw new ApiError(400, 'Unknown project', { projectId: 'Not a project of this workspace' });
    return body.projectId;
  }
  if (body.projectName && String(body.projectName).trim()) {
    const p = store.createProject(workspaceId, body.projectName);
    return p ? p.id : null;
  }
  return null;
}

function uniqueSlug(store, base) {
  const b = base || newId('ep');
  if (!store.slugExists(b)) return b;
  for (let i = 2; i < 500; i++) { const s = `${b}-${i}`; if (!store.slugExists(s)) return s; }
  return `${b}-${newId('x').slice(-4)}`;
}

// ---- download helper ----
function download(res, filename, data) {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
  });
  res.end(data);
}

function normalizedEventOrThrow(body, current) {
  try {
    return normalizeScenarioEvent(body, current);
  } catch (error) {
    if (error instanceof EventConfigError) throw new ApiError(400, error.message, error.field ? { [error.field]: error.message } : undefined);
    throw error;
  }
}

function realtimeConfigOrThrow(value, current) {
  try { return normalizeRealtimeConfig(value, current); }
  catch (error) {
    if (error instanceof RealtimeConfigError) throw new ApiError(400, error.message, error.field ? { [error.field]: error.message } : undefined);
    throw error;
  }
}

function realtimeScriptOrThrow(value, current) {
  try { return normalizeRealtimeScript(value, current); }
  catch (error) {
    if (error instanceof RealtimeConfigError) throw new ApiError(400, error.message, error.field ? { [error.field]: error.message } : undefined);
    throw error;
  }
}

function realtimeStepOrThrow(value, current) {
  try { return normalizeRealtimeStep(value, current); }
  catch (error) {
    if (error instanceof RealtimeConfigError) throw new ApiError(400, error.message, error.field ? { [error.field]: error.message } : undefined);
    throw error;
  }
}

function graphqlFixtureOrThrow(value, current) {
  try { return normalizeGraphqlFixture(value, current); }
  catch (error) {
    if (error instanceof RealtimeConfigError) throw new ApiError(400, error.message, error.field ? { [error.field]: error.message } : undefined);
    throw error;
  }
}

function graphqlSchemaOrThrow(sdl) {
  try { compileGraphqlSchema(sdl); return String(sdl); }
  catch (error) {
    if (error instanceof GraphqlConfigError) throw new ApiError(400, error.message, { sdl: error.message });
    throw error;
  }
}

function assertRealtimeEndpoint(ep) {
  if (!ep || !REALTIME_PROTOCOLS.has(ep.protocol)) throw new ApiError(400, 'Not a realtime endpoint');
  return ep;
}

const takenBy = (store, slug) => { const other = store.getEndpointBySlug(slug); return `This address is already used${other ? ` by “${other.name}”` : ''}. Try ${uniqueSlug(store, slug)}`; };
function forwardTargetOrThrow(ctx, value) {
  const typed = value == null ? '' : String(value).trim();
  if (!typed) return null;
  // Without http:// it can only be a host.
  const target = /^[a-z][a-z\d+.-]*:\/\//i.test(typed) || !/^(localhost|[\w-]+(\.[\w-]+)+|[\w.-]+(?=:\d))(:\d+)?([/?#]|$)/i.test(typed) ? typed : `http://${typed}`;
  const problem = targetProblem(target, { adminPort: ctx.adminPort });
  if (problem) throw new ApiError(400, problem, { forwardTarget: problem });
  return target;
}

function assertRules(rules) {
  for (const [i, rule] of (rules || []).entries()) {
    const problem = rule.op === 'regex' ? regexProblem(rule.value || '') : null;
    if (problem) throw new ApiError(400, 'Invalid pattern', { [`rules.${i}.value`]: problem });
  }
}

function assertSchema(validation) {
  const problem = validation && schemaProblem(validation.schema);
  if (problem) throw new ApiError(400, `The JSON Schema is not valid: ${problem}`, { validation: problem });
}
function assertRecord(ctx, type, record) {
  if (!record) return;
  if (type !== 'mock') throw new ApiError(400, 'Only mocks can record a real API', { record: 'Not a mock' });
  const problem = targetProblem(record.target, { adminPort: ctx.adminPort });
  if (problem) throw new ApiError(400, problem, { record: problem });
}

// A second route may not answer for the same method and path as another.
function assertRoute(ctx, endpoint, route, exceptId) {
  const shape = (path) => String(path).replace(/:[\w-]+|\{[^}]+\}/g, ':').replace(/\/+$/, '') || '/';
  const others = [{ id: null, methods: endpoint.allowed_methods ? JSON.parse(endpoint.allowed_methods) : [endpoint.method], path: endpoint.path, name: 'the first route' }, ...endpoint.routes].filter((o) => o.id !== exceptId);
  const clash = others.find((o) => shape(o.path) === shape(route.path) && o.methods.some((m) => route.methods.includes(m)));
  if (clash) throw new ApiError(409, `${route.methods.join(', ')} ${route.path} is already answered by ${clash.name || clash.path}`, { path: 'Already in use' });
}

function assertRouteOf(ctx, endpointId, routeId) {
  if (routeId && ownerOf(ctx.store, 'route', routeId).endpointId !== endpointId) throw new ApiError(400, 'Unknown route', { routeId: 'Not a route of this mock' });
}

function assertMatchRule(ctx, endpointId, rule) {
  assertRouteOf(ctx, endpointId, rule.routeId);
  if (rule.then != null) {
    const scenario = ctx.store.getScenario(rule.then);
    if (!scenario || scenario.endpointId !== endpointId || (rule.routeId || null) !== scenario.routeId) throw new ApiError(400, 'Unknown scenario', { then: 'Not a scenario of this mock' });
  }
  const when = rule.when || 'header';
  if (!['method', 'path'].includes(when) && !String(rule.key || '').trim()) throw new ApiError(400, 'A key is required', { key: 'Required' });
  const problem = rule.op === 'regex' ? regexProblem(rule.value || '') : null;
  if (problem) throw new ApiError(400, 'Invalid pattern', { value: problem });
}

function assertUnmasked(patch) {
  const field = dropMasked(patch);
  if (field) throw new ApiError(400, 'Enter the full value', { [field]: 'Replace the whole value instead of editing the masked one' });
}

// Responses may be written as JSON values; they are stored as text. JSON is only
// checked when it is what the response claims to be, ignoring template tokens.
function scenarioInput(body) {
  const out = { ...body };
  if (body.body !== undefined && typeof body.body !== 'string') out.body = JSON.stringify(body.body, null, 2);
  if (body.contentType && !body.headers) out.headers = { 'Content-Type': body.contentType };
  const type = out.contentType || out.headers && getHeader(out.headers, 'content-type') || 'application/json';
  if (typeof out.body === 'string' && /json/i.test(type)) {
    const sample = out.body.replace(/"[^"\\]*\{\{[^{}]*\}\}[^"\\]*"/g, '""').replace(/\{\{[^{}]*\}\}/g, '0');
    try { if (sample.trim()) JSON.parse(sample); }
    catch { throw new ApiError(400, 'Validation failed', { body: 'Response body is not valid JSON' }); }
  }
  return out;
}

function applyCreateOptions(store, id, body) {
  const extra = Object.fromEntries(['forwardOptions', 'retention', 'selection', 'answer', 'failNext', 'record', 'validation'].filter((key) => body[key] != null).map((key) => [key, body[key]]));
  if (Object.keys(extra).length) store.updateEndpoint(id, extra);
}

function presetHmac(provider, base) {
  const p = presetFor(provider);
  return { ...base, provider, algo: p.algo, header: p.header, encoding: p.encoding, prefix: '' };
}

function initialAuth(body) {
  if (body.auth && typeof body.auth === 'object' && !Array.isArray(body.auth)) {
    return { ...defaultAuth(), ...body.auth };
  }
  const auth = defaultAuth();
  if (!body.auth || body.auth === 'none') return auth;
  auth.enabled = true;
  auth.method = body.auth;
  if (body.auth === 'bearer' || body.auth === 'apikey') auth.token = body.authToken ? String(body.authToken) : '';
  if (body.auth === 'apikey') {
    if (body.authApiKeyName) auth.apiKeyName = String(body.authApiKeyName);
    if (body.authApiKeyLoc === 'query' || body.authApiKeyLoc === 'header') auth.apiKeyLoc = body.authApiKeyLoc;
  }
  if (body.auth === 'basic') {
    auth.user = body.authUser ? String(body.authUser) : '';
    auth.pass = body.authPass ? String(body.authPass) : '';
  }
  return auth;
}

function createRealtimeEndpoint(ctx, body, workspaceId) {
  const store = ctx.store;
  const protocol = String(body.protocol || '').toLowerCase();
  if (!REALTIME_PROTOCOLS.has(protocol)) throw new ApiError(400, 'Unsupported realtime protocol', { protocol: 'Choose WebSocket, Socket.IO, or GraphQL' });
  const type = body.type === 'mock' ? 'mock' : body.type === 'inspector' ? 'inspector' : null;
  if (!type) throw new ApiError(400, 'Endpoint type must be inspector or mock', { type: 'Choose Inspector or Mock' });
  const slug = uniqueSlug(store, body.slug ? slugify(body.slug) : slugify(body.name) || newId(protocol));
  const errors = validateInspector({ name: body.name, slug }, store.allSlugs());
  if (!isEmpty(errors)) throw new ApiError(400, 'Validation failed', errors);
  const sdl = protocol === 'graphql' ? graphqlSchemaOrThrow(body.sdl == null ? DEFAULT_GRAPHQL_SDL : body.sdl) : null;
  const projectId = resolveProject(store, workspaceId, body);
  const config = {
    auth: initialAuth(body),
    hmac: { ...defaultHmac(), ...(body.hmac && typeof body.hmac === 'object' ? body.hmac : {}) },
    rate: { ...defaultRate(), ...(body.rate && typeof body.rate === 'object' ? body.rate : {}) },
    realtime: realtimeConfigOrThrow(body.realtime || defaultRealtimeConfig()),
    rules: [], ruleMatch: 'all',
  };
  const id = store.createEndpoint({ workspaceId, projectId, type, protocol, name: String(body.name).trim(), slug, config });
  if (sdl != null) store.setGraphqlSchema(id, sdl);
  return presentEndpoint(ctx, store.getEndpoint(id));
}

function fixtureBody(value) {
  if (value == null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function fixtureObject(value, field) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, `${field} must be an object`, { [field]: 'Must be an object' });
  return value;
}

function manualEventContext(fixture, scenario, endpoint, route) {
  const root = fixture && typeof fixture === 'object' ? fixture : {};
  const request = fixtureObject(root.request, 'request');
  const response = fixtureObject(root.response, 'response');
  const requestBody = fixtureBody(request.body);
  const responseBody = fixtureBody(response.body == null ? scenario.body : response.body);
  // {{params.id}} has a value in a try as well: that of the path, or a 1.
  const pattern = (route || endpoint).path || '/';
  const params = Object.fromEntries([...pattern.matchAll(/(?<=^|\/)(?::([\w-]+)|\{([\w-]+)\})(?=\/|$)/g)].map(([, a, b]) => [a || b, '1']));
  const found = request.path && matchPath(pattern, 'prefix', request.path);
  return buildEventContext({
    params: { ...params, ...(found ? found.params : {}) },
    request: {
      method: request.method || endpoint.method || 'POST',
      path: request.path || `/${endpoint.slug}`,
      subpath: request.subpath || request.path || '/',
      headers: fixtureObject(request.headers, 'request.headers'),
      query: fixtureObject(request.query, 'request.query'),
      body: requestBody,
    },
    response: {
      status: response.status == null ? scenario.status : Number(response.status),
      headers: response.headers == null ? scenario.headers : fixtureObject(response.headers, 'response.headers'),
      body: responseBody,
    },
  });
}

export function createApiRouter() {
  const r = new Router();

  // ---------- bootstrap state ----------
  r.get('/state', ({ ctx }) => {
    const store = ctx.store;
    const activeWs = store.getActiveWorkspace();
    return {
      workspaces: store.listWorkspaces(),
      activeWorkspace: activeWs,
      sidebarCollapsed: store.getSidebarCollapsed(),
      counts: store.counts(activeWs),
      funnel: store.getFunnel(),
      baseUrls: baseUrls(ctx),
      templateCatalog: publicTemplateCatalog(),
      retention: store.getRetention(),
    };
  });
  r.get('/version', ({ ctx }) => ({ name: 'sidegate', version: version(), instanceId: ctx.instanceId, apiVersion: 1 }));
  r.get('/openapi.json', () => openApiDocument(version()));

  // ---------- storage ----------
  r.get('/storage', ({ ctx }) => ({ ...ctx.store.storageStats(), retention: ctx.store.getRetention(), largestEndpoints: ctx.store.largestEndpoints() }));
  r.patch('/storage/retention', ({ ctx, body }) => ctx.store.setRetention(body));
  r.post('/storage/compact', ({ ctx }) => ctx.store.compact());
  r.post('/storage/backup', ({ ctx }) => {
    const file = backupDb(ctx.db, ctx.config.dbPath, 'manual');
    if (!file) throw new ApiError(409, 'An in-memory database cannot be backed up');
    return { file };
  });

  r.post('/prefs/sidebar', ({ ctx, body }) => {
    ctx.store.setSidebarCollapsed(!!body.collapsed);
    return { ok: true, collapsed: ctx.store.getSidebarCollapsed() };
  });

  // ---------- workspaces ----------
  r.get('/workspaces', ({ ctx }) => ctx.store.listWorkspaces());
  r.post('/workspaces', ({ ctx, body }) => {
    if (!body.name || !String(body.name).trim()) throw new ApiError(400, 'Name is required', { name: 'Required' });
    const ws = ctx.store.createWorkspace(body);
    if (body.activate !== false) ctx.store.setActiveWorkspace(ws.id);
    return ws;
  });
  r.patch('/workspaces/:id', ({ ctx, params, body }) => {
    const ws = ctx.store.updateWorkspace(params.id, body);
    if (!ws) throw new ApiError(404, 'Workspace not found');
    return ws;
  });
  r.delete('/workspaces/:id', ({ ctx, params }) => {
    const res = ctx.store.deleteWorkspace(params.id);
    if (!res.ok) {
      if (res.reason === 'last-workspace') throw new ApiError(409, 'Cannot delete the last workspace');
      throw new ApiError(404, 'Workspace not found');
    }
    return { ok: true, active: res.active };
  });
  r.post('/workspaces/:id/activate', ({ ctx, params }) => {
    if (!ctx.store.getWorkspace(params.id)) throw new ApiError(404, 'Workspace not found');
    ctx.store.setActiveWorkspace(params.id);
    return { ok: true, active: params.id };
  });

  // ---------- projects ----------
  r.get('/workspaces/:id/projects', ({ ctx, params }) => ctx.store.listProjects(params.id));
  r.post('/projects', ({ ctx, body }) => {
    const workspaceId = body.workspaceId || ctx.store.getActiveWorkspace();
    if (!ctx.store.getWorkspace(workspaceId)) throw new ApiError(400, 'Unknown workspace', { workspaceId: 'Not found' });
    const p = ctx.store.createProject(workspaceId, body.name);
    if (!p) throw new ApiError(400, 'Project name is required');
    return p;
  });
  r.patch('/projects/:id', ({ ctx, params, body }) => {
    const res = ctx.store.updateProject(params.id, body.name);
    if (!res.ok) {
      if (res.reason === 'not-found') throw new ApiError(404, 'Project not found');
      if (res.reason === 'duplicate-name') throw new ApiError(400, 'A project with that name already exists', { name: 'Name already in use' });
      throw new ApiError(400, 'Project name is required', { name: 'Required' });
    }
    return res.project;
  });
  r.delete('/projects/:id', ({ ctx, params }) => {
    if (!ctx.store.getProject(params.id)) throw new ApiError(404, 'Project not found');
    ctx.store.deleteProject(params.id);
    return { ok: true };
  });

  // ---------- endpoints ----------
  r.get('/endpoints', ({ ctx, query }) => {
    const workspaceId = query.workspace || ctx.store.getActiveWorkspace();
    const eps = ctx.store.listEndpoints({ workspaceId, type: query.type, protocol: query.protocol });
    return eps.map((e) => presentEndpoint(ctx, e));
  });

  r.post('/endpoints', ({ ctx, body }) => {
    const store = ctx.store;
    const workspaceId = body.workspaceId || store.getActiveWorkspace();
    if (!store.getWorkspace(workspaceId)) throw new ApiError(400, 'Unknown workspace');
    const protocol = body.protocol == null ? 'http' : String(body.protocol).toLowerCase();
    if (protocol !== 'http') return createRealtimeEndpoint(ctx, body, workspaceId);

    assertRules(body.rules);
    assertUnmasked(body);
    if (body.type === 'mock') {
      const first = scenarioInput({ name: 'Default', status: body.status || 200, delay: body.delay || 0, contentType: body.contentType || 'application/json', headers: body.headers, body: body.body === undefined ? '{}' : body.body });
      const scenarios = body.scenarios && body.scenarios.length ? body.scenarios.map(scenarioInput) : [first];
      if (!scenarios.some((sc) => sc.active)) scenarios[0].active = true;
      const errors = validateMock(
        { name: body.name, path: body.path, slug: body.slug ? slugify(body.slug) : '' },
        store.allSlugs(),
      );
      if (!isEmpty(errors)) throw new ApiError(400, 'Validation failed', errors);
      const slug = uniqueSlug(store, body.slug ? slugify(body.slug) : slugify(body.name) || newId('mock'));
      const auth = initialAuth(body);
      const projectId = resolveProject(store, workspaceId, body);
      const id = store.tx(() => {
        const created = store.createEndpoint({
        workspaceId, projectId, type: 'mock', name: String(body.name).trim(), slug,
        method: body.method || 'POST', path: body.path, pathMode: body.pathMode || 'exact',
        allowedMethods: body.allowedMethods || null, mode: body.mode || 'single',
        config: { auth, hmac: { ...defaultHmac(), ...body.hmac }, rate: { ...defaultRate(), ...body.rate }, rules: [], ruleMatch: 'all' },
        });
        for (const scenario of scenarios) store.addScenario(created, scenario);
        applyCreateOptions(store, created, body);
        return created;
      });
      return presentEndpoint(ctx, store.getEndpoint(id));
    }

    // inspector (webhook)
    const errors = validateInspector({ name: body.name, slug: body.slug ? slugify(body.slug) : body.slug }, store.allSlugs());
    if (!isEmpty(errors)) throw new ApiError(400, 'Validation failed', errors);
    const auth = initialAuth(body);
    const forwardTarget = forwardTargetOrThrow(ctx, body.forwardTarget);
    let hmac = { ...defaultHmac(), ...body.hmac };
    if (body.validate) {
      hmac = { ...presetHmac(body.provider || 'custom', hmac), enabled: true };
      // Optional: a real provider's signing secret usually only exists after
      // you register this URL with them, so this is never required here —
      // but if the user already has it (e.g. pasted from a provider
      // dashboard, or testing against their own sender), capture it now
      // instead of forcing a trip to Endpoint Settings first.
      if (body.hmacSecret && String(body.hmacSecret).trim()) hmac.secret = String(body.hmacSecret).trim();
    }
    const projectId = resolveProject(store, workspaceId, body);
    const id = store.createEndpoint({
      workspaceId, projectId, type: 'inspector', name: String(body.name).trim(), slug: slugify(body.slug),
      forwardTarget,
      config: { auth, hmac, rate: { ...defaultRate(), ...body.rate }, rules: body.rules || [], ruleMatch: body.ruleMatch || 'all' },
    });
    applyCreateOptions(store, id, body);
    return presentEndpoint(ctx, store.getEndpoint(id));
  });

  r.get('/endpoints/:id', ({ ctx, params }) => {
    const ep = ctx.store.getEndpoint(params.id);
    if (!ep) throw new ApiError(404, 'Endpoint not found');
    return presentEndpoint(ctx, ep);
  });

  r.get('/endpoints/:id/secrets', ({ ctx, params }) => {
    const ep = ctx.store.getEndpoint(params.id);
    if (!ep) throw new ApiError(404, 'Endpoint not found');
    const { token, pass } = ep.config.auth;
    const { secret, previousSecret = '' } = ep.config.hmac;
    return { auth: { token, pass }, hmac: { secret, previousSecret } };
  });

  r.patch('/endpoints/:id', ({ ctx, params, body }) => {
    const store = ctx.store;
    const cur = store.getEndpoint(params.id);
    if (!cur) throw new ApiError(404, 'Endpoint not found');
    const patch = { ...body };
    assertUnmasked(patch);
    assertRecord(ctx, cur.type, body.record);
    assertSchema(body.validation);
    assertRules(body.rules);
    if (body.type) throw new ApiError(400, 'The type cannot be changed', { type: 'Create a new endpoint instead' });
    // Choosing a provider means its algorithm and header, unless given too.
    if (body.hmac && body.hmac.provider && body.hmac.provider !== cur.config.hmac.provider) patch.hmac = { ...presetHmac(body.hmac.provider, {}), ...body.hmac };
    if ('forwardTarget' in body) patch.forwardTarget = forwardTargetOrThrow(ctx, body.forwardTarget);
    const nextProtocol = body.protocol == null ? cur.protocol : String(body.protocol).toLowerCase();
    if (nextProtocol !== 'http' && !REALTIME_PROTOCOLS.has(nextProtocol)) throw new ApiError(400, 'Unsupported protocol', { protocol: 'Unsupported protocol' });
    if (body.protocol != null) patch.protocol = nextProtocol;
    if (body.realtime != null) patch.realtime = realtimeConfigOrThrow(body.realtime, cur.config.realtime);
    if (body.sdl != null && nextProtocol !== 'graphql') throw new ApiError(400, 'SDL is only available for GraphQL endpoints', { sdl: 'Endpoint is not GraphQL' });
    if (body.slug != null) {
      const slug = slugify(body.slug);
      if (!slug) throw new ApiError(400, 'Invalid slug', { slug: 'A slug is required' });
      if (store.slugExists(slug, params.id)) throw new ApiError(400, 'Address in use', { slug: takenBy(store, slug) });
      patch.slug = slug;
    }
    if (body.projectName || body.projectId) patch.projectId = resolveProject(store, cur.workspace_id, body);
    if (nextProtocol !== cur.protocol && !['http', 'graphql'].includes(nextProtocol) && cur.config.hmac.enabled && !(body.hmac && body.hmac.enabled === false)) {
      throw new ApiError(409, 'This protocol cannot verify signatures. Turn signature verification off first.', { protocol: 'Signature verification is on' });
    }
    const sdl = nextProtocol === 'graphql' && (body.sdl != null || cur.protocol !== 'graphql') ? graphqlSchemaOrThrow(body.sdl == null ? DEFAULT_GRAPHQL_SDL : body.sdl) : null;
    store.tx(() => {
      store.updateEndpoint(params.id, patch);
      if (sdl != null) store.setGraphqlSchema(params.id, sdl);
    });
    // Open connections were accepted under the old rules.
    if (ctx.realtime && cur.protocol !== 'http') {
      if (nextProtocol !== cur.protocol) ctx.realtime.disconnectEndpoint(params.id, 'protocol_changed');
      else if (body.auth || body.slug || body.realtime && (body.realtime.allowedOrigins || body.realtime.authSource)) ctx.realtime.disconnectEndpoint(params.id, 'config_changed');
      else ctx.realtime.refreshEndpoint(params.id);
    }
    return presentEndpoint(ctx, store.getEndpoint(params.id));
  });

  r.delete('/endpoints/:id', ({ ctx, params }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    if (ctx.realtime && ctx.realtime.disconnectEndpoint) ctx.realtime.disconnectEndpoint(params.id, 'endpoint_deleted');
    ctx.store.deleteEndpoint(params.id);
    return { ok: true };
  });

  // ---------- realtime sessions ----------
  r.get('/endpoints/:id/realtime-sessions', ({ ctx, params, query }) => {
    assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    return ctx.store.listRealtimeSessions({ endpointId: params.id, state: query.state, limit: query.limit });
  });
  r.get('/realtime-sessions/:id', ({ ctx, params }) => {
    const session = ctx.store.getRealtimeSession(params.id, { details: true });
    if (!session) throw new ApiError(404, 'Realtime session not found');
    return session;
  });
  r.post('/realtime-sessions/:id/disconnect', ({ ctx, params }) => {
    const current = ctx.store.getRealtimeSession(params.id);
    if (!current) throw new ApiError(404, 'Realtime session not found');
    const session = ctx.realtime && ctx.realtime.disconnect
      ? ctx.realtime.disconnect(params.id)
      : ctx.store.closeRealtimeSession(params.id, { code: 1001, reason: 'admin_disconnect' });
    return session;
  });
  r.delete('/endpoints/:id/realtime-sessions', ({ ctx, params, query }) => {
    // Clearing the history leaves clients alone unless asked to disconnect them.
    const open = query.disconnect === '1';
    assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (open && ctx.realtime && ctx.realtime.disconnectEndpoint) ctx.realtime.disconnectEndpoint(params.id, 'history_cleared');
    ctx.store.clearRealtimeSessions(params.id, { open });
    return { ok: true };
  });
  r.post('/endpoints/:id/realtime-test', async ({ ctx, params, body }) => {
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (!ctx.realtime || !ctx.realtime.runTest) throw new ApiError(503, 'Realtime runtime is unavailable');
    return ctx.realtime.runTest(endpoint, body);
  });

  // ---------- WebSocket / Socket.IO mock scripts ----------
  r.get('/endpoints/:id/realtime-scripts', ({ ctx, params }) => {
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (endpoint.type !== 'mock' || endpoint.protocol === 'graphql') throw new ApiError(400, 'Scripts are available for WebSocket and Socket.IO mocks only');
    return ctx.store.listRealtimeScripts(params.id);
  });
  r.post('/endpoints/:id/realtime-scripts', ({ ctx, params, body }) => {
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (endpoint.type !== 'mock' || endpoint.protocol === 'graphql') throw new ApiError(400, 'Scripts are available for WebSocket and Socket.IO mocks only');
    return ctx.store.addRealtimeScript(params.id, realtimeScriptOrThrow(body));
  });
  r.patch('/realtime-scripts/:id', ({ ctx, params, body }) => {
    const current = ctx.store.getRealtimeScript(params.id);
    if (!current) throw new ApiError(404, 'Realtime script not found');
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(current.endpointId));
    if (endpoint.type !== 'mock' || endpoint.protocol === 'graphql') throw new ApiError(400, 'Scripts are unavailable for this endpoint');
    return ctx.store.updateRealtimeScript(params.id, realtimeScriptOrThrow(body, current));
  });
  r.delete('/realtime-scripts/:id', ({ ctx, params }) => {
    if (!ctx.store.getRealtimeScript(params.id)) throw new ApiError(404, 'Realtime script not found');
    ctx.store.deleteRealtimeScript(params.id);
    return { ok: true };
  });
  r.post('/realtime-scripts/:id/move', ({ ctx, params, body }) => {
    if (body.direction !== 'up' && body.direction !== 'down') throw new ApiError(400, 'direction must be "up" or "down"');
    const script = ctx.store.moveRealtimeScript(params.id, body.direction);
    if (!script) throw new ApiError(404, 'Realtime script not found');
    return script;
  });
  r.post('/realtime-scripts/:id/steps', ({ ctx, params, body }) => {
    const script = ctx.store.getRealtimeScript(params.id);
    if (!script) throw new ApiError(404, 'Realtime script not found');
    return ctx.store.addRealtimeStep(params.id, realtimeStepOrThrow(body));
  });
  r.patch('/realtime-steps/:id', ({ ctx, params, body }) => {
    const current = ctx.store.getRealtimeStep(params.id);
    if (!current) throw new ApiError(404, 'Realtime script step not found');
    return ctx.store.updateRealtimeStep(params.id, realtimeStepOrThrow(body, current));
  });
  r.delete('/realtime-steps/:id', ({ ctx, params }) => {
    if (!ctx.store.getRealtimeStep(params.id)) throw new ApiError(404, 'Realtime script step not found');
    ctx.store.deleteRealtimeStep(params.id);
    return { ok: true };
  });
  r.post('/realtime-steps/:id/move', ({ ctx, params, body }) => {
    if (body.direction !== 'up' && body.direction !== 'down') throw new ApiError(400, 'direction must be "up" or "down"');
    const step = ctx.store.moveRealtimeStep(params.id, body.direction);
    if (!step) throw new ApiError(404, 'Realtime script step not found');
    return step;
  });

  // ---------- GraphQL schema and fixtures ----------
  r.post('/graphql/validate', ({ body }) => {
    const result = validateGraphqlSdl(body.sdl);
    if (result.valid) return { valid: true };
    return { valid: false, message: result.message, line: result.line, column: result.column };
  });
  r.get('/endpoints/:id/graphql/schema', ({ ctx, params }) => {
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (endpoint.protocol !== 'graphql') throw new ApiError(400, 'Not a GraphQL endpoint');
    return ctx.store.getGraphqlSchema(params.id);
  });
  r.put('/endpoints/:id/graphql/schema', ({ ctx, params, body }) => {
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (endpoint.protocol !== 'graphql') throw new ApiError(400, 'Not a GraphQL endpoint');
    return ctx.store.setGraphqlSchema(params.id, graphqlSchemaOrThrow(body.sdl));
  });
  r.get('/endpoints/:id/graphql/fixtures', ({ ctx, params }) => {
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (endpoint.protocol !== 'graphql') throw new ApiError(400, 'Not a GraphQL endpoint');
    return ctx.store.listGraphqlFixtures(params.id);
  });
  r.post('/endpoints/:id/graphql/fixtures', ({ ctx, params, body }) => {
    const endpoint = assertRealtimeEndpoint(ctx.store.getEndpoint(params.id));
    if (endpoint.protocol !== 'graphql') throw new ApiError(400, 'Not a GraphQL endpoint');
    return ctx.store.addGraphqlFixture(params.id, graphqlFixtureOrThrow(body));
  });
  r.patch('/graphql-fixtures/:id', ({ ctx, params, body }) => {
    const current = ctx.store.getGraphqlFixture(params.id);
    if (!current) throw new ApiError(404, 'GraphQL fixture not found');
    return ctx.store.updateGraphqlFixture(params.id, graphqlFixtureOrThrow(body, current));
  });
  r.delete('/graphql-fixtures/:id', ({ ctx, params }) => {
    if (!ctx.store.getGraphqlFixture(params.id)) throw new ApiError(404, 'GraphQL fixture not found');
    ctx.store.deleteGraphqlFixture(params.id);
    return { ok: true };
  });
  r.post('/graphql-fixtures/:id/move', ({ ctx, params, body }) => {
    if (body.direction !== 'up' && body.direction !== 'down') throw new ApiError(400, 'direction must be "up" or "down"');
    const fixture = ctx.store.moveGraphqlFixture(params.id, body.direction);
    if (!fixture) throw new ApiError(404, 'GraphQL fixture not found');
    return fixture;
  });

  // ---------- routes of a mock server ----------
  const mockOf = (ctx, id) => {
    const ep = ctx.store.getEndpoint(id);
    if (!ep || ep.type !== 'mock' || ep.protocol !== 'http') throw new ApiError(400, 'Not an HTTP mock');
    return ep;
  };
  const routeView = (ctx, id) => { const { endpointId } = ownerOf(ctx.store, 'route', id); return endpointId ? presentEndpoint(ctx, ctx.store.getEndpoint(endpointId)).routes.find((route) => route.id === id) : null; };
  r.post('/endpoints/:id/routes', ({ ctx, params, body }) => {
    const ep = mockOf(ctx, params.id);
    if (!body.methods.length) throw new ApiError(400, 'Choose at least one method', { methods: 'Required' });
    assertSchema(body.validation);
    if (ep.routes.length >= 500) throw new ApiError(400, 'A mock server can have at most 500 routes');
    assertRoute(ctx, ep, body);
    const scenarios = (body.scenarios || [{ name: 'Default', status: 200, body: '{}' }]).map(scenarioInput);
    if (scenarios.length && !scenarios.some((s) => s.active)) scenarios[0].active = true;
    const id = ctx.store.tx(() => {
      const route = ctx.store.addRoute(params.id, body);
      for (const scenario of scenarios) ctx.store.addScenario(params.id, { ...scenario, routeId: route.id });
      return route.id;
    });
    return routeView(ctx, id);
  });
  r.patch('/routes/:id', ({ ctx, params, body }) => {
    const route = ctx.store.getRoute(params.id);
    if (!route) throw new ApiError(404, 'Route not found');
    assertSchema(body.validation);
    assertRoute(ctx, ctx.store.getEndpoint(route.endpointId), { ...route, ...body }, route.id);
    ctx.store.updateRoute(params.id, body);
    return routeView(ctx, params.id);
  });
  r.delete('/routes/:id', ({ ctx, params }) => {
    if (!ctx.store.deleteRoute(params.id)) throw new ApiError(404, 'Route not found');
    return { ok: true };
  });
  r.get('/endpoints/:id/state', ({ ctx, params }) => { mockOf(ctx, params.id); return { values: ctx.store.getState(params.id) }; });
  r.put('/endpoints/:id/state', ({ ctx, params, body }) => {
    mockOf(ctx, params.id);
    ctx.store.tx(() => {
      for (const key of Object.keys(ctx.store.getState(params.id))) ctx.store.setState(params.id, key, undefined);
      for (const [key, value] of Object.entries(body.values)) ctx.store.setState(params.id, key, value);
    });
    return { values: ctx.store.getState(params.id) };
  });
  r.post('/endpoints/:id/reset', ({ ctx, params, body }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    ctx.store.resetMock(params.id);
    if (body.history) ctx.store.clearRequests(params.id);
    return { ok: true };
  });

  // ---------- import, configuration files and events ----------
  const readable = (work) => { try { return work(); } catch (error) { if (error instanceof ImportError) throw new ApiError(400, error.message, { text: error.message }); throw error; } };
  const workspaceOf = (ctx, id) => { const chosen = id || ctx.store.getActiveWorkspace(); if (!ctx.store.getWorkspace(chosen)) throw new ApiError(400, 'Unknown workspace', { workspaceId: 'Not found' }); return chosen; };
  const within = (rc) => (method, path, options) => callRoute(rc.ctx, method, path, { ...options, actor: rc.actor });
  r.post('/import/preview', ({ body }) => readable(() => planImport(body.text, body)));
  r.post('/import', async (rc) => {
    const { ctx, body } = rc;
    const plan = readable(() => planImport(body.text, body));
    const wanted = body.routes && new Set(body.routes);
    const routes = plan.routes.filter((route) => !wanted || route.methods.some((m) => wanted.has(`${m} ${route.path}`)));
    if (!routes.length) throw new ApiError(400, 'No route was selected', { routes: 'Nothing matches' });
    const [first, ...rest] = routes;
    const call = within(rc);
    const created = await call('POST', '/endpoints', { body: { type: 'mock', name: plan.name, slug: body.slug || uniqueSlug(ctx.store, plan.slug), workspaceId: workspaceOf(ctx, body.workspaceId), ...(body.projectName ? { projectName: body.projectName } : {}), method: first.methods[0], path: first.path, scenarios: first.scenarios } });
    const skipped = [];
    for (const route of rest) {
      try { await call('POST', `/endpoints/${created.id}/routes`, { body: route }); }
      catch (error) { if (!(error instanceof ApiError)) throw error; skipped.push({ route: `${route.methods[0]} ${route.path}`, reason: error.message }); }
    }
    return { ...presentEndpoint(ctx, ctx.store.getEndpoint(created.id)), imported: routes.length - skipped.length, skipped, warnings: plan.warnings };
  });
  r.get('/config', ({ ctx, query, res }) => {
    const doc = exportConfig(ctx.store, workspaceOf(ctx, query.workspace), query.endpoint);
    if (query.format === 'json') return doc;
    res.writeHead(200, { 'Content-Type': 'application/yaml; charset=utf-8', 'Content-Disposition': 'attachment; filename="sidegate.yaml"' });
    res.end(toYaml(doc));
  });
  r.post('/config/diff', ({ ctx, body }) => readable(() => diffConfig(ctx.store, workspaceOf(ctx, body.workspaceId), readConfig(body.text), { prune: body.prune, env: { ...process.env, ...body.variables } })));
  r.post('/config/apply', async (rc) => {
    const { ctx, body } = rc;
    const doc = readable(() => readConfig(body.text));
    const workspaceId = workspaceOf(ctx, body.workspaceId);
    const done = await applyConfig(within(rc), ctx.store, doc, { workspaceId, prune: body.prune, env: { ...process.env, ...body.variables } });
    if ([...done.create, ...done.update, ...done.remove].some((item) => item.kind)) ctx.events.broadcast('change', { entity: 'test', action: 'updated', id: null, endpointId: null, workspaceId, actor: rc.actor });
    return done;
  });
  r.get('/events/catalog', () => EVENT_CATALOG.map(({ events, ...provider }) => ({ ...provider, events: events.map(({ body, ...event }) => ({ ...event, body: eventText(body) })) })));
  r.get('/packs', () => PACKS.map(({ file, ...pack }) => pack));
  r.post('/packs/:id', async (rc) => {
    const { ctx, params, body } = rc;
    const pack = packText(params.id);
    if (!pack) throw new ApiError(404, 'Pack not found');
    const doc = readConfig(pack);
    const taken = doc.endpoints.filter((ep) => ctx.store.getEndpointBySlug(ep.slug)).map((ep) => ep.slug);
    if (taken.length) throw new ApiError(409, `Already in use: ${taken.join(', ')}. Delete or rename it first.`);
    const done = await applyConfig(within(rc), ctx.store, doc, { workspaceId: workspaceOf(ctx, body.workspaceId), env: Object.fromEntries(['SIDEGATE_INGEST', 'SIDEDOOR_INGEST'].map((name) => [name, `http://localhost:${ctx.ingestPort}`])) });
    if (done.problems.length) throw new Error(`Pack ${params.id}: ${JSON.stringify(done.problems)}`);
    return { created: doc.endpoints.map((ep) => presentEndpoint(ctx, ctx.store.getEndpointBySlug(ep.slug))).map(({ id, name, slug, urls }) => ({ id, name, slug, urls })) };
  });
  r.get('/search', ({ ctx, query }) => {
    if (!query.q || query.q.trim().length < 2) throw new ApiError(400, 'Type at least two characters', { q: 'Too short' });
    return ctx.store.searchAll({ headers: query.headers !== '0', q: query.q.slice(0, 200), workspaceId: query.workspace, limit: Math.min(100, Math.max(1, Number(query.limit) || 30)) });
  });
  r.get('/saved-filters', ({ ctx }) => ctx.store.getSavedFilters());
  r.put('/saved-filters', ({ ctx, body }) => ctx.store.setSavedFilters(body.filters));
  r.post('/events/simulate', ({ ctx, body }) => simulateDeliveries(ctx, body));
  r.post('/events/send', async ({ ctx, body }) => { const { sentHeaders: _sentHeaders, ...sent } = await sendProviderEvent(ctx, body); return sent; });

  // ---------- scenarios ----------
  r.post('/endpoints/:id/scenarios', ({ ctx, params, body }) => {
    const ep = ctx.store.getRawEndpoint(params.id);
    if (!ep || ep.type !== 'mock') throw new ApiError(400, 'Not a mock endpoint');
    assertRouteOf(ctx, params.id, body.routeId);
    return ctx.store.addScenario(params.id, scenarioInput(body));
  });
  r.patch('/scenarios/:id', ({ ctx, params, body }) => {
    const sc = ctx.store.updateScenario(params.id, scenarioInput({ ...body, contentType: body.contentType || (ctx.store.getScenario(params.id) || {}).contentType }));
    if (!sc) throw new ApiError(404, 'Scenario not found');
    return sc;
  });
  r.delete('/scenarios/:id', ({ ctx, params }) => {
    const scenario = ctx.store.getScenario(params.id);
    if (!scenario) throw new ApiError(404, 'Scenario not found');
    ctx.store.deleteScenario(params.id);
    // A mock with scenarios always has one that answers.
    const next = ctx.store.listScenarios(scenario.endpointId).find((other) => other.routeId === scenario.routeId);
    if (scenario.active && next) ctx.store.activateScenario(scenario.endpointId, next.id);
    return { ok: true };
  });
  r.post('/scenarios/:id/activate', ({ ctx, params }) => {
    const sc = ctx.store.getScenario(params.id);
    if (!sc) throw new ApiError(404, 'Scenario not found');
    ctx.store.activateScenario(sc.endpointId, params.id);
    return { ok: true };
  });

  // ---------- scenario async events ----------
  r.get('/scenarios/:id/events', ({ ctx, params }) => {
    if (!ctx.store.getScenario(params.id)) throw new ApiError(404, 'Scenario not found');
    return ctx.store.listScenarioEvents(params.id).map(maskAsyncEvent);
  });
  r.post('/scenarios/:id/events', ({ ctx, params, body }) => {
    const scenario = ctx.store.getScenario(params.id);
    if (!scenario) throw new ApiError(404, 'Scenario not found');
    if (ctx.store.listScenarioEvents(params.id).length >= EVENT_LIMITS.maxEventsPerScenario) {
      throw new ApiError(400, `A scenario can have at most ${EVENT_LIMITS.maxEventsPerScenario} async events`);
    }
    assertUnmasked(body.request);
    return maskAsyncEvent(ctx.store.addScenarioEvent(params.id, normalizedEventOrThrow(body)));
  });
  r.patch('/scenario-events/:id', ({ ctx, params, body }) => {
    const current = ctx.store.getScenarioEvent(params.id);
    if (!current) throw new ApiError(404, 'Async event not found');
    assertUnmasked(body.request);
    const event = ctx.store.updateScenarioEvent(params.id, normalizedEventOrThrow(body, current));
    if (ctx.dispatcher) ctx.dispatcher.wake();
    return maskAsyncEvent(event);
  });
  r.delete('/scenario-events/:id', ({ ctx, params }) => {
    if (!ctx.store.getScenarioEvent(params.id)) throw new ApiError(404, 'Async event not found');
    ctx.store.deleteScenarioEvent(params.id);
    if (ctx.dispatcher) ctx.dispatcher.wake();
    return { ok: true };
  });
  r.post('/scenario-events/:id/move', ({ ctx, params, body }) => {
    if (body.direction !== 'up' && body.direction !== 'down') throw new ApiError(400, 'direction must be "up" or "down"');
    const event = ctx.store.moveScenarioEvent(params.id, body.direction);
    if (!event) throw new ApiError(404, 'Async event not found');
    return maskAsyncEvent(event);
  });
  r.post('/scenarios/:id/event-runs/test', ({ ctx, params, body }) => {
    const scenario = ctx.store.getScenario(params.id);
    if (!scenario) throw new ApiError(404, 'Scenario not found');
    const endpoint = ctx.store.getRawEndpoint(scenario.endpointId);
    if (!endpoint || endpoint.type !== 'mock') throw new ApiError(400, 'Scenario is not attached to a mock endpoint');
    const events = ctx.store.listScenarioEvents(scenario.id).filter((event) => event.enabled);
    if (!events.length) throw new ApiError(409, 'Enable at least one async event before running a test flow');
    const run = ctx.store.createEventRun({
      endpointId: endpoint.id, scenarioId: scenario.id, source: 'test', events,
      context: manualEventContext(body, scenario, endpoint, scenario.routeId && ctx.store.getRoute(scenario.routeId)),
    });
    ctx.events.broadcast('delivery', { endpointId: endpoint.id, run });
    if (ctx.dispatcher) ctx.dispatcher.wake();
    return run;
  });

  // ---------- async delivery history ----------
  r.get('/endpoints/:id/event-runs', ({ ctx, params, query }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    return ctx.store.listEventRuns({ endpointId: params.id, status: query.status, source: query.source, limit: query.limit });
  });
  r.get('/event-runs/:id', ({ ctx, params }) => {
    const run = ctx.store.getEventRun(params.id, { details: true });
    if (!run) throw new ApiError(404, 'Delivery run not found');
    return run;
  });
  r.post('/event-runs/:id/cancel', ({ ctx, params }) => {
    const run = ctx.store.cancelEventRun(params.id);
    if (!run) throw new ApiError(404, 'Delivery run not found');
    if (ctx.dispatcher) ctx.dispatcher.cancelRun(params.id);
    ctx.events.broadcast('delivery', { endpointId: run.endpointId, run: ctx.store.getEventRun(params.id) });
    return run;
  });

  r.post('/event-runs/:id/again', ({ ctx, params }) => {
    if (!ctx.store.getEventRun(params.id)) throw new ApiError(404, 'Delivery run not found');
    const run = ctx.store.againEventRun(params.id, (earlier, events) => {
      const context = contextAgain(ctx, earlier, events);
      if (!context) throw new ApiError(409, 'The request that caused these callbacks is gone, so there is nothing to fill them with');
      return context;
    });
    if (!run) throw new ApiError(409, 'This response has no callbacks any more');
    ctx.events.broadcast('delivery', { endpointId: run.endpointId, run });
    if (ctx.dispatcher) ctx.dispatcher.wake();
    return run;
  });

  // ---------- match rules ----------
  r.post('/endpoints/:id/match-rules', ({ ctx, params, body }) => {
    const ep = ctx.store.getRawEndpoint(params.id);
    if (!ep || ep.type !== 'mock') throw new ApiError(400, 'Not a mock endpoint');
    assertMatchRule(ctx, params.id, body);
    return ctx.store.addMatchRule(params.id, body);
  });
  r.patch('/match-rules/:id', ({ ctx, params, body }) => {
    const owner = ownerOf(ctx.store, 'match-rule', params.id).endpointId;
    if (!owner) throw new ApiError(404, 'Rule not found');
    assertMatchRule(ctx, owner, { ...ctx.store.listMatchRules(owner).find((item) => item.id === params.id), ...body });
    const rule = ctx.store.updateMatchRule(params.id, body);
    if (!rule) throw new ApiError(404, 'Rule not found');
    return rule;
  });
  r.delete('/match-rules/:id', ({ ctx, params }) => {
    if (!ownerOf(ctx.store, 'match-rule', params.id).endpointId) throw new ApiError(404, 'Rule not found');
    ctx.store.deleteMatchRule(params.id);
    return { ok: true };
  });
  r.post('/match-rules/:id/move', ({ ctx, params, body }) => {
    if (body.direction !== 'up' && body.direction !== 'down') throw new ApiError(400, 'direction must be "up" or "down"');
    const rule = ctx.store.moveMatchRule(params.id, body.direction);
    if (!rule) throw new ApiError(404, 'Rule not found');
    return rule;
  });

  // ---------- requests ----------
  r.get('/endpoints/:id/requests', ({ ctx, params, query }) => {
    const ep = ctx.store.getRawEndpoint(params.id);
    if (!ep) throw new ApiError(404, 'Endpoint not found');
    return ctx.store.listRequests({
      endpointId: params.id, search: query.search, method: query.method,
      after: query.after != null ? Number(query.after) : undefined,
      limit: Math.min(Math.max(1, Number(query.limit) || 500), 1000),
    }).map(({ rawHeaders, ...request }) => request);
  });
  r.get('/endpoints/:id/requests/page', ({ ctx, params, query }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    return ctx.store.pageRequests({ ...query, endpointId: params.id });
  });
  r.post('/endpoints/:id/requests/delete', ({ ctx, params, body }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    return { deleted: ctx.store.tx(() => body.ids.filter((id) => ownerOf(ctx.store, 'request', id).endpointId === params.id && ctx.store.deleteRequest(id)).length) };
  });
  r.delete('/endpoints/:id/requests', ({ ctx, params }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    ctx.store.clearRequests(params.id);
    return { ok: true };
  });

  r.post('/endpoints/:id/requests/verify', ({ ctx, params, body }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    const { criteria, afterSeq, ...count } = body;
    return verifyRequests(history(ctx.store, params.id, afterSeq || 0), criteria, count);
  });
  r.post('/endpoints/:id/requests/wait', async ({ ctx, params, body, res }) => {
    if (!ctx.store.getRawEndpoint(params.id)) throw new ApiError(404, 'Endpoint not found');
    const gone = new AbortController();
    if (res) res.on('close', () => gone.abort());
    const request = await waitForRequest(ctx, { endpointId: params.id, criteria: body.criteria, afterSeq: body.afterSeq, timeoutMs: body.timeoutMs ?? 30_000, signal: gone.signal });
    return { matched: !!request, request };
  });

  // NOTE: static '/requests/diff' and '/requests/overview' must be
  // registered before '/requests/:id' (router matches in registration
  // order; :id would otherwise swallow them).
  r.get('/requests/diff', ({ ctx, query }) => {
    const a = ctx.store.getRequest(query.a);
    const b = ctx.store.getRequest(query.b);
    if (!a || !b) throw new ApiError(400, 'Two valid request ids (a, b) are required');
    // The older one first, so that what is new reads as added.
    const [first, second] = a.receivedAt > b.receivedAt || (a.receivedAt === b.receivedAt && a.seq > b.seq) ? [b, a] : [a, b];
    const compared = (read) => { const lines = diffLines(pretty(read(first) || ''), pretty(read(second) || '')); return { rows: lines, coarse: !!lines.coarse, summary: diffSummary(lines) }; };
    return { ...compared((request) => request.body), response: compared((request) => request.responseBody), a: first, b: second };
  });
  r.get('/requests/overview', ({ ctx, query }) => {
    const workspaceId = query.workspace || ctx.store.getActiveWorkspace();
    const period = ['24h', '7d', '30d'].includes(query.period) ? query.period : '24h';
    return ctx.store.requestsOverview(workspaceId, period);
  });

  r.get('/requests/:id', ({ ctx, params }) => {
    const req = ctx.store.getRequest(params.id);
    if (!req) throw new ApiError(404, 'Request not found');
    const [again] = ctx.store.listReplays(req.id);
    return { ...req, callbacks: ctx.store.callbacksOf(req.id), resent: again ? { status: again.status, target: again.target, at: again.at } : null };
  });
  r.delete('/requests/:id', ({ ctx, params }) => {
    if (!ctx.store.deleteRequest(params.id)) throw new ApiError(404, 'Request not found');
    return { ok: true };
  });
  r.patch('/requests/:id', ({ ctx, params, body }) => {
    if (!ctx.store.getRequest(params.id)) throw new ApiError(404, 'Request not found');
    if (body.annotation !== undefined) ctx.store.setAnnotation(params.id, body.annotation.trim());
    if (body.pinned !== undefined) ctx.store.setPinned(params.id, body.pinned);
    return ctx.store.getRequest(params.id);
  });
  r.get('/requests/:id/body', ({ ctx, params, res }) => {
    const bytes = ctx.store.requestBytes(params.id);
    if (!bytes) throw new ApiError(404, 'Request not found');
    // Never rendered by the browser: the content comes from strangers.
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'Content-Disposition': 'attachment; filename="body.bin"' });
    res.end(bytes);
  });
  r.get('/requests/:id/replays', ({ ctx, params }) => {
    if (!ctx.store.getRequest(params.id)) throw new ApiError(404, 'Request not found');
    return ctx.store.listReplays(params.id);
  });

  r.post('/requests/:id/replay', async ({ ctx, params, body }) => {
    const req = ctx.store.getRequest(params.id);
    if (!req) throw new ApiError(404, 'Request not found');
    const ep = ctx.store.getEndpoint(req.endpointId);
    const own = `${ingestBase(ctx)}/${ep.slug}`;
    const custom = body.target && body.target.trim();
    const target = custom || ep.forward_target || own;
    const problem = targetProblem(target, { adminPort: ctx.adminPort });
    if (problem) throw new ApiError(400, problem, { target: problem });
    const method = body.method || req.method;
    const bytes = body.body != null ? Buffer.from(body.body) : ctx.store.requestBytes(req.id);
    const extraHeaders = { ...body.headers };
    if (body.body != null) extraHeaders['Content-Encoding'] ??= null;
    if (body.resign && ep.config.hmac.enabled && ep.config.hmac.secret) {
      Object.assign(extraHeaders, buildOutboundHmacHeaders(ep.config.hmac, { body: bytes, url: target + req.rawQuery, query: multiMap(new URLSearchParams(req.rawQuery)) }));
    }
    const origin = (url) => new URL(url).origin;
    const known = [own, ep.forward_target].filter(Boolean).map(origin).includes(origin(target));
    // Header values masked when they were stored cannot be sent again.
    const rawHeaders = (req.rawHeaders || Object.entries(req.headers).map(([k, v]) => [k, String(v)])).filter(([, v]) => !String(v).includes('•'));
    // Back at its own endpoint it is marked as what it is.
    const tag = randomUUID();
    if (origin(target) === origin(own)) { ctx.tags.set(tag, { from: req.id, id: null }); extraHeaders[TAG_HEADER] = tag; }
    const sent = await sendRequest({
      target, method, rawHeaders, extraHeaders, body: bytes, adminPort: ctx.adminPort,
      subpath: custom && custom !== own ? '' : req.path.slice(ep.slug.length + 1), rawQuery: req.rawQuery,
      dropCredentials: !known && !body.includeCredentials, maxResponseBytes: ctx.config.maxBodyBytes,
    });
    ctx.tags.delete(tag);
    const text = sent.text == null ? null : sent.text.slice(0, 40_000);
    const replay = ctx.store.addReplay({ requestId: req.id, target: sent.target, method, status: sent.ok ? sent.status : null, error: sent.error || null, responseHeaders: sent.headers, responseBody: text, durationMs: sent.durationMs });
    return { id: replay.id, ok: sent.ok, target: sent.target, method, status: sent.status, statusText: sent.statusText, durationMs: sent.durationMs, headers: sent.headers, body: text, error: sent.error, credentialsRemoved: !known && !body.includeCredentials };
  });

  const exported = (request, query) => (query.includeSecrets === '1' ? request
    : { ...request, headers: redactHeaders(request.headers), rawHeaders: undefined, responseHeaders: redactHeaders(request.responseHeaders) });
  r.get('/requests/:id/export', ({ ctx, params, query, res }) => {
    const req = ctx.store.getRequest(params.id);
    if (!req) throw new ApiError(404, 'Request not found');
    download(res, `request-${req.seq}.json`, JSON.stringify(exported(req, query), null, 2));
  });
  r.get('/endpoints/:id/requests/export', async ({ ctx, params, query, res }) => {
    const ep = ctx.store.getRawEndpoint(params.id);
    if (!ep) throw new ApiError(404, 'Endpoint not found');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${ep.slug}-requests.json"` });
    res.write(`{"endpoint":${JSON.stringify(ep.slug)},"exportedAt":${Date.now()},"requests":[`);
    // Written in small batches: a history can be far larger than memory.
    let after = 0, count = 0;
    while (!res.destroyed) {
      const batch = ctx.store.listRequests({ endpointId: params.id, after, limit: 20 });
      if (!batch.length) break;
      const chunk = batch.map((item) => (count++ ? ',' : '') + JSON.stringify(exported(item, query))).join('');
      after = batch.at(-1).seq;
      if (!res.write(chunk)) await new Promise((resolve) => { res.once('drain', resolve); res.once('close', resolve); });
    }
    res.end(`],"count":${count}}`);
  });

  // ---------- activity ----------
  r.get('/activity', ({ ctx, query }) => {
    const workspaceId = query.workspace || ctx.store.getActiveWorkspace();
    return ctx.store.recentActivity(workspaceId, Math.min(Math.max(1, Number(query.limit) || 12), 100));
  });

  // ---------- funnel ----------
  r.get('/funnel', async ({ ctx }) => funnelPayload(ctx, await ctx.tailscale.summary()));
  r.post('/funnel/refresh', async ({ ctx }) => funnelPayload(ctx, await ctx.tailscale.refresh()));
  r.post('/funnel/enable', async ({ ctx, body }) => funnelPayload(ctx, await ctx.tailscale.enable(body.provider)));
  r.post('/funnel/disable', async ({ ctx }) => funnelPayload(ctx, await ctx.tailscale.disable()));
  r.get('/funnel/history', ({ ctx }) => ctx.store.listFunnelHistory(20));

  addTestRoutes(r);
  addWorkflowRoutes(r);
  addAgentRoutes(r);
  return r;
}

function funnelPayload(ctx, state) {
  const store = ctx.store;
  const eps = store.listEndpoints({});
  const exposed = eps.map((e) => ({
    id: e.id, type: e.type, name: e.name, slug: e.slug,
    signed: !!e.config.hmac.enabled, url: epUrls(ctx, e).public || epUrls(ctx, e).local,
    requestCount: e.request_count,
  }));
  return { setup: ctx.tailscale.setup || null, providers: ['tailscale', ...Object.keys(TUNNELS)], installed: installedTunnels(ctx.tailscale.binaries), state: state || store.getFunnel(), history: store.listFunnelHistory(20), exposed, baseUrls: baseUrls(ctx) };
}
