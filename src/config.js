// Central configuration, resolved from environment with sensible defaults.
// Everything is overridable so tests can boot isolated instances.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function int(v, dflt) {
  const n = parseInt(v, 10);
  return Number.isInteger(n) ? n : dflt;
}

// Per-user data folder of the operating system. An installed package may be
// replaced or cleaned at any time, so nothing is kept inside it.
export function dataDir(env = process.env) {
  if (env.SIDEDOOR_HOME) return env.SIDEDOOR_HOME;
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Sidedoor');
  if (process.platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Sidedoor');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'sidedoor');
}

function defaultDbPath(env) {
  // A database from an earlier version, in the folder it was started from.
  const legacy = join(ROOT, 'sidedoor.db');
  return existsSync(legacy) ? legacy : join(dataDir(env), 'sidedoor.db');
}

export function loadConfig(overrides = {}) {
  const env = process.env;
  return {
    // Admin UI + REST API — bound to localhost only, never funnelled.
    adminHost: env.SIDEDOOR_HOST || '127.0.0.1',
    adminPort: int(env.SIDEDOOR_PORT, 4600),

    // Password for the admin UI and API. Optional on localhost; when the admin
    // listener is reachable from elsewhere one is created on first start.
    adminToken: env.SIDEDOOR_ADMIN_TOKEN || '',

    // Ingest runtime — the only surface Tailscale Funnel exposes.
    ingestHost: env.SIDEDOOR_INGEST_HOST || '0.0.0.0',
    ingestPort: int(env.SIDEDOOR_INGEST_PORT, 4601),

    // SQLite database file. ':memory:' for ephemeral/test instances.
    dbPath: env.SIDEDOOR_DB || defaultDbPath(env),

    // Static assets (the SPA).
    publicDir: join(ROOT, 'public'),

    // Max ingest body captured (bytes). Larger requests get 413.
    maxBodyBytes: int(env.SIDEDOOR_MAX_BODY, 5 * 1024 * 1024),

    // Bytes of request bodies held in memory at once, across all requests.
    maxInflightBytes: int(env.SIDEDOOR_MAX_INFLIGHT, 128 * 1024 * 1024),

    // Set when a reverse proxy that sets X-Forwarded-* is in front of ingest.
    trustProxy: env.SIDEDOOR_TRUST_PROXY === '1' || env.SIDEDOOR_TRUST_PROXY === 'true',

    // Extra host names the admin UI may be opened with (comma separated).
    allowedHosts: String(env.SIDEDOOR_ALLOWED_HOSTS || '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean),

    // Absolute process-wide WebSocket/Socket.IO frame ceiling. Individual
    // endpoints can only choose a smaller value in their realtime settings.
    maxRealtimeFrameBytes: int(env.SIDEDOOR_MAX_REALTIME_FRAME, 16 * 1024 * 1024),

    // Path to the tailscale CLI.
    tailscaleBin: env.SIDEDOOR_TAILSCALE_BIN || 'tailscale',

    // Background funnel-status poll interval (ms). 0 disables polling.
    funnelPollMs: int(env.SIDEDOOR_FUNNEL_POLL_MS, 10000),

    root: ROOT,
    ...overrides,
  };
}

// The public base host shown for endpoint URLs when the funnel is off:
// a plain localhost origin pointing at the ingest port.
export function localBase(config) {
  const host = config.ingestHost === '0.0.0.0' ? 'localhost' : config.ingestHost;
  return `http://${host}:${config.ingestPort}`;
}
