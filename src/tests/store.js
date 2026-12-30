// Tests, environments and runs in the database.
// limits: { places, secrets } a person agreed to for what an agent wrote; null for what
// a person wrote, which may do everything. Whoever writes last decides.
import { newId } from '../lib/ids.js';
import { getAppState, setAppState } from '../db.js';
import { MASK } from '../lib/secrets.js';
import { allSteps } from './definition.js';

const parse = (text, fallback) => { try { return JSON.parse(text) ?? fallback; } catch { return fallback; } };
const MAX_DETAIL = 2 * 1024 * 1024;

const testRow = (row) => row && {
  id: row.id, workspaceId: row.workspace_id, version: row.version, position: row.position, createdAt: row.created_at, updatedAt: row.updated_at, nextRunAt: row.next_run_at,
  ...parse(row.definition, {}), name: row.name, suite: row.suite, enabled: !!row.enabled, everyMinutes: row.every_minutes, limits: parse(row.limits, null),
};
// What a test leaves behind for the one that uses it.
export const gives = ({ steps }) => [...new Set([...allSteps({ steps })].flatMap((step) => [...(step.save || []).map((item) => item.name), ...(step.type === 'set' ? Object.keys(step.values || {}) : [])]))];
const environmentRow = (row) => row && { id: row.id, workspaceId: row.workspace_id, name: row.name, variables: parse(row.variables, {}).items || [], limits: parse(row.limits, null) };
const runRow = (row) => row && {
  id: row.id, workspaceId: row.workspace_id, workflowId: row.workflow_id || null, trigger: row.trigger, label: row.label, status: row.status, environment: row.environment, message: row.message,
  startedAt: row.started_at, finishedAt: row.finished_at, durationMs: row.duration_ms, total: row.total ?? 0, passed: row.passed ?? 0, failed: row.failed ?? 0,
};
const resultRow = (row, detail = false) => row && {
  id: row.id, runId: row.run_id, testId: row.test_id, ...(row.node_id ? { nodeId: row.node_id } : {}), name: row.name, suite: row.suite, row: row.row_label, status: row.status, message: row.message, tries: row.tries, startedAt: row.started_at, durationMs: row.duration_ms,
  ...(detail ? { steps: [], cleanup: [], ...parse(row.detail, {}) } : {}),
};
export const maskEnvironment = (env) => env && { id: env.id, workspaceId: env.workspaceId, name: env.name, limits: env.limits, variables: env.variables.map((item) => (item.secret && item.value ? { ...item, value: MASK } : item)) };

const RUNS = `SELECT r.*, (SELECT COUNT(*) FROM test_results WHERE run_id=r.id) AS total, (SELECT COUNT(*) FROM test_results WHERE run_id=r.id AND status='passed') AS passed,
  (SELECT COUNT(*) FROM test_results WHERE run_id=r.id AND status='failed') AS failed FROM test_runs r`;

export class TestStore {
  constructor(store) { this.store = store; this.db = store.db; }

  // ---- tests ----
  list(workspaceId) { return this.db.prepare('SELECT * FROM tests WHERE workspace_id=? ORDER BY suite COLLATE NOCASE, position, rowid').all(workspaceId).map(testRow); }
  get(id) { return testRow(this.db.prepare('SELECT * FROM tests WHERE id=?').get(id)); }
  byName(workspaceId, name) { return testRow(this.db.prepare('SELECT * FROM tests WHERE workspace_id=? AND name=?').get(workspaceId, name) || this.db.prepare('SELECT * FROM tests WHERE workspace_id=? AND name=? COLLATE NOCASE').get(workspaceId, name)); }
  freeName(workspaceId, name) { for (let n = 1; ; n++) { const free = n === 1 ? name : `${name.slice(0, 190)} (${n})`; if (!this.db.prepare('SELECT 1 FROM tests WHERE workspace_id=? AND name=? COLLATE NOCASE').get(workspaceId, free)) return free; } }
  create(workspaceId, { name, suite, enabled, everyMinutes, ...definition }, limits = null) {
    const id = newId('test');
    const now = Date.now();
    const position = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS n FROM tests WHERE workspace_id=?').get(workspaceId).n;
    this.db.prepare('INSERT INTO tests(id,workspace_id,name,suite,definition,enabled,every_minutes,next_run_at,position,created_at,updated_at,limits) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, workspaceId, name, suite, JSON.stringify(definition), enabled ? 1 : 0, everyMinutes, everyMinutes ? now + everyMinutes * 60_000 : null, position, now, now, limits && JSON.stringify(limits));
    return this.get(id);
  }
  update(id, { name, suite, enabled, everyMinutes, ...definition }, limits = null) {
    const old = this.get(id);
    const now = Date.now();
    const next = !everyMinutes ? null : everyMinutes === old.everyMinutes && old.nextRunAt ? old.nextRunAt : now + everyMinutes * 60_000;
    this.db.prepare('UPDATE tests SET name=?, suite=?, definition=?, enabled=?, every_minutes=?, next_run_at=?, version=version+1, updated_at=?, limits=? WHERE id=?')
      .run(name, suite, JSON.stringify(definition), enabled ? 1 : 0, everyMinutes, next, now, limits && JSON.stringify(limits), id);
    return this.get(id);
  }
  allow(id) { this.db.prepare('UPDATE tests SET limits=NULL WHERE id=?').run(id); return this.get(id); }
  remove(id) { this.db.prepare('DELETE FROM tests WHERE id=?').run(id); }
  order(ids) { ids.forEach((id, position) => this.db.prepare('UPDATE tests SET position=? WHERE id=?').run(position, id)); }
  due(now) { return this.db.prepare('SELECT * FROM tests WHERE enabled=1 AND every_minutes IS NOT NULL AND next_run_at<=? ORDER BY workspace_id, suite, position').all(now).map(testRow); }
  scheduleNext(id, at) { this.db.prepare('UPDATE tests SET next_run_at=? WHERE id=?').run(at, id); }
  // The last result of each test, for the list.
  latest(workspaceId) {
    return new Map(this.db.prepare(`SELECT t.id AS test, x.* FROM tests t JOIN test_results x ON x.id=(SELECT id FROM test_results WHERE test_id=t.id AND started_at IS NOT NULL ORDER BY started_at DESC, position DESC LIMIT 1) WHERE t.workspace_id=?`).all(workspaceId).map((row) => {
      // A test with rows of data is as good as its worst row.
      const worst = this.db.prepare("SELECT * FROM test_results WHERE run_id=? AND test_id=? ORDER BY CASE status WHEN 'failed' THEN 0 WHEN 'running' THEN 1 ELSE 2 END, position LIMIT 1").get(row.run_id, row.test);
      return [row.test, resultRow(worst)];
    }));
  }
  // The latest statuses of each test, oldest first: is it stable?
  recent(workspaceId, count = 10) {
    const out = new Map();
    for (const row of this.db.prepare(`SELECT test_id, status FROM (SELECT x.test_id, x.status, x.started_at, ROW_NUMBER() OVER (PARTITION BY x.test_id ORDER BY x.started_at DESC) AS n FROM test_results x JOIN tests t ON t.id=x.test_id WHERE t.workspace_id=? AND x.status IN ('passed','failed')) WHERE n<=? ORDER BY started_at`).all(workspaceId, count)) out.set(row.test_id, [...(out.get(row.test_id) || []), row.status]);
    return out;
  }

  // ---- environments ----
  environments(workspaceId) { return this.db.prepare('SELECT * FROM test_environments WHERE workspace_id=? ORDER BY position, rowid').all(workspaceId).map(environmentRow); }
  environment(id) { return environmentRow(this.db.prepare('SELECT * FROM test_environments WHERE id=?').get(id)); }
  environmentByName(workspaceId, name) { return environmentRow(this.db.prepare('SELECT * FROM test_environments WHERE workspace_id=? AND name=? COLLATE NOCASE').get(workspaceId, name)); }
  createEnvironment(workspaceId, { name, variables }, limits = null) {
    const id = newId('env');
    this.db.prepare('INSERT INTO test_environments(id,workspace_id,name,variables,limits,position) VALUES(?,?,?,?,?,(SELECT COALESCE(MAX(position), -1) + 1 FROM test_environments WHERE workspace_id=?))').run(id, workspaceId, name, JSON.stringify({ items: variables }), limits && JSON.stringify(limits), workspaceId);
    // The first one is used at once, but not when an agent brings it.
    if (!limits && !this.activeEnvironment(workspaceId)) this.setActiveEnvironment(workspaceId, id);
    return this.environment(id);
  }
  allowEnvironment(id) { this.db.prepare('UPDATE test_environments SET limits=NULL WHERE id=?').run(id); return this.environment(id); }
  updateEnvironment(id, { name, variables }, limits = null) { this.db.prepare('UPDATE test_environments SET name=?, variables=?, limits=? WHERE id=?').run(name, JSON.stringify({ items: variables }), limits && JSON.stringify(limits), id); return this.environment(id); }
  removeEnvironment(id) { this.db.prepare('DELETE FROM test_environments WHERE id=?').run(id); }
  activeEnvironment(workspaceId) { const id = getAppState(this.db, `test_environment:${workspaceId}`); const env = id ? this.environment(id) : null; return env && env.workspaceId === workspaceId ? env : null; }
  setActiveEnvironment(workspaceId, id) { setAppState(this.db, `test_environment:${workspaceId}`, id || ''); }

  // ---- runs ----
  createRun({ workspaceId, workflowId = null, trigger, label, environment, items }) {
    const id = newId('run');
    this.store.tx(() => {
      this.db.prepare("INSERT INTO test_runs(id,workspace_id,workflow_id,trigger,label,status,environment,started_at) VALUES(?,?,?,?,?,'queued',?,?)").run(id, workspaceId, workflowId, trigger, label || null, environment || null, Date.now());
      items.forEach((item, position) => { item.resultId = newId('res'); this.db.prepare("INSERT INTO test_results(id,run_id,test_id,name,suite,row_label,position,node_id,status) VALUES(?,?,?,?,?,?,?,?,'queued')").run(item.resultId, id, item.testId || null, item.definition.name, item.definition.suite || '', item.row || null, position, item.nodeId || null); });
    });
    return this.run(id);
  }
  run(id) { return runRow(this.db.prepare(`${RUNS} WHERE r.id=?`).get(id)); }
  runs(workspaceId, { testId, workflowId, limit = 50, before } = {}) {
    return this.db.prepare(`${RUNS} WHERE r.workspace_id=? AND (? IS NULL OR r.started_at<?) AND (? IS NULL OR EXISTS (SELECT 1 FROM test_results WHERE run_id=r.id AND test_id=?)) AND (? IS NULL OR r.workflow_id=?) ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?`).all(workspaceId, before ?? null, before ?? null, testId ?? null, testId ?? null, workflowId ?? null, workflowId ?? null, limit).map(runRow);
  }
  results(runId, detail = false) { return this.db.prepare(`SELECT ${detail ? '*' : 'id,run_id,test_id,node_id,name,suite,row_label,position,status,message,tries,started_at,duration_ms'} FROM test_results WHERE run_id=? ORDER BY position`).all(runId).map((row) => resultRow(row, detail)); }
  result(id) { return resultRow(this.db.prepare('SELECT * FROM test_results WHERE id=?').get(id), true); }
  // Results with the outcome of each step but without what was sent and received.
  outlines(runId) {
    const light = (list) => (list || []).flatMap((step) => [{ id: step.id, path: step.path, status: step.status, ...(step.excused ? { excused: true } : {}), ...(step.durationMs != null ? { durationMs: step.durationMs } : {}), ...(step.message ? { message: step.message.slice(0, 500) } : {}) }, ...light(step.children)]).filter((step) => step.id);
    return this.results(runId, true).map(({ steps, cleanup, ...result }) => ({ ...result, steps: [...light(steps), ...light(cleanup)] }));
  }
  skipResult(id, message) { this.db.prepare("UPDATE test_results SET status='not_run', message=? WHERE id=?").run(message, id); }
  startRun(id) { this.db.prepare("UPDATE test_runs SET status='running', started_at=? WHERE id=?").run(Date.now(), id); }
  startResult(id) { this.db.prepare("UPDATE test_results SET status='running', started_at=? WHERE id=?").run(Date.now(), id); }
  finishResult(id, { status, message, tries, durationMs, steps, cleanup, flaky }) {
    this.db.prepare('UPDATE test_results SET status=?, message=?, tries=?, duration_ms=?, detail=? WHERE id=?').run(status, message ? message.slice(0, 5000) : null, tries, durationMs, JSON.stringify(fitting({ steps, cleanup, ...(flaky ? { flaky } : {}) })), id);
  }
  finishRun(id, { status, message, durationMs }) {
    this.db.prepare("UPDATE test_results SET status='not_run' WHERE run_id=? AND status IN ('queued','running')").run(id);
    this.db.prepare('UPDATE test_runs SET status=?, message=?, finished_at=?, duration_ms=? WHERE id=?').run(status, message || null, Date.now(), durationMs, id);
    return this.run(id);
  }
  removeRun(id) { this.db.prepare('DELETE FROM test_runs WHERE id=?').run(id); }
  // Left over from a process that ended in the middle.
  interruptRuns() { for (const { id } of this.db.prepare("SELECT id FROM test_runs WHERE status IN ('queued','running')").all()) this.finishRun(id, { status: 'canceled', message: 'Sidegate was closed during the run', durationMs: null }); }
}

// Bodies of steps that passed are the first to go when a result is very large.
function fitting(detail) {
  const small = (value) => { try { return JSON.stringify(value).length <= MAX_DETAIL; } catch { return false; } }; // too long for a text at all
  if (small(detail)) return detail;
  const slim = (all) => function step(item) {
    const { request, response, messages, attempts, ...rest } = item;
    const light = all || item.status !== 'failed';
    return { ...rest, ...(item.children ? { children: item.children.map(step) } : {}), ...(light ? {} : { request, response, messages, attempts }), ...(light && (request || response) ? { shortened: true } : {}) };
  };
  for (const all of [false, true]) {
    const less = { ...detail, steps: detail.steps.map(slim(all)), cleanup: detail.cleanup.map(slim(all)) };
    if (small(less)) return less;
  }
  return { steps: [], cleanup: [], shortened: true };
}
