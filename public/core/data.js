// Loading and live updating of server data into the store.
import * as api from './api.js';
import { buildHash } from './router.js';
import { emptyFeed, forgetForms, set, state, throttle, toast, update, describe } from './store.js';
import { t } from './i18n.js';
import { closePopup } from './popup.js';
import { readdress } from './trail.js';
import { loadTestRuns, loadTests, onProgress, onRun, openTest, openTestRun, refreshTests, reloadTest } from './tests.js';
import { closeWorkflow, inspect, loadWorkflows, onBoardProgress, onBoardRun, onHit, onWorkflowChange, openWorkflow, refreshBoard, refreshWorkflows, reloadBoard, showRun } from './workflows.js';

const FEED_PAGE = 50;
const FEED_LIMIT = 5000; // summaries kept in memory while requests stream in
const query = (values) => new URLSearchParams(Object.entries(values).filter(([, v]) => v != null && v !== '')).toString();

// ---------------- app-wide ----------------
export async function loadState() {
  const data = await api.get('/state');
  Object.assign(state, {
    workspaces: data.workspaces, counts: data.counts, funnel: data.funnel || {}, baseUrls: data.baseUrls, templates: data.templateCatalog || {}, retention: data.retention || {}, sidebarCollapsed: data.sidebarCollapsed,
  });
  if (!state.workspace || !data.workspaces.some((item) => item.id === state.workspace)) state.workspace = data.activeWorkspace;
  update();
}
// What was opened belongs to another workspace: that one is shown from here on.
export async function followWorkspace(id) {
  if (id === state.workspace) return;
  Object.assign(state, { workspace: id, workflows: null, links: null });
  await loadEndpoints();
  toast(t('Switched to the workspace {name}.', { name: (state.workspaces.find((item) => item.id === id) || {}).name || '' }));
  readdress(href(state.route.name, state.route.params, state.route.query));
}
// Which tests and workflows use what: shown where a test or an endpoint is open.
export async function loadLinks() { const { workspace } = state; const links = await api.get(`/connections?workspace=${workspace}`); if (workspace === state.workspace) set({ links }); }
const refreshLinks = throttle(() => (['test', 'endpoint'].includes(state.route.name) ? loadLinks() : set({ links: null })), 600);
export async function loadEndpoints() {
  const workspace = state.workspace;
  const [endpoints, projects] = await Promise.all([api.get(`/endpoints?workspace=${workspace}`), api.get(`/workspaces/${workspace}/projects`)]);
  if (workspace === state.workspace) set({ endpoints, projects });
  if (!state.tests || state.testsOf !== workspace) { state.testsOf = workspace; await loadTests(); }
}
export async function loadDashboard() {
  const period = state.overviewPeriod, workspace = state.workspace;
  const [activity, overview] = await Promise.all([api.get(`/activity?workspace=${workspace}&limit=12`), api.get(`/requests/overview?workspace=${workspace}&period=${period}`)]);
  // An answer for a period the user already left must not win.
  if (period === state.overviewPeriod && workspace === state.workspace) set({ activity, overview });
}

// ---------------- traffic ----------------
export async function loadFeed({ more = false } = {}) {
  const feed = state.feed;
  if (feed.loading && more) return;
  const ticket = feed.ticket = (feed.ticket || 0) + 1;
  feed.loading = true;
  update();
  try {
    const page = await api.get(`/endpoints/${feed.endpointId}/requests/page?${query({ ...feed.filters, limit: FEED_PAGE, before: more ? feed.cursor : null })}`);
    if (state.feed !== feed || feed.ticket !== ticket) return;
    const known = new Set(more ? feed.items.map((item) => item.id) : []);
    Object.assign(feed, { items: more ? [...feed.items, ...page.items.filter((item) => !known.has(item.id))] : page.items, total: page.total, cursor: page.nextCursor, error: null });
    if (!more) feed.fresh = 0;
    // A search must not leave something else open beside its results.
    if (!more && feed.previewId && Object.values(feed.filters).some(Boolean) && !page.items.some((item) => item.id === feed.previewId)) {
      Object.assign(feed, { preview: null, previewId: null });
      if (page.items.length) showPreview(page.items[0].id);
    }
  } catch (error) { feed.error = describe(error); }
  finally { if (feed.ticket === ticket) { feed.loading = false; update(); } }
}
export async function showPreview(id) {
  const feed = state.feed;
  if (feed.previewId === id && feed.preview) return;
  Object.assign(feed, { previewId: id });
  update();
  try {
    const request = await api.get(`/requests/${id}`);
    if (feed.previewId === id) { feed.preview = request; update(); }
  } catch (error) { if (error.status === 404 && feed.previewId === id) Object.assign(feed, { preview: null, previewId: null }); update(); }
}
const matches = (request, filters) => !filters.search
  && (!filters.method || request.method === filters.method)
  && (!filters.outcome || request.outcome === filters.outcome)
  && (!filters.status || Math.floor(request.status / 100) === Number(filters.status[0]));

function onRequest(request) {
  const endpoint = state.endpoints.find((item) => item.id === request.endpointId);
  for (const one of new Set([endpoint, state.endpoint && state.endpoint.id === request.endpointId ? state.endpoint : null])) if (one) Object.assign(one, { requestCount: one.requestCount + 1, lastActivity: request.receivedAt });
  state.counts = { ...state.counts, totalRequests: (state.counts.totalRequests || 0) + 1 };
  const { feed } = state;
  if (feed.endpointId === request.endpointId && !feed.items.some((item) => item.id === request.id)) {
    if (feed.paused || feed.scrolled || feed.filters.search) feed.fresh++;
    else if (matches(request, feed.filters)) {
      feed.items = [request, ...feed.items];
      feed.total++;
      if (feed.items.length > FEED_LIMIT) { feed.items.length = FEED_LIMIT; feed.cursor = feed.items.at(-1).seq; }
    }
  }
  if (state.board) onHit(request);
  if (state.route.name === 'dashboard') refreshDashboard();
}
function onRequestUpdated(request) {
  const { feed } = state;
  const at = feed.items.findIndex((item) => item.id === request.id);
  if (at >= 0) feed.items = feed.items.with(at, request);
  if (feed.previewId === request.id) { feed.preview = null; showPreview(request.id); }
  if (state.request && state.request.id === request.id) openRequest(request.id);
}
export async function openRequest(id) {
  const request = await api.get(`/requests/${id}`);
  if (state.route.params.request === id) set({ request, replays: await api.get(`/requests/${id}/replays`) });
}

// ---------------- one endpoint ----------------
export async function loadEndpoint(id) {
  const endpoint = await api.get(`/endpoints/${id}`);
  if (state.route.params.id !== id) return null;
  set({ endpoint, missing: false });
  return endpoint;
}
export async function loadRealtime(endpoint) {
  const base = `/endpoints/${endpoint.id}`;
  const scripted = endpoint.type === 'mock' && endpoint.protocol !== 'graphql';
  const [sessions, scripts, schema, fixtures] = await Promise.all([
    api.get(`${base}/realtime-sessions?limit=100`),
    scripted ? api.get(`${base}/realtime-scripts`) : [],
    endpoint.protocol === 'graphql' ? api.get(`${base}/graphql/schema`) : null,
    endpoint.protocol === 'graphql' ? api.get(`${base}/graphql/fixtures`) : [],
  ]);
  if (state.endpoint && state.endpoint.id === endpoint.id) set({ sessions, scripts, schema, fixtures });
}
export async function loadRuns(id) {
  const runs = await api.get(`/endpoints/${id}/event-runs`);
  if (state.endpoint && state.endpoint.id === id) set({ runs });
}
export async function openRun(id) { set({ run: await api.get(`/event-runs/${id}`) }); }
export async function openSession(id) { set({ session: await api.get(`/realtime-sessions/${id}`) }); }

const finished = (run) => ['completed', 'completed_with_failures', 'cancelled'].includes(run.status);
export function mergeRun(run) {
  const before = state.runs.find((item) => item.id === run.id);
  // Events can overtake the answer that created the run.
  if (before && finished(before) && !finished(run)) return;
  state.runs = before ? state.runs.map((item) => (item.id === run.id ? run : item)) : [run, ...state.runs];
  if (state.run && state.run.id === run.id) openRun(run.id).catch(() => {});
  update();
}

// ---------------- system ----------------
export async function loadAccess() {
  const [funnel, ...lists] = await Promise.all([api.get('/funnel'), ...state.workspaces.map((item) => api.get(`/endpoints?workspace=${item.id}`))]);
  set({ access: { ...funnel, endpoints: lists.flat() }, funnel: funnel.state || {} });
}
export async function loadStorage() { set({ storage: await api.get('/storage') }); }
// Versions without agent support answer 404; the screen says so.
const optional = async (work, fallback) => { try { return await work; } catch (error) { if (error.status === 404) return fallback; throw error; } };
export async function loadAgents() {
  const [agents, options] = await Promise.all([optional(api.get('/agents'), { unavailable: true, agents: [] }), state.agentOptions || optional(api.get('/agents/options'), null)]);
  set({ agents, agentOptions: options });
}
export async function loadApprovals() { set({ approvals: await optional(api.get('/approvals?status=pending'), []) }); }
export async function loadAudit() { set({ audit: await optional(api.get('/agents/audit?limit=100'), []) }); }

// ---------------- live events ----------------
const refreshDashboard = throttle(async () => { await Promise.all([loadDashboard(), loadState()]); }, 1000);
export const refreshLists = throttle(async () => { await Promise.all([loadState(), loadEndpoints()]); }, 500);
const refreshOpen = throttle(async () => { if (state.endpoint) await reloadOpen(); }, 300);
const refreshAgents = throttle(async () => { await Promise.all([loadAgents(), loadApprovals(), loadAudit()]); }, 300);

export async function reloadOpen() {
  const { endpoint } = state;
  if (!endpoint) return;
  try {
    const fresh = await loadEndpoint(endpoint.id);
    if (fresh && fresh.protocol !== 'http') await loadRealtime(fresh);
  } catch (error) { if (error.status === 404) set({ endpoint: null, missing: true }); }
}
export async function reloadEverything() {
  await Promise.all([loadState(), loadEndpoints()]);
  if (state.route.name === 'dashboard') await loadDashboard();
  if (state.endpoint) { await reloadOpen(); if (state.feed.endpointId) await loadFeed(); await loadRuns(state.endpoint.id).catch(() => {}); }
  await Promise.all([loadApprovals(), state.agents && loadAgents(), loadTests()]);
  if (state.route.name === 'test') await reloadTest();
  if (state.route.name === 'test-run') await openTestRun(state.route.params.run);
  if (state.route.name === 'workflows') await loadWorkflows();
  if (state.board) { await reloadBoard(); if (state.board && state.board.run) await showRun(state.board.run.id); }
}

const TRAFFIC_ENTITIES = new Set(['request', 'replay', 'run', 'session', 'storage', 'approval', 'audit', 'agent']);
function onChange(change) {
  if (change.actor && change.actor.client === api.clientId) return;
  if (['agent', 'approval', 'audit'].includes(change.entity)) { refreshAgents(); return; }
  if (state.links && !TRAFFIC_ENTITIES.has(change.entity) && change.entity !== 'test-run') refreshLinks();
  if (change.entity === 'workflow') { if (!change.workspaceId || change.workspaceId === state.workspace) onWorkflowChange(change); return; }
  if (state.board && !TRAFFIC_ENTITIES.has(change.entity) && change.entity !== 'test-run') refreshBoard();
  if (change.entity === 'request' && change.action !== 'created') { if (state.feed.endpointId === change.endpointId) loadFeed(); refreshLists(); }
  if (/^test/.test(change.entity)) { if (!change.workspaceId || change.workspaceId === state.workspace) { refreshTests(); if (state.route.name === 'workflows') refreshWorkflows(); if (state.test && change.id === state.test.id) { state.conflict = change.actor && change.actor.name || null; reloadTest().catch(() => {}); } } return; }
  if (TRAFFIC_ENTITIES.has(change.entity)) return;
  refreshLists();
  if (state.endpoint && change.endpointId === state.endpoint.id) {
    state.conflict = change.actor && change.actor.name || null;
    refreshOpen();
    if (change.actor && change.actor.kind === 'agent') toast(t('{name} changed this endpoint.', { name: change.actor.name }));
  }
}
let sessionTimer = null;
export function onLive(type, data) {
  if (type === 'request') onRequest(data.request);
  else if (type === 'request_updated') onRequestUpdated(data.request);
  else if (type === 'change') onChange(data);
  else if (type === 'test_run') { onRun(data.run); onBoardRun(data.run); if (data.run.workflowId && state.route.name === 'workflows') refreshWorkflows(); }
  else if (type === 'test_progress') { onProgress(data); onBoardProgress(data); }
  else if (type === 'resync') reloadEverything().catch(() => {});
  else if (type === 'delivery') { if (state.endpoint && data.endpointId === state.endpoint.id && data.run) mergeRun(data.run); }
  else if (type === 'funnel') { state.funnel = data || {}; if (state.access) state.access.state = data; }
  else if (type === 'capture_error') state.captureError = data.message;
  else if (type === 'realtime_session' && state.endpoint && data.endpointId === state.endpoint.id && data.session) {
    const { session } = data;
    state.sessions = state.sessions.some((item) => item.id === session.id) ? state.sessions.map((item) => (item.id === session.id ? session : item)) : [session, ...state.sessions].slice(0, 100);
    if (state.session && state.session.id === session.id) state.session = { ...session, messages: state.session.messages };
  } else if (type === 'realtime_message' && state.endpoint && data.endpointId === state.endpoint.id) {
    const row = state.sessions.find((item) => item.id === data.sessionId);
    if (row) row.messageCount = data.message.seq;
    if (state.session && state.session.id === data.sessionId) {
      const messages = state.session.messages || [];
      // Joining a session in the middle of a burst can leave a gap: read it once more.
      if (messages.length && data.message.seq > messages.at(-1).seq + 1) { clearTimeout(sessionTimer); sessionTimer = setTimeout(() => openSession(data.sessionId).catch(() => {}), 200); }
      if (!messages.length || data.message.seq > messages.at(-1).seq) state.session = { ...state.session, messages: [...messages, data.message].slice(-1000) };
    }
  } else return;
  update();
}

// ---------------- navigation ----------------
export const href = (name, params, q) => buildHash(name, params, q, state.workspace);
export function go(name, params, q) { location.hash = href(name, params, q); }
// Filters change the address without adding history entries.
export function replaceQuery(q) { const { name, params } = state.route; state.route.query = q; readdress(href(name, params, q)); }

export async function enter(route) {
  const before = state.route;
  state.route = route;
  closePopup();
  if (route.workspace && route.workspace !== state.workspace && state.workspaces.some((item) => item.id === route.workspace)) { Object.assign(state, { workspace: route.workspace, workflows: null, links: null }); await loadEndpoints(); }
  if (state.route !== route) return;
  const sameEndpoint = before.params.id === route.params.id && state.endpoint && state.endpoint.id === route.params.id;
  if (state.board && state.board.id !== route.params.workflow) closeWorkflow();
  if (!route.params.id) Object.assign(state, { endpoint: null, session: null, run: null, request: null, selection: [] });
  state.missing = false;
  try {
    if (route.name === 'dashboard') await Promise.all([loadDashboard(), loadState()]);
    if (route.name === 'access') await loadAccess();
    if (route.name === 'settings') await loadStorage();
    if (route.name === 'agents') await Promise.all([loadAgents(), loadApprovals(), loadAudit()]);
    if (['tests', 'test-environments'].includes(route.name)) await loadTests();
    if (route.name === 'workflows') await loadWorkflows();
    if (route.name === 'workflow') {
      if (!state.board) await openWorkflow(route.params.workflow);
      if (!state.workflows) loadWorkflows().catch(() => {});
      if (state.route !== route || !state.board) return;
      if (route.query.run) await showRun(route.query.run);
      await inspect();
    }
    if (route.name === 'test-runs') { set({ testRuns: null }); await loadTestRuns(); }
    if (route.name === 'test' && (!state.test || state.test.id !== route.params.test)) { Object.assign(state, { test: null, testView: null }); update(); await openTest(route.params.test); }
    if (route.name === 'test' && route.params.part === 'runs') { set({ testRuns: null }); await loadTestRuns(route.params.test); }
    if (route.name === 'test-run' && (!state.testRun || state.testRun.id !== route.params.run)) { Object.assign(state, { testRun: null, testResult: null }); update(); await openTestRun(route.params.run, route.query.result); }
    if (['test', 'endpoint'].includes(route.name) && !state.links) loadLinks().catch(() => {});
    if (!route.params.id) { update(); return; }
    if (!sameEndpoint) {
      Object.assign(state, { endpoint: null, feed: emptyFeed(), sessions: [], session: null, runs: [], run: null, scripts: [], fixtures: [], schema: null, request: null, replay: null, selection: [], conflict: null });
      forgetForms('new-');
      update();
      const endpoint = await loadEndpoint(route.params.id);
      if (!endpoint) return;
      await followWorkspace(endpoint.workspaceId);
      if (endpoint.protocol !== 'http') await loadRealtime(endpoint);
      if (endpoint.type === 'mock' && endpoint.protocol === 'http') await loadRuns(endpoint.id);
    }
    if (state.route !== route) return;
    const traffic = route.name === 'endpoint' && ['traffic', ''].includes(route.params.tab);
    if (traffic && (!sameEndpoint || state.feed.endpointId !== route.params.id)) {
      state.feed = { ...emptyFeed(), endpointId: route.params.id };
      for (const key of Object.keys(state.feed.filters)) state.feed.filters[key] = route.query[key] || '';
      await loadFeed();
      const wanted = route.query.selected || (window.innerWidth > 900 && state.feed.items[0] && state.feed.items[0].id);
      if (wanted && state.route === route) await showPreview(wanted);
    }
    if (route.name === 'request') { if (!state.request || state.request.id !== route.params.request) set({ request: null, replay: null, requestTab: route.query.tab || 'body' }); await openRequest(route.params.request); if (route.query.replay && !state.replay && state.route === route) { const { newReplay } = await import('../features/traffic.js'); set({ replay: newReplay(state.request, state.endpoint) }); } }
    if (route.name === 'endpoint' && route.params.tab === 'deliveries' && route.query.run) await openRun(route.query.run).catch(() => {});
    if (route.name === 'compare') set({ compare: await api.get(`/requests/diff?a=${route.params.a}&b=${route.params.b}`) });
  } catch (error) {
    if (state.route !== route) return;
    if (error.status === 404 || (route.name === 'compare' && error.status === 400)) set({ missing: true });
    else if (error.code !== 'unauthenticated') toast(describe(error), { kind: 'error' });
  }
  update();
}
