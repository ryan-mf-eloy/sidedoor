// SQLite connection via node:sqlite. Opens a database, applies pragmas and the
// schema idempotently, and guarantees baseline rows exist.
import './lib/quiet.js';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { newId, slugify } from './lib/ids.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA = readFileSync(join(__dirname, 'schema.sql'), 'utf8');

// schema.sql describes version 5. Later versions are the steps below, applied in
// order and one transaction each, to new and existing databases alike, so both
// always end up with the same shape. Never edit a released step; add another.
const MIGRATIONS = {
  6: (db) => {
    addColumns(db, 'requests', {
      body_raw: 'BLOB',            // original bytes, when the text body cannot reproduce them
      headers_raw: 'TEXT',         // [[name, value], …] in arrival order and case
      query_raw: 'TEXT',
      response_raw: 'BLOB',
      duration_ms: 'INTEGER',
      replay_of: 'TEXT',
      rule_id: 'TEXT',
      forwarded_to: 'TEXT',
      pinned: 'INTEGER NOT NULL DEFAULT 0',
    });
    addColumns(db, 'endpoints', {
      next_seq: 'INTEGER NOT NULL DEFAULT 1', // never goes back, so cursors stay valid
      forward_options: 'TEXT',
      retention: 'TEXT',
      updated_at: 'INTEGER',
      version: 'INTEGER NOT NULL DEFAULT 1',
    });
    db.exec(`CREATE TABLE IF NOT EXISTS request_replays (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      target TEXT NOT NULL, method TEXT NOT NULL, status INTEGER, error TEXT,
      response_headers TEXT, response_body TEXT, duration_ms INTEGER, at INTEGER NOT NULL
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_request_replays ON request_replays(request_id, at)');
    db.exec('UPDATE endpoints SET next_seq = COALESCE((SELECT MAX(seq) FROM requests WHERE endpoint_id = endpoints.id), 0) + 1');
    db.exec('CREATE INDEX IF NOT EXISTS idx_requests_received ON requests(received_at, endpoint_id, status)');
  },
  7: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, client TEXT NOT NULL, token_hash TEXT UNIQUE, preset TEXT NOT NULL,
        scopes TEXT NOT NULL, workspaces TEXT, status TEXT NOT NULL CHECK (status IN ('pending','active','revoked')),
        pairing_code TEXT, destinations TEXT, read_payload INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, last_used_at INTEGER, expires_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS agent_approvals (
        id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, tool TEXT NOT NULL, key TEXT NOT NULL,
        title TEXT NOT NULL, summary TEXT NOT NULL, effects TEXT, destination TEXT, read_requests TEXT,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','used','expired')),
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, decided_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_agent_approvals ON agent_approvals(status, expires_at);
      CREATE INDEX IF NOT EXISTS idx_agent_approvals_key ON agent_approvals(key, created_at);
      CREATE TABLE IF NOT EXISTS agent_audit (
        id TEXT PRIMARY KEY, at INTEGER NOT NULL, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, tool TEXT NOT NULL,
        summary TEXT NOT NULL, decision TEXT NOT NULL, ok INTEGER NOT NULL, error TEXT, duration_ms INTEGER, reads TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_audit ON agent_audit(agent_id, at);
      CREATE INDEX IF NOT EXISTS idx_agent_audit_at ON agent_audit(at);
    `);
  },
  // A mock server can answer on many routes. The first one lives on the endpoint
  // itself, as it always has; the others are rows here.
  8: (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS mock_routes (
      id TEXT PRIMARY KEY, endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE, name TEXT,
      methods TEXT NOT NULL, path TEXT NOT NULL, path_mode TEXT NOT NULL DEFAULT 'exact', mode TEXT NOT NULL DEFAULT 'single',
      selection TEXT, enabled INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL DEFAULT 0
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_mock_routes ON mock_routes(endpoint_id, position)');
    db.exec(`CREATE TABLE IF NOT EXISTS mock_state (
      endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE, scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT, updated_at INTEGER NOT NULL,
      PRIMARY KEY (endpoint_id, scope, key)
    )`);
    addColumns(db, 'scenarios', { route_id: 'TEXT REFERENCES mock_routes(id) ON DELETE CASCADE', behavior: 'TEXT' });
    addColumns(db, 'match_rules', { route_id: 'TEXT REFERENCES mock_routes(id) ON DELETE CASCADE', conditions: 'TEXT' });
    // Rules can look at more than the fields the first constraint listed. The
    // API checks the value, so the table no longer does.
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='match_rules'").get();
    if (/when_field[^,]*CHECK/i.test(sql)) {
      const open = sql.replace(/(when_field\s+TEXT NOT NULL)\s+CHECK\s*\(\s*when_field\s+IN\s*\([^)]*\)\s*\)/i, '$1').replace(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"?match_rules"?/i, 'CREATE TABLE match_rules_open');
      const columns = db.prepare('PRAGMA table_info(match_rules)').all().map((c) => c.name).join(',');
      db.exec(open);
      db.exec(`INSERT INTO match_rules_open(${columns}) SELECT ${columns} FROM match_rules`);
      db.exec('DROP TABLE match_rules');
      db.exec('ALTER TABLE match_rules_open RENAME TO match_rules');
      db.exec('CREATE INDEX IF NOT EXISTS idx_match_rules_ep ON match_rules(endpoint_id, position)');
    }
    addColumns(db, 'endpoints', { selection: 'TEXT', answer: 'TEXT', fail_next: 'INTEGER NOT NULL DEFAULT 0' });
    addColumns(db, 'requests', { route_id: 'TEXT' });
  },
  9: (db) => {
    addColumns(db, 'requests', { annotation: 'TEXT' });
    addColumns(db, 'endpoints', { record: 'TEXT', validation: 'TEXT', applied: 'TEXT' });
    addColumns(db, 'mock_routes', { validation: 'TEXT' });
    addColumns(db, 'funnel_state', { provider: 'TEXT' });
  },
  10: (db) => {
    // Finds the scenarios of one route without reading every stored body.
    db.exec('CREATE INDEX IF NOT EXISTS idx_scenarios_route ON scenarios(endpoint_id, route_id, position)');
  },
  11: (db) => addColumns(db, 'agent_approvals', { arguments: 'TEXT', repeatable: 'INTEGER NOT NULL DEFAULT 0' }),
  // Tests, the environments they run in, and what happened each time.
  12: (db) => db.exec(`
    CREATE TABLE IF NOT EXISTS tests (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name TEXT NOT NULL, suite TEXT NOT NULL DEFAULT '',
      definition TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, every_minutes INTEGER, next_run_at INTEGER, position INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1, limits TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (workspace_id, name)
    );
    CREATE TABLE IF NOT EXISTS test_environments (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name TEXT NOT NULL, variables TEXT NOT NULL,
      limits TEXT, position INTEGER NOT NULL DEFAULT 0, UNIQUE (workspace_id, name)
    );
    CREATE TABLE IF NOT EXISTS test_runs (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, trigger TEXT NOT NULL, label TEXT, status TEXT NOT NULL,
      environment TEXT, message TEXT, started_at INTEGER NOT NULL, finished_at INTEGER, duration_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_test_runs ON test_runs(workspace_id, started_at);
    CREATE TABLE IF NOT EXISTS test_results (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE, test_id TEXT, name TEXT NOT NULL, suite TEXT NOT NULL DEFAULT '', row_label TEXT,
      position INTEGER NOT NULL, status TEXT NOT NULL, message TEXT, tries INTEGER NOT NULL DEFAULT 0, started_at INTEGER, duration_ms INTEGER, detail TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_test_results_run ON test_results(run_id, position);
    CREATE INDEX IF NOT EXISTS idx_test_results_test ON test_results(test_id, started_at);
  `),
  // Workflows: tests that run one after another, on a canvas with what they call.
  13: (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', board TEXT NOT NULL,
      limits TEXT, every_minutes INTEGER, next_run_at INTEGER, version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (workspace_id, name)
    )`);
    addColumns(db, 'test_runs', { workflow_id: 'TEXT' });
    addColumns(db, 'test_results', { node_id: 'TEXT' });
    db.exec('CREATE INDEX IF NOT EXISTS idx_test_runs_workflow ON test_runs(workflow_id, started_at)');
  },
};
const SCHEMA_VERSION = Math.max(...Object.keys(MIGRATIONS).map(Number));
const KEPT_BACKUPS = 3;

function addColumns(db, table, columns) {
  const present = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  for (const [name, type] of Object.entries(columns)) {
    if (!present.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

function currentVersion(db) {
  const tracked = db.prepare('PRAGMA user_version').get().user_version;
  if (tracked) return tracked;
  // Databases from before user_version was used: anything up to 5, or empty.
  return db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='endpoints'").get() ? 5 : 0;
}

// Writes a consistent copy next to the database and keeps the latest few.
export function backupDb(db, dbPath, label) {
  if (!dbPath || dbPath === ':memory:') return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = `${dbPath}.backup-${label}-${stamp}`;
  db.prepare('VACUUM INTO ?').run(file);
  chmodSync(file, 0o600);
  const prefix = `${basename(dbPath)}.backup-`;
  const old = readdirSync(dirname(dbPath)).filter((name) => name.startsWith(prefix))
    .map((name) => ({ name, at: statSync(join(dirname(dbPath), name)).mtimeMs }))
    .sort((x, y) => y.at - x.at).slice(KEPT_BACKUPS);
  for (const { name } of old) unlinkSync(join(dirname(dbPath), name));
  return file;
}

export function openDb(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  // Requests may carry credentials, so the file is private to its owner.
  if (dbPath !== ':memory:') { try { chmodSync(dbPath, 0o600); } catch { /* not supported on this file system */ } }
  db.exec('PRAGMA busy_timeout = 1000');
  const from = currentVersion(db);
  if (from > SCHEMA_VERSION) {
    db.close();
    throw new Error(`The database ${dbPath} was written by a newer version (schema ${from}, this one supports ${SCHEMA_VERSION}). Update Sidegate, or restore a backup from the same folder.`);
  }
  if (from === 0) db.exec('PRAGMA auto_vacuum = INCREMENTAL');
  db.exec('PRAGMA journal_mode = WAL');
  // In WAL mode NORMAL cannot corrupt the file; only the last commits before a
  // power cut are at risk.
  db.exec('PRAGMA synchronous = NORMAL');
  if (from > 0 && from < SCHEMA_VERSION) backupDb(db, dbPath, `v${from}`);

  // Rebuilding a referenced table with foreign keys on would cascade deletes.
  db.exec('PRAGMA foreign_keys = OFF');
  // These look at the shape of old tables, so they must not see newer ones.
  if (from < 6) { migrateMatchRulesV2(db); migrateEndpointPathMode(db); migrateRealtimeV5(db); }
  db.exec(SCHEMA);
  for (let version = Math.max(from, 5) + 1; version <= SCHEMA_VERSION; version++) {
    db.exec('BEGIN IMMEDIATE');
    try {
      MIGRATIONS[version](db);
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      db.close();
      throw new Error(`Could not update the database to schema ${version}: ${error.message}. Nothing was changed.`, { cause: error });
    }
  }
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('schema_version', String(SCHEMA_VERSION));

  // Preparing is a large share of the cost of small statements: do it once.
  const prepare = db.prepare.bind(db);
  const cache = new Map();
  db.prepare = (sql) => {
    let statement = cache.get(sql);
    if (!statement) {
      statement = prepare(sql);
      if (cache.size < 500) cache.set(sql, statement);
    }
    return statement;
  };

  ensureDefaults(db);
  return db;
}

// v1 -> v2: match_rules.when_field only allowed header/body/query, and had no
// enabled flag. SQLite can't ALTER a CHECK constraint directly, so an
// existing table is rebuilt (create-new, copy, drop, rename) inside one
// transaction — atomic, and a no-op on a database that doesn't have the
// table yet (schema.sql below creates it fresh with the new shape) or that
// was already migrated.
function migrateMatchRulesV2(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='match_rules'").get();
  if (!row || row.sql.includes("'method'")) return; // no table yet, or already migrated
  db.exec('BEGIN');
  try {
    db.exec(`CREATE TABLE match_rules_v2 (
      id               TEXT PRIMARY KEY,
      endpoint_id      TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
      when_field       TEXT NOT NULL CHECK (when_field IN ('header','body','query','method','path')),
      key              TEXT NOT NULL DEFAULT '',
      op               TEXT NOT NULL DEFAULT 'equals',
      value            TEXT NOT NULL DEFAULT '',
      then_scenario_id TEXT REFERENCES scenarios(id) ON DELETE CASCADE,
      position         INTEGER NOT NULL DEFAULT 0,
      enabled          INTEGER NOT NULL DEFAULT 1
    )`);
    db.exec(
      'INSERT INTO match_rules_v2(id,endpoint_id,when_field,key,op,value,then_scenario_id,position) ' +
      'SELECT id,endpoint_id,when_field,key,op,value,then_scenario_id,position FROM match_rules'
    );
    db.exec('DROP TABLE match_rules');
    db.exec('ALTER TABLE match_rules_v2 RENAME TO match_rules');
    db.exec('CREATE INDEX IF NOT EXISTS idx_match_rules_ep ON match_rules(endpoint_id, position)');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}


function migrateEndpointPathMode(db) {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='endpoints'").get();
  if (!table) return;
  const cols = db.prepare("PRAGMA table_info(endpoints)").all().map((r) => r.name);
  if (!cols.includes('path_mode')) {
    db.exec("ALTER TABLE endpoints ADD COLUMN path_mode TEXT NOT NULL DEFAULT 'exact'");
  }
  if (!cols.includes('allowed_methods')) {
    db.exec('ALTER TABLE endpoints ADD COLUMN allowed_methods TEXT');
  }
}

// v4 -> v5: protocol-aware endpoints retain the existing `type` axis
// (inspector/mock) and add an independent transport axis. ALTER TABLE is
// sufficient here because the new fields have safe defaults; existing HTTP
// endpoint rows therefore keep their exact runtime behavior.
function migrateRealtimeV5(db) {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='endpoints'").get();
  if (!table) return;
  const cols = db.prepare('PRAGMA table_info(endpoints)').all().map((r) => r.name);
  if (!cols.includes('protocol')) {
    db.exec("ALTER TABLE endpoints ADD COLUMN protocol TEXT NOT NULL DEFAULT 'http'");
  }
  if (!cols.includes('config_realtime')) {
    db.exec('ALTER TABLE endpoints ADD COLUMN config_realtime TEXT');
  }
}

function ensureDefaults(db) {
  const now = Date.now();

  // At least one workspace must always exist.
  const wsCount = db.prepare('SELECT COUNT(*) AS n FROM workspaces').get().n;
  if (wsCount === 0) {
    const id = newId('ws');
    db.prepare(
      'INSERT INTO workspaces(id,name,icon,color,position,created_at) VALUES(?,?,?,?,?,?)'
    ).run(id, 'Sidegate', 'box', '#edecec', 0, now);
    setAppState(db, 'active_workspace', id);
  }

  // Singleton funnel state row.
  const fs = db.prepare('SELECT COUNT(*) AS n FROM funnel_state WHERE id=1').get().n;
  if (fs === 0) {
    db.prepare(
      'INSERT INTO funnel_state(id,active,since,base_url,region,machine,ingest_port,updated_at,last_error) ' +
      'VALUES(1,0,NULL,NULL,NULL,NULL,NULL,?,NULL)'
    ).run(now);
  }

  // Default UI prefs.
  if (getAppState(db, 'active_workspace') == null) {
    const first = db.prepare('SELECT id FROM workspaces ORDER BY position, created_at LIMIT 1').get();
    if (first) setAppState(db, 'active_workspace', first.id);
  }
  if (getAppState(db, 'sidebar_collapsed') == null) setAppState(db, 'sidebar_collapsed', '0');
}

export function getAppState(db, key) {
  const row = db.prepare('SELECT value FROM app_state WHERE key=?').get(key);
  return row ? row.value : null;
}

export function setAppState(db, key, value) {
  db.prepare(
    'INSERT INTO app_state(key,value) VALUES(?,?) ' +
    'ON CONFLICT(key) DO UPDATE SET value=excluded.value'
  ).run(key, String(value));
}

const VERSION_TEXT = String(SCHEMA_VERSION);
export { VERSION_TEXT as SCHEMA_VERSION, slugify };
