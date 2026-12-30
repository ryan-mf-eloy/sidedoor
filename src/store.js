// Data-access layer over the SQLite database. All query logic lives here so the
// API and ingest layers work with plain hydrated objects.
import { newId } from './lib/ids.js';
import { safeParse, toColumn } from './lib/json.js';
import { presetFor } from './lib/hmac.js';
import { defaultScenarioEvent, retryDelayMs } from './lib/eventConfig.js';
import { getAppState, setAppState } from './db.js';
import { defaultRealtimeConfig, normalizeRealtimeConfig } from './lib/realtime.js';

export function defaultAuth() {
  return { enabled: false, method: 'none', header: 'Authorization', token: '', apiKeyName: 'X-Api-Key', apiKeyLoc: 'header', user: '', pass: '', failStatus: '401' };
}
export function defaultHmac() {
  return { enabled: false, provider: 'custom', secret: '', algo: 'sha256', header: 'X-Signature', encoding: 'hex', tolerance: '300', reject: true };
}
export function defaultRate() {
  return { enabled: false, limit: '120', window: 'minute', key: 'ip', keyHeader: '', burst: '20', status: '429', retryAfter: true };
}

// Merge stored JSON config over defaults so older rows always expose every field.
function hydrateConfig(row) {
  return {
    auth: { ...defaultAuth(), ...object(row.config_auth) },
    hmac: { ...defaultHmac(), ...object(row.config_hmac) },
    rate: { ...defaultRate(), ...object(row.config_rate) },
    realtime: { ...defaultRealtimeConfig(), ...object(row.config_realtime) },
    // A rule written by hand is on unless it says otherwise.
    rules: [].concat(safeParse(row.config_rules, []) || []).map((rule) => ({ enabled: true, ...rule })),
    ruleMatch: row.rule_match || 'all',
  };
}

export function defaultForwardOptions() { return { path: true, query: true, timeoutMs: 10_000 }; }
export const DEFAULT_RETENTION = { maxAgeDays: 30, maxRequests: 5000, maxMegabytes: 1024 };

const object = (text) => { const value = safeParse(text, null); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; };

function plain(row) {
  return row ? { ...row } : null;
}

const MAX_INTERRUPTIONS = 20;
const SUMMARY_COLUMNS = `id, endpoint_id, seq, method, path, status, ip, size, received_at, event_label, scenario_id, content_type,
  response_status, signature, outcome, note, duration_ms, replay_of, rule_id, forwarded_to, pinned, annotation, query_raw,
  substr(body, 1, 200) AS body_preview, body_raw IS NOT NULL AS has_raw`;
function hydrateMatchRule(r) {
  return { id: r.id, when: r.when_field, key: r.key, op: r.op, value: r.value, then: r.then_scenario_id, position: r.position, enabled: !!r.enabled, routeId: r.route_id, conditions: r.conditions ? safeParse(r.conditions, null) : null };
}
// Sent from here to try something out, or again; null for what came by itself.
const originOf = (value) => ({ replayOf: value && value !== 'test' ? value : null, origin: !value ? null : value === 'test' ? 'test' : 'replay' });
function hydrateSummary(r) {
  return {
    id: r.id, endpointId: r.endpoint_id, seq: r.seq, method: r.method, path: r.path, status: r.status, ip: r.ip, size: r.size,
    receivedAt: r.received_at, event: r.event_label, scenarioId: r.scenario_id, contentType: r.content_type,
    responseStatus: r.response_status, signature: r.signature, outcome: r.outcome, note: r.note, durationMs: r.duration_ms,
    ...originOf(r.replay_of), ruleId: r.rule_id, forwardedTo: r.forwarded_to, pinned: !!r.pinned, annotation: r.annotation || '', rawQuery: r.query_raw || '', bodyPreview: r.body_preview, resentStatus: r.resent_status ?? null,
  };
}

const MAX_STATE_KEYS = 2000;
const MAX_STATE_BYTES = 1024 * 1024;
const MAX_STATE_VALUE = 128 * 1024;
const MAX_TEST_RUNS = 500; // per workspace

export class Store {
  constructor(db) {
    this.db = db;
  }

  // Nested calls join the outer transaction.
  tx(fn) {
    if (this.db.isTransaction) return fn();
    // Take the write lock up front: upgrading a read lock can fail at once
    // with SQLITE_BUSY, ignoring busy_timeout.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw e;
    }
  }

  // ---- app state / prefs ----
  getActiveWorkspace() {
    const id = getAppState(this.db, 'active_workspace');
    if (id && this.getWorkspace(id)) return id;
    const first = this.db.prepare('SELECT id FROM workspaces ORDER BY position, created_at LIMIT 1').get();
    if (first) { setAppState(this.db, 'active_workspace', first.id); return first.id; }
    return null;
  }
  setActiveWorkspace(id) { setAppState(this.db, 'active_workspace', id); }
  getSidebarCollapsed() { return getAppState(this.db, 'sidebar_collapsed') === '1'; }
  setSidebarCollapsed(v) { setAppState(this.db, 'sidebar_collapsed', v ? '1' : '0'); }

  // ---- workspaces ----
  listWorkspaces() {
    return this.db.prepare('SELECT * FROM workspaces ORDER BY position, created_at').all().map(plain);
  }
  getWorkspace(id) { return plain(this.db.prepare('SELECT * FROM workspaces WHERE id=?').get(id)); }
  createWorkspace({ name, icon = 'box', color = '#edecec' }) {
    const id = newId('ws');
    const pos = (this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM workspaces').get().p) || 0;
    this.db.prepare('INSERT INTO workspaces(id,name,icon,color,position,created_at) VALUES(?,?,?,?,?,?)')
      .run(id, (name || 'Untitled').trim() || 'Untitled', icon, color, pos, Date.now());
    return this.getWorkspace(id);
  }
  updateWorkspace(id, patch) {
    const ws = this.getWorkspace(id);
    if (!ws) return null;
    const name = patch.name != null ? (String(patch.name).trim() || 'Untitled') : ws.name;
    const icon = patch.icon != null ? patch.icon : ws.icon;
    const color = patch.color != null ? patch.color : ws.color;
    this.db.prepare('UPDATE workspaces SET name=?, icon=?, color=? WHERE id=?').run(name, icon, color, id);
    return this.getWorkspace(id);
  }
  // Returns { ok, active } or { ok:false, reason }.
  deleteWorkspace(id) {
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM workspaces').get().n;
    if (count <= 1) return { ok: false, reason: 'last-workspace' };
    if (!this.getWorkspace(id)) return { ok: false, reason: 'not-found' };
    return this.tx(() => {
      this.db.prepare('DELETE FROM workspaces WHERE id=?').run(id);
      let active = this.getActiveWorkspace();
      if (active === id || !this.getWorkspace(active)) {
        const next = this.db.prepare('SELECT id FROM workspaces ORDER BY position, created_at LIMIT 1').get();
        active = next ? next.id : null;
        if (active) this.setActiveWorkspace(active);
      }
      return { ok: true, active };
    });
  }

  // ---- projects ----
  listProjects(workspaceId) {
    return this.db.prepare('SELECT * FROM projects WHERE workspace_id=? ORDER BY name').all(workspaceId).map(plain);
  }
  getProject(id) { return plain(this.db.prepare('SELECT * FROM projects WHERE id=?').get(id)); }
  findProjectByName(workspaceId, name) {
    return plain(this.db.prepare('SELECT * FROM projects WHERE workspace_id=? AND name=?').get(workspaceId, name));
  }
  createProject(workspaceId, name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return null;
    const existing = this.findProjectByName(workspaceId, trimmed);
    if (existing) return existing;
    const id = newId('proj');
    this.db.prepare('INSERT INTO projects(id,workspace_id,name,created_at) VALUES(?,?,?,?)')
      .run(id, workspaceId, trimmed, Date.now());
    return this.getProject(id);
  }
  // Returns { ok, project } or { ok:false, reason }.
  updateProject(id, name) {
    const proj = this.getProject(id);
    if (!proj) return { ok: false, reason: 'not-found' };
    const trimmed = String(name || '').trim();
    if (!trimmed) return { ok: false, reason: 'empty-name' };
    const dupe = this.findProjectByName(proj.workspace_id, trimmed);
    if (dupe && dupe.id !== id) return { ok: false, reason: 'duplicate-name' };
    this.db.prepare('UPDATE projects SET name=? WHERE id=?').run(trimmed, id);
    return { ok: true, project: this.getProject(id) };
  }
  deleteProject(id) { this.db.prepare('DELETE FROM projects WHERE id=?').run(id); }

  // ---- endpoints ----
  slugExists(slug, exceptId = null) {
    const row = exceptId
      ? this.db.prepare('SELECT id FROM endpoints WHERE slug=? AND id<>?').get(slug, exceptId)
      : this.db.prepare('SELECT id FROM endpoints WHERE slug=?').get(slug);
    return !!row;
  }
  allSlugs() { return this.db.prepare('SELECT slug FROM endpoints').all().map((r) => r.slug); }

  listEndpoints({ workspaceId, type, protocol } = {}) {
    let sql = 'SELECT * FROM endpoints';
    const cond = [], args = [];
    if (workspaceId) { cond.push('workspace_id=?'); args.push(workspaceId); }
    if (type) { cond.push('type=?'); args.push(type); }
    if (protocol) { cond.push('protocol=?'); args.push(protocol); }
    if (cond.length) sql += ' WHERE ' + cond.join(' AND ');
    sql += ' ORDER BY created_at DESC';
    const rows = this.db.prepare(sql).all(...args);
    // Children are read once for all endpoints instead of once per endpoint.
    const by = (query, key) => Map.groupBy(rows.length ? this.db.prepare(query).all() : [], (row) => row[key]);
    const events = by('SELECT * FROM scenario_events ORDER BY position, rowid', 'scenario_id');
    const scenarios = by('SELECT * FROM scenarios ORDER BY position, rowid', 'endpoint_id');
    const rules = by('SELECT * FROM match_rules ORDER BY position, rowid', 'endpoint_id');
    const routes = by('SELECT * FROM mock_routes ORDER BY position, rowid', 'endpoint_id');
    return rows.map((row) => this.hydrateEndpoint(row, {
      scenarios: (scenarios.get(row.id) || []).map((sc) => this.hydrateScenario(sc, (events.get(sc.id) || []).map((event) => this.hydrateScenarioEvent(event)))),
      matchRules: (rules.get(row.id) || []).map(hydrateMatchRule),
      routes: (routes.get(row.id) || []).map((route) => this.hydrateRoute(route)),
    }));
  }
  getEndpoint(id) {
    const row = this.db.prepare('SELECT * FROM endpoints WHERE id=?').get(id);
    return row ? this.hydrateEndpoint(row) : null;
  }
  getEndpointBySlug(slug) {
    const row = this.db.prepare('SELECT * FROM endpoints WHERE slug=?').get(slug);
    return row ? this.hydrateEndpoint(row) : null;
  }
  // For answering requests: the scenarios of a mock are left out until its route is
  // known, because a large mock has far more of them than one answer needs.
  getEndpointForTraffic(slug) {
    const row = this.db.prepare('SELECT * FROM endpoints WHERE slug=?').get(slug);
    return row ? this.hydrateEndpoint(row, { scenarios: [], matchRules: [], routes: row.type === 'mock' ? this.listRoutes(row.id) : [] }) : null;
  }
  loadRoute(endpointId, route) {
    route.scenarios = this.db.prepare('SELECT * FROM scenarios WHERE endpoint_id=? AND route_id IS ? ORDER BY position, rowid').all(endpointId, route.id).map((r) => this.hydrateScenario(r));
    route.matchRules = this.db.prepare('SELECT * FROM match_rules WHERE endpoint_id=? AND route_id IS ? ORDER BY position, rowid').all(endpointId, route.id).map(hydrateMatchRule);
    return route;
  }
  getRawEndpoint(id) { return plain(this.db.prepare('SELECT * FROM endpoints WHERE id=?').get(id)); }

  hydrateEndpoint(row, loaded = null) {
    const ep = plain(row);
    ep.protocol = ep.protocol || 'http';
    ep.config = hydrateConfig(row);
    ep.forwardOptions = { ...defaultForwardOptions(), ...object(row.forward_options) };
    ep.retention = row.retention ? object(row.retention) : null;
    ep.selection = object(row.selection);
    ep.answer = row.answer ? object(row.answer) : null;
    ep.record = row.record ? object(row.record) : null;
    ep.validation = row.validation ? object(row.validation) : null;
    ep.project = ep.project_id ? this.getProject(ep.project_id) : null;
    if (ep.type === 'mock') {
      ep.scenarios = loaded ? loaded.scenarios : this.listScenarios(ep.id);
      ep.matchRules = loaded ? loaded.matchRules : this.listMatchRules(ep.id);
      ep.routes = loaded ? loaded.routes : this.listRoutes(ep.id);
      // Items without a route belong to the first one.
      for (const route of ep.routes) {
        route.scenarios = ep.scenarios.filter((s) => s.routeId === route.id);
        route.matchRules = ep.matchRules.filter((m) => m.routeId === route.id);
      }
      ep.scenarios = ep.scenarios.filter((s) => !s.routeId);
      ep.matchRules = ep.matchRules.filter((m) => !m.routeId);
    }
    return ep;
  }

  createEndpoint(data) {
    const id = newId('ep');
    const now = Date.now();
    const c = data.config || {};
    this.db.prepare(
      `INSERT INTO endpoints
        (id,workspace_id,project_id,type,protocol,name,slug,method,path,path_mode,allowed_methods,mode,forward_target,seq_cursor,
         config_auth,config_hmac,config_rate,config_realtime,config_rules,rule_match,created_at,last_activity,request_count)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,NULL,0)`
    ).run(
      id, data.workspaceId, data.projectId || null, data.type, data.protocol || 'http', data.name, data.slug,
      data.method || null, data.path || null, data.pathMode || data.path_mode || 'exact',
      data.allowedMethods != null ? toColumn(data.allowedMethods) : (data.allowed_methods || null),
      data.mode || 'single', data.forwardTarget || null,
      toColumn(c.auth || defaultAuth()), toColumn(c.hmac || defaultHmac()),
      toColumn(c.rate || defaultRate()), toColumn(normalizeRealtimeConfig(c.realtime || defaultRealtimeConfig())),
      toColumn(c.rules || []), c.ruleMatch || 'all', now,
    );
    return id;
  }

  updateEndpoint(id, patch) {
    const ep = this.getRawEndpoint(id);
    if (!ep) return null;
    const cfg = hydrateConfig(ep);
    const fields = [], args = [];
    const set = (col, val) => { fields.push(`${col}=?`); args.push(val); };
    if (patch.name != null) set('name', patch.name);
    if (patch.slug != null) set('slug', patch.slug);
    if (patch.protocol != null) set('protocol', patch.protocol);
    if ('projectId' in patch) set('project_id', patch.projectId || null);
    if (patch.method != null) set('method', patch.method);
    if (patch.path != null) set('path', patch.path);
    if (patch.pathMode != null || patch.path_mode != null) set('path_mode', patch.pathMode || patch.path_mode || 'exact');
    if ('allowedMethods' in patch || 'allowed_methods' in patch) {
      const am = patch.allowedMethods != null ? patch.allowedMethods : patch.allowed_methods;
      set('allowed_methods', am == null ? null : toColumn(am));
    }
    if (patch.mode != null) set('mode', patch.mode);
    if ('forwardTarget' in patch) set('forward_target', patch.forwardTarget || null);
    if (patch.forwardOptions) set('forward_options', toColumn({ ...defaultForwardOptions(), ...object(ep.forward_options), ...patch.forwardOptions }));
    if (patch.selection) set('selection', JSON.stringify({ ...object(ep.selection), ...patch.selection }));
    if ('answer' in patch) set('answer', patch.answer == null ? null : JSON.stringify(patch.answer));
    for (const key of ['record', 'validation']) if (key in patch) set(key, patch[key] == null ? null : JSON.stringify(patch[key]));
    if (patch.failNext != null) set('fail_next', patch.failNext);
    if ('retention' in patch) set('retention', patch.retention == null ? null : toColumn(patch.retention));
    if (patch.auth) set('config_auth', toColumn({ ...cfg.auth, ...patch.auth }));
    if (patch.hmac) set('config_hmac', toColumn({ ...cfg.hmac, ...patch.hmac }));
    if (patch.rate) set('config_rate', toColumn({ ...cfg.rate, ...patch.rate }));
    if (patch.realtime) set('config_realtime', toColumn(normalizeRealtimeConfig(patch.realtime, cfg.realtime)));
    if (patch.rules) set('config_rules', toColumn(patch.rules));
    if (patch.ruleMatch != null) set('rule_match', patch.ruleMatch);
    if (fields.length) {
      fields.push('version=version+1', 'updated_at=?');
      args.push(Date.now());
      this.db.prepare(`UPDATE endpoints SET ${fields.join(', ')} WHERE id=?`).run(...args, id);
    }
    return this.getEndpoint(id);
  }

  deleteEndpoint(id) { this.db.prepare('DELETE FROM endpoints WHERE id=?').run(id); }

  touchEndpoint(id, ts) { this.db.prepare('UPDATE endpoints SET last_activity=? WHERE id=?').run(ts, id); }
  realtimeConfigs(protocol) {
    return this.db.prepare('SELECT config_realtime FROM endpoints WHERE protocol=?').all(protocol).map((row) => ({ ...defaultRealtimeConfig(), ...object(row.config_realtime) }));
  }
  bumpActivity(id, ts) {
    this.db.prepare('UPDATE endpoints SET request_count=request_count+1, last_activity=? WHERE id=?').run(ts, id);
  }
  setApplied(slug, value) { this.db.prepare('UPDATE endpoints SET applied=? WHERE slug=?').run(JSON.stringify(value), slug); }

  // ---- mock routes ----
  hydrateRoute(row) {
    return { id: row.id, endpointId: row.endpoint_id, name: row.name || '', methods: safeParse(row.methods, []) || [], path: row.path, pathMode: row.path_mode, mode: row.mode, selection: object(row.selection), enabled: !!row.enabled, position: row.position, validation: row.validation ? object(row.validation) : null };
  }
  listRoutes(endpointId) { return this.db.prepare('SELECT * FROM mock_routes WHERE endpoint_id=? ORDER BY position, rowid').all(endpointId).map((row) => this.hydrateRoute(row)); }
  getRoute(id) { const row = this.db.prepare('SELECT * FROM mock_routes WHERE id=?').get(id); return row ? this.hydrateRoute(row) : null; }
  addRoute(endpointId, data) {
    const id = newId('rt');
    const position = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM mock_routes WHERE endpoint_id=?').get(endpointId).p;
    this.db.prepare('INSERT INTO mock_routes(id,endpoint_id,name,methods,path,path_mode,mode,selection,enabled,position,validation) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, endpointId, data.name || null, JSON.stringify(data.methods || ['GET']), data.path, data.pathMode || 'exact', data.mode || 'single', data.selection ? JSON.stringify(data.selection) : null, data.enabled === false ? 0 : 1, position, data.validation ? JSON.stringify(data.validation) : null);
    return this.getRoute(id);
  }
  updateRoute(id, patch) {
    const current = this.getRoute(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db.prepare('UPDATE mock_routes SET name=?, methods=?, path=?, path_mode=?, mode=?, selection=?, enabled=?, validation=? WHERE id=?')
      .run(next.name || null, JSON.stringify(next.methods), next.path, next.pathMode, next.mode, JSON.stringify(next.selection || {}), next.enabled ? 1 : 0, next.validation ? JSON.stringify(next.validation) : null, id);
    return this.getRoute(id);
  }
  deleteRoute(id) { return this.db.prepare('DELETE FROM mock_routes WHERE id=?').run(id).changes > 0; }

  // ---- values a mock remembers between calls ----
  getState(endpointId, scope = 'state') {
    return Object.fromEntries(this.db.prepare('SELECT key, value FROM mock_state WHERE endpoint_id=? AND scope=?').all(endpointId, scope).map((row) => [row.key, safeParse(row.value, null)]));
  }
  // Returns false for a value that is too large to keep. A mock remembers a limited
  // amount; the oldest values make room for new ones.
  setState(endpointId, key, value, scope = 'state') {
    if (value !== undefined && scope === 'state') {
      const size = Buffer.byteLength(JSON.stringify(value));
      if (size > MAX_STATE_VALUE) return false;
      const rows = this.db.prepare("SELECT key, LENGTH(CAST(value AS BLOB)) AS size FROM mock_state WHERE endpoint_id=? AND scope='state' AND key<>? ORDER BY updated_at DESC, rowid DESC").all(endpointId, key);
      let total = size;
      rows.forEach((row, i) => { total += row.size; if (total > MAX_STATE_BYTES || i + 1 >= MAX_STATE_KEYS) this.db.prepare("DELETE FROM mock_state WHERE endpoint_id=? AND scope='state' AND key=?").run(endpointId, row.key); });
    }
    if (value === undefined) this.db.prepare('DELETE FROM mock_state WHERE endpoint_id=? AND scope=? AND key=?').run(endpointId, scope, key);
    else this.db.prepare('INSERT INTO mock_state(endpoint_id,scope,key,value,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(endpoint_id,scope,key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').run(endpointId, scope, key, JSON.stringify(value), Date.now());
    return true;
  }
  // Returns how often this position was reached before, and counts this time.
  nextStep(endpointId, key) {
    return this.tx(() => {
      const row = this.db.prepare("SELECT value FROM mock_state WHERE endpoint_id=? AND scope='sequence' AND key=?").get(endpointId, key);
      const step = row ? Number(row.value) : 0;
      this.setState(endpointId, key, step + 1, 'sequence');
      // One entry per caller key: keep the latest ones only.
      this.db.prepare("DELETE FROM mock_state WHERE endpoint_id=? AND scope='sequence' AND key NOT IN (SELECT key FROM mock_state WHERE endpoint_id=? AND scope='sequence' ORDER BY updated_at DESC, rowid DESC LIMIT 5000)").run(endpointId, endpointId);
      return step;
    });
  }
  resetMock(endpointId) {
    this.db.prepare('DELETE FROM mock_state WHERE endpoint_id=?').run(endpointId);
    this.db.prepare('UPDATE endpoints SET seq_cursor=0, fail_next=0 WHERE id=?').run(endpointId);
  }
  takeFailure(endpointId) { return this.db.prepare('UPDATE endpoints SET fail_next=fail_next-1 WHERE id=? AND fail_next>0').run(endpointId).changes > 0; }


  // ---- scenarios ----
  hydrateScenario(r, events = this.listScenarioEvents(r.id)) {
    return {
      id: r.id, endpointId: r.endpoint_id, name: r.name, status: r.status, delay: r.delay_ms, active: !!r.is_active,
      headers: object(r.headers), body: r.body, contentType: r.content_type, position: r.position, routeId: r.route_id, behavior: object(r.behavior), events,
    };
  }
  listScenarios(endpointId) {
    return this.db.prepare('SELECT * FROM scenarios WHERE endpoint_id=? ORDER BY position, rowid').all(endpointId).map((r) => this.hydrateScenario(r));
  }
  getScenario(id) {
    const r = this.db.prepare('SELECT * FROM scenarios WHERE id=?').get(id);
    return r ? this.hydrateScenario(r) : null;
  }
  addScenario(endpointId, data) {
    const id = data.id || newId('sc');
    const pos = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM scenarios WHERE endpoint_id=?').get(endpointId).p;
    const headers = data.headers || { 'Content-Type': data.contentType || 'application/json' };
    this.db.prepare(
      'INSERT INTO scenarios(id,endpoint_id,name,status,delay_ms,is_active,headers,body,content_type,position,route_id,behavior) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(id, endpointId, data.name || 'Scenario', Number(data.status) || 200, Number(data.delay) || 0,
      data.active ? 1 : 0, toColumn(headers), data.body == null ? '' : String(data.body),
      data.contentType || 'application/json', pos, data.routeId || null, data.behavior ? JSON.stringify(data.behavior) : null);
    if (data.active) this.activateScenario(endpointId, id);
    return this.getScenario(id);
  }
  updateScenario(id, patch) {
    const sc = this.getScenario(id);
    if (!sc) return null;
    const fields = [], args = [];
    const set = (c, v) => { fields.push(`${c}=?`); args.push(v); };
    if (patch.name != null) set('name', patch.name);
    if (patch.status != null) set('status', Number(patch.status) || 200);
    if (patch.delay != null) set('delay_ms', Number(patch.delay) || 0);
    if (patch.headers != null) set('headers', toColumn(patch.headers));
    if (patch.body != null) set('body', String(patch.body));
    if (patch.contentType != null) set('content_type', patch.contentType);
    if (patch.behavior !== undefined) set('behavior', patch.behavior ? JSON.stringify(patch.behavior) : null);
    if (fields.length) this.db.prepare(`UPDATE scenarios SET ${fields.join(', ')} WHERE id=?`).run(...args, id);
    if (patch.active === true) this.activateScenario(sc.endpointId, id);
    return this.getScenario(id);
  }
  deleteScenario(id) {
    return this.tx(() => {
      this._cancelRunsForScenario(id, Date.now());
      this.db.prepare('DELETE FROM scenarios WHERE id=?').run(id);
    });
  }
  activateScenario(endpointId, scId) {
    this.tx(() => {
      this.db.prepare('UPDATE scenarios SET is_active=0 WHERE endpoint_id=? AND route_id IS (SELECT route_id FROM scenarios WHERE id=?)').run(endpointId, scId);
      this.db.prepare('UPDATE scenarios SET is_active=1 WHERE id=? AND endpoint_id=?').run(scId, endpointId);
    });
  }
  activeScenario(endpointId) {
    const list = this.listScenarios(endpointId);
    return list.find((s) => s.active) || list[0] || null;
  }

  // ---- scenario async events ----
  hydrateScenarioEvent(row) {
    if (!row) return null;
    const base = defaultScenarioEvent();
    const request = safeParse(row.request_config, {}) || {};
    const schedule = safeParse(row.schedule_config, {}) || {};
    return {
      id: row.id, scenarioId: row.scenario_id, name: row.name, enabled: !!row.enabled, position: row.position,
      request: {
        ...base.request, ...request,
        auth: { ...base.request.auth, ...(request.auth || {}) },
        hmac: { ...base.request.hmac, ...(request.hmac || {}) },
      },
      schedule: { ...base.schedule, ...schedule },
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  listScenarioEvents(scenarioId) {
    return this.db.prepare('SELECT * FROM scenario_events WHERE scenario_id=? ORDER BY position, rowid').all(scenarioId)
      .map((row) => this.hydrateScenarioEvent(row));
  }
  getScenarioEvent(id) {
    return this.hydrateScenarioEvent(this.db.prepare('SELECT * FROM scenario_events WHERE id=?').get(id));
  }
  addScenarioEvent(scenarioId, data) {
    const base = defaultScenarioEvent();
    const request = {
      ...base.request, ...(data.request || {}),
      auth: { ...base.request.auth, ...((data.request && data.request.auth) || {}) },
      hmac: { ...base.request.hmac, ...((data.request && data.request.hmac) || {}) },
    };
    const schedule = { ...base.schedule, ...(data.schedule || {}) };
    const id = data.id || newId('sev');
    const position = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM scenario_events WHERE scenario_id=?').get(scenarioId).p;
    const now = Date.now();
    this.db.prepare(
      'INSERT INTO scenario_events(id,scenario_id,name,enabled,position,request_config,schedule_config,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)'
    ).run(id, scenarioId, data.name || base.name, data.enabled === false ? 0 : 1, position, toColumn(request), toColumn(schedule), now, now);
    return this.getScenarioEvent(id);
  }
  updateScenarioEvent(id, patch) {
    const current = this.getScenarioEvent(id);
    if (!current) return null;
    const request = patch.request == null ? current.request : {
      ...current.request, ...patch.request,
      auth: { ...current.request.auth, ...((patch.request && patch.request.auth) || {}) },
      hmac: { ...current.request.hmac, ...((patch.request && patch.request.hmac) || {}) },
    };
    const schedule = patch.schedule == null ? current.schedule : { ...current.schedule, ...patch.schedule };
    return this.tx(() => {
      this.db.prepare(
        'UPDATE scenario_events SET name=?, enabled=?, request_config=?, schedule_config=?, updated_at=? WHERE id=?'
      ).run(
        patch.name == null ? current.name : patch.name,
        patch.enabled == null ? (current.enabled ? 1 : 0) : (patch.enabled ? 1 : 0),
        toColumn(request), toColumn(schedule), Date.now(), id,
      );
      if (patch.enabled === false) this._cancelPendingEventJobs(id, Date.now());
      return this.getScenarioEvent(id);
    });
  }
  moveScenarioEvent(id, direction) {
    const current = this.db.prepare('SELECT * FROM scenario_events WHERE id=?').get(id);
    if (!current) return null;
    const neighbor = direction === 'up'
      ? this.db.prepare('SELECT * FROM scenario_events WHERE scenario_id=? AND position<? ORDER BY position DESC LIMIT 1').get(current.scenario_id, current.position)
      : this.db.prepare('SELECT * FROM scenario_events WHERE scenario_id=? AND position>? ORDER BY position ASC LIMIT 1').get(current.scenario_id, current.position);
    if (neighbor) {
      this.tx(() => {
        this.db.prepare('UPDATE scenario_events SET position=?, updated_at=? WHERE id=?').run(neighbor.position, Date.now(), current.id);
        this.db.prepare('UPDATE scenario_events SET position=?, updated_at=? WHERE id=?').run(current.position, Date.now(), neighbor.id);
      });
    }
    return this.getScenarioEvent(id);
  }
  deleteScenarioEvent(id) {
    return this.tx(() => {
      this._cancelPendingEventJobs(id, Date.now());
      this.db.prepare('DELETE FROM scenario_events WHERE id=?').run(id);
    });
  }

  // ---- durable async event runs ----
  createEventRun({ endpointId, scenarioId, requestId = null, source = 'ingest', context, events, now = Date.now() }) {
    const snapshot = (events || []).filter((event) => event && event.enabled).sort((a, b) => a.position - b.position);
    if (!snapshot.length) return null;
    const runId = newId('er');
    const jobs = [];
    let sequenceIndex = 0;
    for (const event of snapshot) {
      const repeatCount = Math.max(1, Number(event.schedule && event.schedule.repeatCount) || 1);
      for (let repeatIndex = 0; repeatIndex < repeatCount; repeatIndex++) {
        const delayBeforeMs = sequenceIndex === 0
          ? (source === 'test' ? 0 : Math.max(0, Number(event.schedule && event.schedule.delayMs) || 0))
          : (repeatIndex > 0
            ? Math.max(0, Number(event.schedule && event.schedule.repeatIntervalMs) || 0)
            : Math.max(0, Number(event.schedule && event.schedule.delayMs) || 0));
        jobs.push({
          id: newId('ej'), eventId: event.id, eventName: event.name, position: event.position,
          sequenceIndex, repeatIndex, delayBeforeMs,
        });
        sequenceIndex++;
      }
    }
    return this.tx(() => {
      this.db.prepare(
        'INSERT INTO event_runs(id,endpoint_id,scenario_id,request_id,source,status,context,events_snapshot,created_at) VALUES(?,?,?,?,?,?,?,?,?)'
      ).run(runId, endpointId, scenarioId || null, requestId || null, source === 'test' ? 'test' : 'ingest', 'scheduled', toColumn(context || {}), toColumn(snapshot), now);
      const insertJob = this.db.prepare(
        'INSERT INTO event_jobs(id,run_id,event_id,event_name,position,sequence_index,repeat_index,delay_before_ms,status,scheduled_at) VALUES(?,?,?,?,?,?,?,?,?,?)'
      );
      for (const job of jobs) {
        insertJob.run(
          job.id, runId, job.eventId, job.eventName, job.position, job.sequenceIndex, job.repeatIndex, job.delayBeforeMs,
          job.sequenceIndex === 0 ? 'scheduled' : 'blocked', job.sequenceIndex === 0 ? now + job.delayBeforeMs : null,
        );
      }
      return this.getEventRun(runId);
    });
  }
  hydrateEventAttempt(row) {
    if (!row) return null;
    return {
      id: row.id, attemptNo: row.attempt_no, status: row.status, requestUrl: row.request_url,
      requestMethod: row.request_method, responseStatus: row.response_status,
      responseHeaders: safeParse(row.response_headers, {}) || {}, responseBody: row.response_body,
      error: row.error, durationMs: row.duration_ms, startedAt: row.started_at, finishedAt: row.finished_at,
    };
  }
  hydrateEventJob(row, { details = false } = {}) {
    if (!row) return null;
    const job = {
      id: row.id, eventId: row.event_id, eventName: row.event_name, position: row.position,
      sequenceIndex: row.sequence_index, repeatIndex: row.repeat_index, delayBeforeMs: row.delay_before_ms,
      status: row.status, scheduledAt: row.scheduled_at, startedAt: row.started_at, finishedAt: row.finished_at,
      attemptCount: row.attempt_count, responseStatus: row.response_status, lastError: row.last_error,
    };
    if (details) {
      job.attempts = this.db.prepare('SELECT * FROM event_attempts WHERE job_id=? ORDER BY attempt_no').all(row.id)
        .map((attempt) => this.hydrateEventAttempt(attempt));
    }
    return job;
  }
  hydrateEventRun(row, { details = false, internal = false } = {}) {
    if (!row) return null;
    const jobs = this.db.prepare('SELECT * FROM event_jobs WHERE run_id=? ORDER BY sequence_index').all(row.id);
    const run = {
      id: row.id, endpointId: row.endpoint_id, scenarioId: row.scenario_id, requestId: row.request_id,
      request: row.request_id ? plain(this.db.prepare('SELECT method, path, status FROM requests WHERE id=?').get(row.request_id)) : null,
      source: row.source, status: row.status, createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at,
      jobs: jobs.map((job) => this.hydrateEventJob(job, { details })),
    };
    run.totalJobs = jobs.length;
    run.succeededJobs = jobs.filter((job) => job.status === 'succeeded').length;
    run.failedJobs = jobs.filter((job) => job.status === 'failed').length;
    run.cancelledJobs = jobs.filter((job) => job.status === 'cancelled').length;
    run.pendingJobs = jobs.filter((job) => ['blocked', 'scheduled', 'running'].includes(job.status)).length;
    if (internal) {
      run.context = safeParse(row.context, {}) || {};
      run.eventsSnapshot = safeParse(row.events_snapshot, []) || [];
    }
    return run;
  }
  getEventRun(id, options) {
    return this.hydrateEventRun(this.db.prepare('SELECT * FROM event_runs WHERE id=?').get(id), options);
  }
  listEventRuns({ endpointId, status, source, limit = 100 } = {}) {
    const conditions = [], values = [];
    if (endpointId) { conditions.push('endpoint_id=?'); values.push(endpointId); }
    if (status) { conditions.push('status=?'); values.push(status); }
    if (source) { conditions.push('source=?'); values.push(source); }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 500);
    return this.db.prepare(`SELECT * FROM event_runs ${where} ORDER BY created_at DESC LIMIT ?`).all(...values, safeLimit)
      .map((row) => this.hydrateEventRun(row));
  }
  // What was sent after one request, in short.
  callbacksOf(requestId) {
    const row = this.db.prepare('SELECT id FROM event_runs WHERE request_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(requestId);
    if (!row) return null;
    const run = this.getEventRun(row.id, { details: true });
    const bad = run.jobs.find((job) => job.lastError || job.status === 'failed') || run.jobs[0] || {};
    const last = (bad.attempts || []).at(-1) || {};
    return { runId: run.id, answer: last.responseStatus >= 400 ? String(last.responseBody || '').slice(0, 300) : null, status: run.status, total: run.jobs.length, target: last.requestUrl || null, responseStatus: last.responseStatus ?? null, error: bad.lastError || last.error || null };
  }
  // The same callbacks once more, as they are set up now.
  // contextOf(run, events) says what fills them, when the run does not know it any more.
  againEventRun(id, contextOf) {
    const row = this.db.prepare('SELECT * FROM event_runs WHERE id=?').get(id);
    if (!row) return null;
    const events = this.listScenarioEvents(row.scenario_id).filter((event) => event.enabled);
    if (!events.length) return null;
    const kept = safeParse(row.context, {}) || {};
    const context = Object.keys(kept).length ? kept : contextOf({ endpointId: row.endpoint_id, requestId: row.request_id }, events);
    return this.createEventRun({ endpointId: row.endpoint_id, scenarioId: row.scenario_id, requestId: row.request_id, source: 'test', events, context });
  }
  nextEventJobAt(now = 0) {
    const row = this.db.prepare(
      `SELECT MIN(j.scheduled_at) AS at FROM event_jobs j
       JOIN event_runs r ON r.id=j.run_id
       WHERE j.status='scheduled' AND j.scheduled_at>? AND r.status IN ('scheduled','running')`
    ).get(now);
    return row && row.at != null ? Number(row.at) : null;
  }
  recoverEventJobs(now = Date.now()) {
    return this.tx(() => {
      const recovered = this.db.prepare(
        `SELECT COUNT(*) AS n FROM event_jobs j JOIN event_runs r ON r.id=j.run_id
         WHERE j.status='running' AND r.status IN ('scheduled','running')`
      ).get().n;
      // A run cancelled while an attempt was in-flight must stay cancelled
      // across a restart; only active runs cross the at-least-once boundary.
      this.db.prepare(
        `UPDATE event_jobs SET status='cancelled', finished_at=?
         WHERE status='running' AND run_id IN (
           SELECT id FROM event_runs WHERE status IN ('cancelled','completed','completed_with_failures')
         )`
      ).run(now);
      // Record the attempt that was cut short, and give up on a delivery that
      // keeps being interrupted.
      const cut = this.db.prepare("SELECT id, run_id, attempt_count, sequence_index, COALESCE(started_at,?) AS started FROM event_jobs WHERE status='running'").all(now);
      for (const job of cut) {
        const attempt = job.attempt_count + 1;
        this.db.prepare("INSERT INTO event_attempts(id,job_id,attempt_no,status,error,duration_ms,started_at,finished_at) VALUES(?,?,?,'failed','Interrupted: Sidegate stopped during this delivery',0,?,?)").run(newId('ea'), job.id, attempt, job.started, now);
        const exhausted = attempt >= MAX_INTERRUPTIONS;
        this.db.prepare(`UPDATE event_jobs SET attempt_count=?${exhausted ? ", status='failed', last_error='Interrupted too many times', finished_at=" + Number(now) : ''} WHERE id=?`).run(attempt, job.id);
        if (exhausted) { this._activateNextBlockedJob(job.run_id, job.sequence_index, now); this._refreshEventRunStatus(job.run_id, now); }
      }
      this.db.prepare(
        `UPDATE event_jobs SET status='scheduled', scheduled_at=?
         WHERE status='running' AND run_id IN (
           SELECT id FROM event_runs WHERE status IN ('scheduled','running')
         )`
      ).run(now);
      this.db.prepare("UPDATE event_runs SET status='scheduled', started_at=NULL WHERE status='running'").run();
      return recovered;
    });
  }
  // busyOrigins: destinations that already have as many deliveries as allowed.
  claimDueEventJob(now = Date.now(), busyOrigins = []) {
    return this.tx(() => {
      const job = this.db.prepare(
        `SELECT j.* FROM event_jobs j JOIN event_runs r ON r.id=j.run_id
         WHERE j.status='scheduled' AND j.scheduled_at<=? AND r.status IN ('scheduled','running')
           AND NOT EXISTS (
             SELECT 1 FROM json_each(r.events_snapshot) e, json_each(?) busy
             WHERE json_extract(e.value,'$.id')=j.event_id AND json_extract(e.value,'$.request.origin')=busy.value
           )
         ORDER BY j.scheduled_at, j.sequence_index LIMIT 1`
      ).get(now, JSON.stringify(busyOrigins));
      if (!job) return null;
      this.db.prepare("UPDATE event_jobs SET status='running', started_at=COALESCE(started_at,?) WHERE id=? AND status='scheduled'").run(now, job.id);
      this.db.prepare("UPDATE event_runs SET status='running', started_at=COALESCE(started_at,?) WHERE id=? AND status='scheduled'").run(now, job.run_id);
      return this.getEventJobExecution(job.id);
    });
  }
  getEventJobExecution(jobId) {
    const row = this.db.prepare(
      `SELECT j.*, r.endpoint_id, r.scenario_id, r.source, r.status AS run_status, r.context, r.events_snapshot
       FROM event_jobs j JOIN event_runs r ON r.id=j.run_id WHERE j.id=?`
    ).get(jobId);
    if (!row) return null;
    const snapshot = safeParse(row.events_snapshot, []) || [];
    const event = snapshot.find((item) => item.id === row.event_id);
    if (!event) return null;
    return {
      job: this.hydrateEventJob(row),
      run: { id: row.run_id, endpointId: row.endpoint_id, scenarioId: row.scenario_id, source: row.source, status: row.run_status, context: safeParse(row.context, {}) || {} },
      event,
    };
  }
  _eventForJob(job, run) {
    const snapshot = safeParse(run.events_snapshot, []) || [];
    return snapshot.find((event) => event.id === job.event_id) || null;
  }
  _activateNextBlockedJob(runId, afterSequence, now) {
    const active = this.db.prepare("SELECT id FROM event_jobs WHERE run_id=? AND status IN ('scheduled','running') LIMIT 1").get(runId);
    if (active) return false;
    const next = this.db.prepare(
      "SELECT * FROM event_jobs WHERE run_id=? AND sequence_index>? AND status='blocked' ORDER BY sequence_index LIMIT 1"
    ).get(runId, afterSequence);
    if (!next) return false;
    this.db.prepare("UPDATE event_jobs SET status='scheduled', scheduled_at=? WHERE id=?").run(now + next.delay_before_ms, next.id);
    return true;
  }
  _activateFirstBlockedJob(runId, now) {
    const active = this.db.prepare("SELECT id FROM event_jobs WHERE run_id=? AND status IN ('scheduled','running') LIMIT 1").get(runId);
    if (active) return false;
    const next = this.db.prepare("SELECT * FROM event_jobs WHERE run_id=? AND status='blocked' ORDER BY sequence_index LIMIT 1").get(runId);
    if (!next) return false;
    this.db.prepare("UPDATE event_jobs SET status='scheduled', scheduled_at=? WHERE id=?").run(now + next.delay_before_ms, next.id);
    return true;
  }
  _refreshEventRunStatus(runId, now) {
    const run = this.db.prepare('SELECT * FROM event_runs WHERE id=?').get(runId);
    if (!run) return null;
    const pending = this.db.prepare("SELECT COUNT(*) AS n FROM event_jobs WHERE run_id=? AND status IN ('blocked','scheduled','running')").get(runId).n;
    if (pending) return run.status;
    if (run.status === 'cancelled') return run.status;
    const issues = this.db.prepare("SELECT COUNT(*) AS n FROM event_jobs WHERE run_id=? AND status IN ('failed','cancelled')").get(runId).n;
    const status = issues ? 'completed_with_failures' : 'completed';
    this.db.prepare('UPDATE event_runs SET status=?, finished_at=? WHERE id=?').run(status, now, runId);
    this._forgetRunSecrets(runId);
    return status;
  }
  // A finished run no longer needs the captured request or its credentials.
  _forgetRunSecrets(runId) {
    const row = this.db.prepare('SELECT events_snapshot FROM event_runs WHERE id=?').get(runId);
    const events = (safeParse(row && row.events_snapshot, []) || []).map((event) => ({ ...event, request: { ...event.request, auth: undefined, hmac: undefined, headers: undefined, payload: undefined } }));
    // Sample data of a try stays: it was typed for it, and nothing else holds it.
    this.db.prepare("UPDATE event_runs SET context=CASE WHEN request_id IS NULL AND source='test' THEN context ELSE '{}' END, events_snapshot=? WHERE id=?").run(JSON.stringify(events), runId);
  }
  recordEventAttempt(jobId, outcome, now = Date.now()) {
    return this.tx(() => {
      const job = this.db.prepare('SELECT * FROM event_jobs WHERE id=?').get(jobId);
      if (!job) return null;
      const run = this.db.prepare('SELECT * FROM event_runs WHERE id=?').get(job.run_id);
      if (!run) return null;
      const event = this._eventForJob(job, run);
      const attemptNo = job.attempt_count + 1;
      const finalAt = Number(outcome.finishedAt) || now;
      const startedAt = Number(outcome.startedAt) || Math.max(0, finalAt - (Number(outcome.durationMs) || 0));
      const attemptStatus = run.status === 'cancelled' ? 'cancelled' : (outcome.ok ? 'succeeded' : (outcome.kind === 'configuration' ? 'configuration' : 'failed'));
      this.db.prepare(
        'INSERT INTO event_attempts(id,job_id,attempt_no,status,request_url,request_method,response_status,response_headers,response_body,error,duration_ms,started_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)'
      ).run(
        newId('ea'), jobId, attemptNo, attemptStatus, outcome.requestUrl || null, outcome.requestMethod || null,
        outcome.status == null ? null : outcome.status, toColumn(outcome.responseHeaders || {}), outcome.responseBody == null ? null : String(outcome.responseBody),
        outcome.error || null, Math.max(0, Number(outcome.durationMs) || 0), startedAt, finalAt,
      );

      if (run.status === 'cancelled') {
        this.db.prepare("UPDATE event_jobs SET status='cancelled', attempt_count=?, finished_at=?, last_error=? WHERE id=?").run(attemptNo, finalAt, outcome.error || null, jobId);
        return this.getEventRun(run.id, { details: true });
      }
      if (outcome.ok) {
        this.db.prepare("UPDATE event_jobs SET status='succeeded', attempt_count=?, response_status=?, last_error=NULL, finished_at=? WHERE id=?")
          .run(attemptNo, outcome.status == null ? null : outcome.status, finalAt, jobId);
        this._activateNextBlockedJob(run.id, job.sequence_index, finalAt);
      } else {
        const retryCount = Math.max(0, Number(event && event.schedule && event.schedule.retryCount) || 0);
        if (outcome.retryable && attemptNo <= retryCount) {
          const baseDelay = event && event.schedule && event.schedule.retryBaseDelayMs;
          const retryAt = finalAt + retryDelayMs(baseDelay, attemptNo);
          this.db.prepare("UPDATE event_jobs SET status='scheduled', attempt_count=?, response_status=?, last_error=?, scheduled_at=? WHERE id=?")
            .run(attemptNo, outcome.status == null ? null : outcome.status, outcome.error || `HTTP ${outcome.status || 'failure'}`, retryAt, jobId);
        } else {
          this.db.prepare("UPDATE event_jobs SET status='failed', attempt_count=?, response_status=?, last_error=?, finished_at=? WHERE id=?")
            .run(attemptNo, outcome.status == null ? null : outcome.status, outcome.error || `HTTP ${outcome.status || 'failure'}`, finalAt, jobId);
          this._activateNextBlockedJob(run.id, job.sequence_index, finalAt);
        }
      }
      this._refreshEventRunStatus(run.id, finalAt);
      return this.getEventRun(run.id);
    });
  }
  _cancelPendingEventJobs(eventId, now) {
    const affected = this.db.prepare("SELECT DISTINCT run_id FROM event_jobs WHERE event_id=? AND status IN ('blocked','scheduled')").all(eventId);
    this.db.prepare("UPDATE event_jobs SET status='cancelled', finished_at=? WHERE event_id=? AND status IN ('blocked','scheduled')").run(now, eventId);
    for (const { run_id: runId } of affected) {
      this._activateFirstBlockedJob(runId, now);
      this._refreshEventRunStatus(runId, now);
    }
  }
  cancelPendingEventJobs(eventId, now = Date.now()) {
    return this.tx(() => this._cancelPendingEventJobs(eventId, now));
  }
  _cancelRunsForScenario(scenarioId, now) {
    const runs = this.db.prepare("SELECT id FROM event_runs WHERE scenario_id=? AND status IN ('scheduled','running')").all(scenarioId);
    for (const { id } of runs) {
      this.db.prepare("UPDATE event_runs SET status='cancelled', finished_at=? WHERE id=?").run(now, id);
      this.db.prepare("UPDATE event_jobs SET status='cancelled', finished_at=? WHERE run_id=? AND status IN ('blocked','scheduled')").run(now, id);
    }
  }
  cancelEventRun(runId, now = Date.now()) {
    return this.tx(() => {
      const run = this.db.prepare('SELECT * FROM event_runs WHERE id=?').get(runId);
      if (!run) return null;
      if (['completed', 'completed_with_failures', 'cancelled'].includes(run.status)) return this.getEventRun(runId, { details: true });
      this.db.prepare("UPDATE event_runs SET status='cancelled', finished_at=? WHERE id=?").run(now, runId);
      this.db.prepare("UPDATE event_jobs SET status='cancelled', finished_at=? WHERE run_id=? AND status IN ('blocked','scheduled')").run(now, runId);
      return this.getEventRun(runId, { details: true });
    });
  }

  // ---- match rules ----
  listMatchRules(endpointId) {
    return this.db.prepare('SELECT * FROM match_rules WHERE endpoint_id=? ORDER BY position, rowid').all(endpointId)
      .map(hydrateMatchRule);
  }
  addMatchRule(endpointId, data) {
    const id = data.id || newId('mr');
    const pos = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM match_rules WHERE endpoint_id=?').get(endpointId).p;
    const enabled = data.enabled === false ? 0 : 1;
    this.db.prepare('INSERT INTO match_rules(id,endpoint_id,when_field,key,value,op,then_scenario_id,position,enabled,route_id,conditions) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, endpointId, data.when || 'header', data.key || '', data.value || '', data.op || 'equals', data.then || null, pos, enabled, data.routeId || null, data.conditions ? JSON.stringify(data.conditions) : null);
    return this.listMatchRules(endpointId).find((r) => r.id === id);
  }
  updateMatchRule(id, patch) {
    const cur = this.db.prepare('SELECT * FROM match_rules WHERE id=?').get(id);
    if (!cur) return null;
    const map = { when: 'when_field', key: 'key', value: 'value', op: 'op', then: 'then_scenario_id' };
    const fields = [], args = [];
    for (const [k, col] of Object.entries(map)) {
      if (patch[k] != null) { fields.push(`${col}=?`); args.push(patch[k]); }
    }
    if (patch.enabled != null) { fields.push('enabled=?'); args.push(patch.enabled ? 1 : 0); }
    if (patch.conditions !== undefined) { fields.push('conditions=?'); args.push(patch.conditions ? JSON.stringify(patch.conditions) : null); }
    if (fields.length) this.db.prepare(`UPDATE match_rules SET ${fields.join(', ')} WHERE id=?`).run(...args, id);
    return this.listMatchRules(cur.endpoint_id).find((r) => r.id === id);
  }
  // Swap position with the adjacent rule (by current ordering); a no-op at
  // either boundary (already first/last). Priority matters for correctness
  // here — the first matching rule wins — so reordering is a real feature,
  // not cosmetic.
  moveMatchRule(id, direction) {
    const cur = this.db.prepare('SELECT * FROM match_rules WHERE id=?').get(id);
    if (!cur) return null;
    const neighbor = direction === 'up'
      ? this.db.prepare('SELECT * FROM match_rules WHERE endpoint_id=? AND position<? ORDER BY position DESC LIMIT 1').get(cur.endpoint_id, cur.position)
      : this.db.prepare('SELECT * FROM match_rules WHERE endpoint_id=? AND position>? ORDER BY position ASC LIMIT 1').get(cur.endpoint_id, cur.position);
    if (neighbor) {
      this.tx(() => {
        this.db.prepare('UPDATE match_rules SET position=? WHERE id=?').run(neighbor.position, cur.id);
        this.db.prepare('UPDATE match_rules SET position=? WHERE id=?').run(cur.position, neighbor.id);
      });
    }
    return this.listMatchRules(cur.endpoint_id).find((r) => r.id === id);
  }
  orderMatchRules(ids) { ids.forEach((id, position) => this.db.prepare('UPDATE match_rules SET position=? WHERE id=?').run(position, id)); }
  deleteMatchRule(id) { this.db.prepare('DELETE FROM match_rules WHERE id=?').run(id); }

  // ---- realtime sessions and transcript history ----
  hydrateRealtimeMessage(row) {
    if (!row) return null;
    return {
      id: row.id, sessionId: row.session_id, seq: row.seq, direction: row.direction,
      kind: row.kind, eventName: row.event_name, operationName: row.operation_name,
      payload: row.payload, payloadSize: row.payload_size, truncated: !!row.truncated, at: row.at,
    };
  }
  hydrateRealtimeSession(row, { details = false } = {}) {
    if (!row) return null;
    const session = {
      id: row.id, endpointId: row.endpoint_id, protocol: row.protocol, transport: row.transport,
      source: row.source, state: row.state, remoteIp: row.remote_ip,
      headers: safeParse(row.headers, {}) || {}, connectedAt: row.connected_at, closedAt: row.closed_at,
      closeCode: row.close_code, closeReason: row.close_reason,
      messageCount: row.message_count, droppedMessageCount: row.dropped_message_count,
    };
    if (details) {
      session.messages = this.db.prepare('SELECT * FROM realtime_messages WHERE session_id=? ORDER BY seq').all(row.id)
        .map((message) => this.hydrateRealtimeMessage(message));
    }
    return session;
  }
  createRealtimeSession({ endpointId, protocol, transport, source = 'ingest', remoteIp = '', headers = {}, now = Date.now() }) {
    const id = newId('rts');
    this.db.prepare(
      'INSERT INTO realtime_sessions(id,endpoint_id,protocol,transport,source,state,remote_ip,headers,connected_at) VALUES(?,?,?,?,?,?,?,?,?)'
    ).run(id, endpointId, protocol, transport, source === 'test' ? 'test' : 'ingest', 'connected', remoteIp || null, toColumn(headers || {}), now);
    return this.getRealtimeSession(id);
  }
  getRealtimeSession(id, options) {
    return this.hydrateRealtimeSession(this.db.prepare('SELECT * FROM realtime_sessions WHERE id=?').get(id), options);
  }
  listRealtimeSessions({ endpointId, state, limit = 100 } = {}) {
    const conditions = [], values = [];
    if (endpointId) { conditions.push('endpoint_id=?'); values.push(endpointId); }
    if (state) { conditions.push('state=?'); values.push(state); }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 500);
    return this.db.prepare(`SELECT * FROM realtime_sessions ${where} ORDER BY connected_at DESC LIMIT ?`).all(...values, safeLimit)
      .map((row) => this.hydrateRealtimeSession(row));
  }
  countOpenRealtimeSessions(endpointId) {
    return this.db.prepare("SELECT COUNT(*) AS n FROM realtime_sessions WHERE endpoint_id=? AND state='connected'").get(endpointId).n;
  }
  appendRealtimeMessage(sessionId, data, maxMessages = 1000) {
    return this.tx(() => {
      const session = this.db.prepare('SELECT * FROM realtime_sessions WHERE id=?').get(sessionId);
      if (!session) return null;
      const seq = Number(session.message_count || 0) + 1;
      const now = data.at || Date.now();
      this.db.prepare(
        'INSERT INTO realtime_messages(id,session_id,seq,direction,kind,event_name,operation_name,payload,payload_size,truncated,at) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
      ).run(
        newId('rtm'), sessionId, seq, data.direction || 'system', data.kind || 'message', data.eventName || null,
        data.operationName || null, data.payload == null ? null : String(data.payload), Math.max(0, Number(data.payloadSize) || 0),
        data.truncated ? 1 : 0, now,
      );
      const cap = Math.max(1, Number(maxMessages) || 1);
      const excess = Number(this.db.prepare('DELETE FROM realtime_messages WHERE session_id=? AND seq<=?').run(sessionId, seq - cap).changes);
      this.db.prepare('UPDATE realtime_sessions SET message_count=?, dropped_message_count=dropped_message_count+? WHERE id=?')
        .run(seq, excess, sessionId);
      return this.hydrateRealtimeMessage(this.db.prepare('SELECT * FROM realtime_messages WHERE session_id=? AND seq=?').get(sessionId, seq));
    });
  }
  closeRealtimeSession(id, { code = null, reason = '', state = 'closed', now = Date.now() } = {}) {
    const current = this.getRealtimeSession(id);
    if (!current) return null;
    if (current.state !== 'connected') return current;
    this.db.prepare('UPDATE realtime_sessions SET state=?, closed_at=?, close_code=?, close_reason=? WHERE id=?')
      .run(state === 'rejected' ? 'rejected' : 'closed', now, code == null ? null : Number(code), reason || null, id);
    return this.getRealtimeSession(id);
  }
  closeOpenRealtimeSessions(now = Date.now()) {
    const result = this.db.prepare("UPDATE realtime_sessions SET state='closed', closed_at=?, close_reason='server_shutdown' WHERE state='connected'").run(now);
    return result.changes || 0;
  }
  clearRealtimeSessions(endpointId, { open = false } = {}) {
    this.db.prepare(`DELETE FROM realtime_sessions WHERE endpoint_id=?${open ? '' : " AND state<>'connected'"}`).run(endpointId);
  }

  // ---- stateful realtime mock scripts ----
  hydrateRealtimeStep(row) {
    if (!row) return null;
    return {
      id: row.id, scriptId: row.script_id, position: row.position,
      match: safeParse(row.match_config, {}) || {}, actions: safeParse(row.actions, []) || [],
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  hydrateRealtimeScript(row, { details = true } = {}) {
    if (!row) return null;
    const script = {
      id: row.id, endpointId: row.endpoint_id, name: row.name, enabled: !!row.enabled, position: row.position,
      connectActions: safeParse(row.connect_actions, []) || [], createdAt: row.created_at, updatedAt: row.updated_at,
    };
    if (details) {
      script.steps = this.db.prepare('SELECT * FROM realtime_script_steps WHERE script_id=? ORDER BY position, rowid').all(row.id)
        .map((step) => this.hydrateRealtimeStep(step));
    }
    return script;
  }
  listRealtimeScripts(endpointId) {
    return this.db.prepare('SELECT * FROM realtime_scripts WHERE endpoint_id=? ORDER BY position, rowid').all(endpointId)
      .map((row) => this.hydrateRealtimeScript(row));
  }
  getRealtimeScript(id) { return this.hydrateRealtimeScript(this.db.prepare('SELECT * FROM realtime_scripts WHERE id=?').get(id)); }
  addRealtimeScript(endpointId, data) {
    const id = data.id || newId('rtsc');
    const now = Date.now();
    const position = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM realtime_scripts WHERE endpoint_id=?').get(endpointId).p;
    this.db.prepare('INSERT INTO realtime_scripts(id,endpoint_id,name,enabled,position,connect_actions,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, endpointId, data.name || 'Conversation', data.enabled === false ? 0 : 1, position, toColumn(data.connectActions || []), now, now);
    return this.getRealtimeScript(id);
  }
  updateRealtimeScript(id, patch) {
    const current = this.getRealtimeScript(id);
    if (!current) return null;
    this.db.prepare('UPDATE realtime_scripts SET name=?, enabled=?, connect_actions=?, updated_at=? WHERE id=?')
      .run(patch.name == null ? current.name : patch.name, patch.enabled == null ? (current.enabled ? 1 : 0) : (patch.enabled ? 1 : 0),
        toColumn(patch.connectActions == null ? current.connectActions : patch.connectActions), Date.now(), id);
    return this.getRealtimeScript(id);
  }
  deleteRealtimeScript(id) { this.db.prepare('DELETE FROM realtime_scripts WHERE id=?').run(id); }
  moveRealtimeScript(id, direction) {
    const current = this.db.prepare('SELECT * FROM realtime_scripts WHERE id=?').get(id);
    if (!current) return null;
    const neighbor = direction === 'up'
      ? this.db.prepare('SELECT * FROM realtime_scripts WHERE endpoint_id=? AND position<? ORDER BY position DESC LIMIT 1').get(current.endpoint_id, current.position)
      : this.db.prepare('SELECT * FROM realtime_scripts WHERE endpoint_id=? AND position>? ORDER BY position ASC LIMIT 1').get(current.endpoint_id, current.position);
    if (neighbor) this.tx(() => {
      this.db.prepare('UPDATE realtime_scripts SET position=?, updated_at=? WHERE id=?').run(neighbor.position, Date.now(), current.id);
      this.db.prepare('UPDATE realtime_scripts SET position=?, updated_at=? WHERE id=?').run(current.position, Date.now(), neighbor.id);
    });
    return this.getRealtimeScript(id);
  }
  getRealtimeStep(id) { return this.hydrateRealtimeStep(this.db.prepare('SELECT * FROM realtime_script_steps WHERE id=?').get(id)); }
  addRealtimeStep(scriptId, data) {
    const id = data.id || newId('rtst');
    const now = Date.now();
    const position = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM realtime_script_steps WHERE script_id=?').get(scriptId).p;
    this.db.prepare('INSERT INTO realtime_script_steps(id,script_id,position,match_config,actions,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(id, scriptId, position, toColumn(data.match || {}), toColumn(data.actions || []), now, now);
    return this.getRealtimeStep(id);
  }
  updateRealtimeStep(id, patch) {
    const current = this.getRealtimeStep(id);
    if (!current) return null;
    this.db.prepare('UPDATE realtime_script_steps SET match_config=?, actions=?, updated_at=? WHERE id=?')
      .run(toColumn(patch.match == null ? current.match : patch.match), toColumn(patch.actions == null ? current.actions : patch.actions), Date.now(), id);
    return this.getRealtimeStep(id);
  }
  deleteRealtimeStep(id) { this.db.prepare('DELETE FROM realtime_script_steps WHERE id=?').run(id); }
  moveRealtimeStep(id, direction) {
    const current = this.db.prepare('SELECT * FROM realtime_script_steps WHERE id=?').get(id);
    if (!current) return null;
    const neighbor = direction === 'up'
      ? this.db.prepare('SELECT * FROM realtime_script_steps WHERE script_id=? AND position<? ORDER BY position DESC LIMIT 1').get(current.script_id, current.position)
      : this.db.prepare('SELECT * FROM realtime_script_steps WHERE script_id=? AND position>? ORDER BY position ASC LIMIT 1').get(current.script_id, current.position);
    if (neighbor) this.tx(() => {
      this.db.prepare('UPDATE realtime_script_steps SET position=?, updated_at=? WHERE id=?').run(neighbor.position, Date.now(), current.id);
      this.db.prepare('UPDATE realtime_script_steps SET position=?, updated_at=? WHERE id=?').run(current.position, Date.now(), neighbor.id);
    });
    return this.getRealtimeStep(id);
  }

  // ---- GraphQL schema and deterministic fixtures ----
  getGraphqlSchema(endpointId) {
    const row = this.db.prepare('SELECT * FROM graphql_schemas WHERE endpoint_id=?').get(endpointId);
    return row ? { endpointId: row.endpoint_id, sdl: row.sdl, updatedAt: row.updated_at } : { endpointId, sdl: '', updatedAt: null };
  }
  setGraphqlSchema(endpointId, sdl) {
    const now = Date.now();
    this.db.prepare(
      'INSERT INTO graphql_schemas(endpoint_id,sdl,updated_at) VALUES(?,?,?) ON CONFLICT(endpoint_id) DO UPDATE SET sdl=excluded.sdl, updated_at=excluded.updated_at'
    ).run(endpointId, String(sdl || ''), now);
    return this.getGraphqlSchema(endpointId);
  }
  hydrateGraphqlFixture(row) {
    if (!row) return null;
    return {
      id: row.id, endpointId: row.endpoint_id, name: row.name, operationName: row.operation_name || '', documentHash: row.document_hash || '',
      operationType: row.operation_type, variablesMatch: safeParse(row.variables_match, null), response: safeParse(row.response, {}) || {},
      subscriptionEvents: safeParse(row.subscription_events, []) || [], delayMs: row.delay_ms, enabled: !!row.enabled,
      position: row.position, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  listGraphqlFixtures(endpointId) {
    return this.db.prepare('SELECT * FROM graphql_fixtures WHERE endpoint_id=? ORDER BY position, rowid').all(endpointId)
      .map((row) => this.hydrateGraphqlFixture(row));
  }
  getGraphqlFixture(id) { return this.hydrateGraphqlFixture(this.db.prepare('SELECT * FROM graphql_fixtures WHERE id=?').get(id)); }
  addGraphqlFixture(endpointId, data) {
    const id = data.id || newId('gqlf');
    const now = Date.now();
    const position = this.db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS p FROM graphql_fixtures WHERE endpoint_id=?').get(endpointId).p;
    this.db.prepare(
      'INSERT INTO graphql_fixtures(id,endpoint_id,name,operation_name,document_hash,operation_type,variables_match,response,subscription_events,delay_ms,enabled,position,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
    ).run(id, endpointId, data.name || 'Fixture', data.operationName || null, data.documentHash || null, data.operationType || 'query',
      data.variablesMatch == null ? null : toColumn(data.variablesMatch), toColumn(data.response || {}), toColumn(data.subscriptionEvents || []),
      Number(data.delayMs) || 0, data.enabled === false ? 0 : 1, position, now, now);
    return this.getGraphqlFixture(id);
  }
  updateGraphqlFixture(id, patch) {
    const current = this.getGraphqlFixture(id);
    if (!current) return null;
    this.db.prepare(
      'UPDATE graphql_fixtures SET name=?, operation_name=?, document_hash=?, operation_type=?, variables_match=?, response=?, subscription_events=?, delay_ms=?, enabled=?, updated_at=? WHERE id=?'
    ).run(
      patch.name == null ? current.name : patch.name,
      patch.operationName == null ? (current.operationName || null) : (patch.operationName || null),
      patch.documentHash == null ? (current.documentHash || null) : (patch.documentHash || null),
      patch.operationType == null ? current.operationType : patch.operationType,
      patch.variablesMatch == null ? (current.variablesMatch == null ? null : toColumn(current.variablesMatch)) : toColumn(patch.variablesMatch),
      patch.response == null ? toColumn(current.response) : toColumn(patch.response),
      patch.subscriptionEvents == null ? toColumn(current.subscriptionEvents) : toColumn(patch.subscriptionEvents),
      patch.delayMs == null ? current.delayMs : Number(patch.delayMs) || 0,
      patch.enabled == null ? (current.enabled ? 1 : 0) : (patch.enabled ? 1 : 0), Date.now(), id,
    );
    return this.getGraphqlFixture(id);
  }
  deleteGraphqlFixture(id) { this.db.prepare('DELETE FROM graphql_fixtures WHERE id=?').run(id); }
  moveGraphqlFixture(id, direction) {
    const current = this.db.prepare('SELECT * FROM graphql_fixtures WHERE id=?').get(id);
    if (!current) return null;
    const neighbor = direction === 'up'
      ? this.db.prepare('SELECT * FROM graphql_fixtures WHERE endpoint_id=? AND position<? ORDER BY position DESC LIMIT 1').get(current.endpoint_id, current.position)
      : this.db.prepare('SELECT * FROM graphql_fixtures WHERE endpoint_id=? AND position>? ORDER BY position ASC LIMIT 1').get(current.endpoint_id, current.position);
    if (neighbor) this.tx(() => {
      this.db.prepare('UPDATE graphql_fixtures SET position=?, updated_at=? WHERE id=?').run(neighbor.position, Date.now(), current.id);
      this.db.prepare('UPDATE graphql_fixtures SET position=?, updated_at=? WHERE id=?').run(current.position, Date.now(), neighbor.id);
    });
    return this.getGraphqlFixture(id);
  }

  // ---- requests ----
  nextSeq(endpointId) {
    const row = this.db.prepare('UPDATE endpoints SET next_seq=next_seq+1 WHERE id=? RETURNING next_seq-1 AS s').get(endpointId);
    return row ? row.s : 1;
  }
  insertRequest(data) {
    const id = data.id || newId('req');
    const seq = data.seq != null ? data.seq : this.nextSeq(data.endpointId);
    const ts = data.receivedAt || Date.now();
    this.db.prepare(
      `INSERT INTO requests
        (id,endpoint_id,seq,method,path,status,ip,size,received_at,event_label,scenario_id,content_type,
         headers,query,body,response_status,response_headers,response_body,signature,outcome,note,
         body_raw,headers_raw,query_raw,response_raw,duration_ms,replay_of,rule_id,forwarded_to,route_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      id, data.endpointId, seq, data.method, data.path, data.status, data.ip || null, data.size || 0, ts,
      data.eventLabel || null, data.scenarioId || null, data.contentType || null,
      toColumn(data.headers || {}), toColumn(data.query || {}), data.body == null ? null : String(data.body),
      data.responseStatus != null ? data.responseStatus : null, toColumn(data.responseHeaders || {}),
      data.responseBody == null ? null : String(data.responseBody),
      data.signature || null, data.outcome || 'captured', data.note || null,
      data.bodyRaw || null, data.rawHeaders ? JSON.stringify(data.rawHeaders) : null, data.rawQuery || null, data.responseRaw || null,
      data.durationMs == null ? null : data.durationMs, data.replayOf || null, data.ruleId || null, data.forwardedTo || null, data.routeId || null,
    );
    return this.getRequest(id);
  }
  // Completes a request stored while its answer was still being produced.
  finishRequest(id, data) {
    const columns = {
      status: data.status, response_status: data.responseStatus, response_headers: toColumn(data.responseHeaders || {}),
      response_body: data.responseBody == null ? null : String(data.responseBody), response_raw: data.responseRaw || null,
      outcome: data.outcome || 'captured', note: data.note || null, duration_ms: data.durationMs == null ? null : data.durationMs,
      signature: data.signature || null, scenario_id: data.scenarioId || null, rule_id: data.ruleId || null, forwarded_to: data.forwardedTo || null, route_id: data.routeId || null,
    };
    this.db.prepare(`UPDATE requests SET ${Object.keys(columns).map((c) => `${c}=?`).join(', ')} WHERE id=?`).run(...Object.values(columns), id);
    return this.getRequest(id);
  }
  // Requests left half-way by a crash.
  interruptPendingRequests() {
    return this.db.prepare("UPDATE requests SET outcome='interrupted', note='Sidegate stopped before answering' WHERE outcome='pending'").run().changes;
  }
  // Exact bytes of a stored body.
  requestBytes(id) {
    const row = this.db.prepare('SELECT body, body_raw FROM requests WHERE id=?').get(id);
    if (!row) return null;
    return row.body_raw ? Buffer.from(row.body_raw) : Buffer.from(row.body || '', 'utf8');
  }
  hydrateRequest(r) {
    if (!r) return null;
    return {
      id: r.id, endpointId: r.endpoint_id, seq: r.seq, method: r.method, path: r.path, status: r.status,
      ip: r.ip, size: r.size, receivedAt: r.received_at, event: r.event_label, scenarioId: r.scenario_id,
      contentType: r.content_type, headers: safeParse(r.headers, {}) || {}, query: safeParse(r.query, {}) || {},
      body: r.body, responseStatus: r.response_status, responseHeaders: safeParse(r.response_headers, {}) || {},
      responseBody: r.response_body, signature: r.signature, outcome: r.outcome, note: r.note,
      rawHeaders: safeParse(r.headers_raw, null), rawQuery: r.query_raw || '',
      // Present when the readable body is not what was sent (binary or compressed).
      bodyBase64: r.body_raw ? Buffer.from(r.body_raw).toString('base64') : null,
      durationMs: r.duration_ms, ...originOf(r.replay_of), ruleId: r.rule_id, routeId: r.route_id, forwardedTo: r.forwarded_to, pinned: !!r.pinned, annotation: r.annotation || '',
    };
  }
  getRequest(id) { return this.hydrateRequest(this.db.prepare('SELECT * FROM requests WHERE id=?').get(id)); }
  countRequests(endpointId) { return this.db.prepare('SELECT COUNT(*) AS n FROM requests WHERE endpoint_id=?').get(endpointId).n; }

  listRequests({ endpointId, search, method, after, limit = 500 } = {}) {
    const cond = ['endpoint_id=?'], args = [endpointId];
    if (method && method !== 'ALL') { cond.push('method=?'); args.push(method); }
    if (after != null) { cond.push('seq>?'); args.push(Number(after)); }
    if (search && search.trim()) {
      const like = `%${search.trim()}%`;
      cond.push('(method LIKE ? OR event_label LIKE ? OR path LIKE ? OR body LIKE ? OR headers LIKE ?)');
      args.push(like, like, like, like, like);
    }
    const where = cond.join(' AND ');
    if (after != null) {
      const rows = this.db.prepare(`SELECT * FROM requests WHERE ${where} ORDER BY seq ASC LIMIT ?`).all(...args, limit);
      return rows.map((r) => this.hydrateRequest(r));
    }
    const rows = this.db.prepare(`SELECT * FROM requests WHERE ${where} ORDER BY seq DESC LIMIT ?`).all(...args, limit);
    return rows.reverse().map((r) => this.hydrateRequest(r));
  }
  // Newest first, without bodies. `before` and `after` are seq cursors.
  pageRequests({ endpointId, search, headers = true, method, outcome, status, before, after, limit = 50 } = {}) {
    const cond = ['endpoint_id=?'], args = [endpointId];
    if (method && method !== 'ALL') { cond.push('method=?'); args.push(method); }
    if (outcome) { cond.push('outcome=?'); args.push(outcome); }
    if (/^[1-5]xx$/.test(status || '')) { cond.push('status BETWEEN ? AND ?'); args.push(Number(status[0]) * 100, Number(status[0]) * 100 + 99); }
    else if (status) { cond.push('status=?'); args.push(Number(status)); }
    if (search && String(search).trim()) {
      const like = `%${String(search).trim().replace(/[\\%_]/g, '\\$&')}%`;
      cond.push("(event_label LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\' OR note LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR (? AND headers LIKE ? ESCAPE '\\'))");
      args.push(like, like, like, like, headers === false || headers === '0' ? 0 : 1, like);
    }
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE ${cond.join(' AND ')}`).get(...args).n;
    if (before != null) { cond.push('seq<?'); args.push(Number(before)); }
    if (after != null) { cond.push('seq>?'); args.push(Number(after)); }
    const size = Math.min(Math.max(1, Math.trunc(Number(limit)) || 50), 200);
    const rows = this.db.prepare(`SELECT ${SUMMARY_COLUMNS}, (SELECT p.status FROM request_replays p WHERE p.request_id=requests.id ORDER BY p.at DESC LIMIT 1) AS resent_status FROM requests WHERE ${cond.join(' AND ')} ORDER BY seq ${after != null ? 'ASC' : 'DESC'} LIMIT ?`).all(...args, size + 1);
    const hasMore = rows.length > size;
    const items = rows.slice(0, size).map(hydrateSummary);
    return { items, total, hasMore, nextCursor: hasMore ? items.at(-1).seq : null };
  }
  addReplay({ requestId, target, method, status, error, responseHeaders, responseBody, durationMs }) {
    const id = newId('rp');
    this.db.prepare('INSERT INTO request_replays(id,request_id,target,method,status,error,response_headers,response_body,duration_ms,at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, requestId, target, method, status, error, toColumn(responseHeaders || {}), responseBody, durationMs, Date.now());
    return { id };
  }
  listReplays(requestId) {
    return this.db.prepare('SELECT * FROM request_replays WHERE request_id=? ORDER BY at DESC LIMIT 100').all(requestId).map((r) => ({
      id: r.id, requestId: r.request_id, target: r.target, method: r.method, status: r.status, error: r.error,
      headers: safeParse(r.response_headers, {}), body: r.response_body, durationMs: r.duration_ms, at: r.at,
    }));
  }
  setAnnotation(id, text) { this.db.prepare('UPDATE requests SET annotation=? WHERE id=?').run(text || null, id); return this.getRequest(id); }
  // Everything that mentions a text, newest first. Bodies are searched in the
  // latest requests only, so that the answer stays quick on a large history.
  searchAll({ q, workspaceId, limit = 30, depth = 20_000, headers: inHeaders = true }) {
    const like = `%${String(q).trim().replace(/[\\%_]/g, '\\$&')}%`;
    const endpoints = this.db.prepare(`SELECT DISTINCT e.id, e.name, e.slug, e.type, e.protocol, e.workspace_id AS workspaceId, e.path FROM endpoints e LEFT JOIN mock_routes r ON r.endpoint_id=e.id
      WHERE (? IS NULL OR e.workspace_id=?) AND (e.name LIKE ? ESCAPE '\\' OR e.slug LIKE ? ESCAPE '\\' OR e.path LIKE ? ESCAPE '\\' OR r.path LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\') ORDER BY e.name LIMIT 20`).all(workspaceId || null, workspaceId || null, like, like, like, like, like).map((row) => ({ ...row }));
    const rows = this.db.prepare(`SELECT * FROM (SELECT r.id, r.seq, r.endpoint_id AS endpointId, e.name AS endpointName, r.method, r.path, r.status, r.outcome, r.event_label AS event, r.received_at AS receivedAt, r.annotation, r.body, r.headers FROM requests r JOIN endpoints e ON e.id=r.endpoint_id
      WHERE (? IS NULL OR e.workspace_id=?) ORDER BY r.received_at DESC LIMIT ?) WHERE event LIKE ? ESCAPE '\\' OR path LIKE ? ESCAPE '\\' OR annotation LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR (? AND headers LIKE ? ESCAPE '\\') LIMIT ?`).all(workspaceId || null, workspaceId || null, depth, like, like, like, like, inHeaders ? 1 : 0, like, limit);
    const needle = String(q).trim().toLowerCase();
    return { endpoints, requests: rows.map(({ body, headers, ...row }) => { const at = body ? body.toLowerCase().indexOf(needle) : -1; return { ...row, excerpt: at < 0 ? null : body.slice(Math.max(0, at - 40), at + needle.length + 60) }; }), depth };
  }
  getSavedFilters() { return safeParse(getAppState(this.db, 'saved_filters'), []) || []; }
  setSavedFilters(filters) { setAppState(this.db, 'saved_filters', JSON.stringify(filters)); return this.getSavedFilters(); }
  setPinned(id, pinned) { this.db.prepare('UPDATE requests SET pinned=? WHERE id=?').run(pinned ? 1 : 0, id); return this.getRequest(id); }
  deleteRequest(id) {
    return this.tx(() => {
      const row = this.db.prepare('DELETE FROM requests WHERE id=? RETURNING endpoint_id').get(id);
      if (row) this.db.prepare('UPDATE endpoints SET request_count=MAX(0,request_count-1) WHERE id=?').run(row.endpoint_id);
      return !!row;
    });
  }
  clearRequests(endpointId) {
    this.db.prepare('DELETE FROM requests WHERE endpoint_id=?').run(endpointId);
    this.db.prepare('UPDATE endpoints SET request_count=0, last_activity=NULL, seq_cursor=0 WHERE id=?').run(endpointId);
  }

  // ---- activity / counts ----
  recentActivity(workspaceId, limit = 12) {
    const cond = workspaceId ? 'WHERE e.workspace_id=?' : '';
    const rows = this.db.prepare(
      `SELECT ${SUMMARY_COLUMNS.replace(/\b(id|method|path|status|ip|size|received_at|body)\b/g, 'r.$1').replace(/\b(endpoint_id|seq|event_label|scenario_id|content_type|response_status|signature|outcome|note|duration_ms|replay_of|rule_id|forwarded_to|pinned|query_raw|body_raw)\b/g, 'r.$1')},
        e.name AS ep_name, e.id AS ep_id, e.type AS ep_type FROM requests r
       JOIN endpoints e ON e.id = r.endpoint_id
       ${cond}
       ORDER BY r.received_at DESC LIMIT ?`
    ).all(...(workspaceId ? [workspaceId, limit] : [limit]));
    return rows.map((r) => ({ ...hydrateSummary(r), epName: r.ep_name, epId: r.ep_id, epType: r.ep_type }));
  }
  counts(workspaceId) {
    const wsArgs = workspaceId ? [workspaceId] : [];
    const wsCond = workspaceId ? ' AND workspace_id=?' : '';
    const webhooks = this.db.prepare(`SELECT COUNT(*) AS n FROM endpoints WHERE type='inspector' AND protocol='http'${wsCond}`).get(...wsArgs).n;
    const mocks = this.db.prepare(`SELECT COUNT(*) AS n FROM endpoints WHERE type='mock'${wsCond}`).get(...wsArgs).n;
    const captured = this.db.prepare(`SELECT COALESCE(SUM(request_count),0) AS n FROM endpoints WHERE type='inspector' AND protocol='http'${wsCond}`).get(...wsArgs).n;
    const mocked = this.db.prepare(`SELECT COALESCE(SUM(request_count),0) AS n FROM endpoints WHERE type='mock' AND protocol='http'${wsCond}`).get(...wsArgs).n;
    const websockets = this.db.prepare(`SELECT COUNT(*) AS n FROM endpoints WHERE protocol IN ('websocket','socketio')${wsCond}`).get(...wsArgs).n;
    const graphql = this.db.prepare(`SELECT COUNT(*) AS n FROM endpoints WHERE protocol='graphql'${wsCond}`).get(...wsArgs).n;
    return { webhooks, mocks, websockets, graphql, captured, mocked, totalRequests: captured + mocked };
  }

  // Time-bucketed request volume + status-code breakdown + trend vs the
  // previous equivalent period, across both webhooks and mocks.
  requestsOverview(workspaceId, period = '24h') {
    const specs = {
      '24h': { windowMs: 24 * 3600000, buckets: 24, bucketMs: 3600000 },
      '7d': { windowMs: 7 * 86400000, buckets: 7, bucketMs: 86400000 },
      '30d': { windowMs: 30 * 86400000, buckets: 30, bucketMs: 86400000 },
    };
    const resolvedPeriod = specs[period] ? period : '24h';
    const spec = specs[resolvedPeriod];
    const now = Date.now();
    const curStart = now - spec.windowMs;
    const since = now - 2 * spec.windowMs;
    const cond = workspaceId ? 'AND e.workspace_id=?' : '';
    const rows = this.db.prepare(
      `SELECT CAST((r.received_at - ?) / ? AS INTEGER) AS bucket, r.received_at < ? AS previous, r.status / 100 AS class, COUNT(*) AS n
       FROM requests r JOIN endpoints e ON e.id = r.endpoint_id
       WHERE r.received_at>=? ${cond} GROUP BY 1, 2, 3`
    ).all(curStart, spec.bucketMs, curStart, since, ...(workspaceId ? [workspaceId] : []));

    const series = new Array(spec.buckets).fill(0);
    const statusBreakdown = { ok: 0, clientError: 0, serverError: 0, other: 0 };
    const classes = { 2: 'ok', 4: 'clientError', 5: 'serverError' };
    let total = 0, previousTotal = 0;
    for (const r of rows) {
      if (r.previous) { previousTotal += r.n; continue; }
      total += r.n;
      series[Math.min(spec.buckets - 1, Math.max(0, r.bucket))] += r.n;
      statusBreakdown[classes[r.class] || 'other'] += r.n;
    }
    const changePct = previousTotal > 0 ? Math.round(((total - previousTotal) / previousTotal) * 100) : (total > 0 ? 100 : 0);
    return { period: resolvedPeriod, total, previousTotal, changePct, series, statusBreakdown };
  }

  // ---- retention and storage ----
  getRetention() { return { ...DEFAULT_RETENTION, ...object(getAppState(this.db, 'retention')) }; }
  setRetention(patch) { setAppState(this.db, 'retention', JSON.stringify({ ...this.getRetention(), ...patch })); return this.getRetention(); }

  // Deletes at most `batch` expired rows and returns how many went, so the
  // caller can yield between batches. 0 disables a limit; pinned rows stay.
  purgeExpired(now = Date.now(), batch = 500) {
    const global = this.getRetention();
    let removed = 0;
    const drop = (sql, ...args) => { if (removed < batch) removed += Number(this.db.prepare(sql).run(...args, batch - removed).changes); };
    this.tx(() => {
      for (const ep of this.db.prepare('SELECT id, retention FROM endpoints').all()) {
        const rule = { ...global, ...(ep.retention ? object(ep.retention) : {}) };
        const before = removed;
        if (rule.maxAgeDays > 0) drop('DELETE FROM requests WHERE id IN (SELECT id FROM requests WHERE endpoint_id=? AND pinned=0 AND received_at<? LIMIT ?)', ep.id, now - rule.maxAgeDays * 86400000);
        if (rule.maxRequests > 0) {
          const edge = this.db.prepare('SELECT seq FROM requests WHERE endpoint_id=? AND pinned=0 ORDER BY seq DESC LIMIT 1 OFFSET ?').get(ep.id, rule.maxRequests);
          if (edge) drop('DELETE FROM requests WHERE id IN (SELECT id FROM requests WHERE endpoint_id=? AND pinned=0 AND seq<=? LIMIT ?)', ep.id, edge.seq);
        }
        // The general limit is for everything together, further down.
        const own = ep.retention ? object(ep.retention).maxMegabytes : 0;
        if (own > 0) drop('DELETE FROM requests WHERE id IN (SELECT id FROM (SELECT id, SUM(size + COALESCE(LENGTH(response_body),0)) OVER (ORDER BY seq DESC) AS kept FROM requests WHERE endpoint_id=? AND pinned=0) WHERE kept>? LIMIT ?)', ep.id, own * 1048576);
        if (removed > before) this.db.prepare('UPDATE endpoints SET request_count=(SELECT COUNT(*) FROM requests WHERE endpoint_id=endpoints.id) WHERE id=?').run(ep.id);
      }
      if (global.maxAgeDays > 0) {
        const edge = now - global.maxAgeDays * 86400000;
        drop("DELETE FROM realtime_sessions WHERE id IN (SELECT id FROM realtime_sessions WHERE state<>'connected' AND connected_at<? LIMIT ?)", edge);
        drop("DELETE FROM event_runs WHERE id IN (SELECT id FROM event_runs WHERE status NOT IN ('scheduled','running') AND created_at<? LIMIT ?)", edge);
        drop('DELETE FROM funnel_history WHERE id IN (SELECT id FROM funnel_history WHERE at<? LIMIT ?)', edge);
        drop('DELETE FROM test_runs WHERE id IN (SELECT id FROM test_runs WHERE finished_at IS NOT NULL AND started_at<? LIMIT ?)', edge);
      }
      drop('DELETE FROM test_runs WHERE id IN (SELECT id FROM (SELECT id, finished_at, ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY started_at DESC) AS n FROM test_runs) WHERE n>? AND finished_at IS NOT NULL LIMIT ?)', MAX_TEST_RUNS);
      if (removed < batch && global.maxMegabytes > 0 && this.storageStats().usedBytes > global.maxMegabytes * 1048576) {
        drop('DELETE FROM requests WHERE id IN (SELECT id FROM requests WHERE pinned=0 ORDER BY received_at LIMIT ?)');
        this.db.exec('UPDATE endpoints SET request_count=(SELECT COUNT(*) FROM requests WHERE endpoint_id=endpoints.id)');
      }
    });
    if (removed) this.db.exec('PRAGMA incremental_vacuum(2000)');
    return removed;
  }
  storageStats() {
    const value = (name) => Number(Object.values(this.db.prepare(`PRAGMA ${name}`).get())[0]);
    const pageSize = value('page_size');
    const totalBytes = value('page_count') * pageSize;
    return { totalBytes, usedBytes: totalBytes - value('freelist_count') * pageSize };
  }
  largestEndpoints(limit = 10) {
    return this.db.prepare(`SELECT e.id, e.name, COUNT(*) AS requests, SUM(r.size) + SUM(COALESCE(LENGTH(r.response_body),0)) AS bytes
      FROM requests r JOIN endpoints e ON e.id=r.endpoint_id GROUP BY e.id ORDER BY bytes DESC LIMIT ?`).all(limit).map(plain);
  }
  compact() { this.db.exec('PRAGMA auto_vacuum = INCREMENTAL'); this.db.exec('VACUUM'); return this.storageStats(); }

  // ---- funnel ----
  getFunnel() { return plain(this.db.prepare('SELECT * FROM funnel_state WHERE id=1').get()); }
  setFunnel(patch) {
    const cur = this.getFunnel() || {};
    const merged = { ...cur, ...patch, updated_at: Date.now() };
    this.db.prepare(
      'UPDATE funnel_state SET active=?, since=?, base_url=?, region=?, machine=?, ingest_port=?, updated_at=?, last_error=?, provider=? WHERE id=1'
    ).run(
      merged.active ? 1 : 0, merged.since || null, merged.base_url || null, merged.region || null,
      merged.machine || null, merged.ingest_port || null, merged.updated_at, merged.last_error || null, merged.provider || null,
    );
    return this.getFunnel();
  }
  getTunnelProcess() { return safeParse(getAppState(this.db, 'tunnel_process'), {}) || {}; }
  setTunnelProcess(value) { setAppState(this.db, 'tunnel_process', JSON.stringify(value)); }
  addFunnelHistory({ label, detail, kind = 'up' }) {
    this.db.prepare('INSERT INTO funnel_history(id,label,detail,kind,at) VALUES(?,?,?,?,?)')
      .run(newId('fh'), label, detail || null, kind, Date.now());
  }
  listFunnelHistory(limit = 12) {
    return this.db.prepare('SELECT * FROM funnel_history ORDER BY at DESC LIMIT ?').all(limit).map(plain);
  }
}

export { presetFor };
