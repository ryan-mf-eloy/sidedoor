// `sidedoor` command. Each command loads only what it needs.
import './lib/quiet.js';
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const HELP = `Usage: sidedoor [command] [options]

Commands:
  start            Start Sidedoor (default)
  seed             Load demo data into an empty database
  backup           Copy the database next to itself
  mcp              Connect an AI agent over stdin/stdout (started by the agent)
  mcp install --client <id>    Add Sidedoor to an agent, for example claude-code
  mcp uninstall --client <id>  Remove it again
  mcp clients      List supported agents
  mcp list         List connected agents
  mcp stop         Pause every agent (resume in the app)
  mcp doctor       Check the connection

Options:
  --port <n>         Admin UI and API port (4600)
  --ingest-port <n>  Webhook and mock port (4601)
  --db <path>        Database file, or :memory:
  --open             Open the UI in the browser
  --client <id>      Agent, for mcp commands
  --dry-run          Show the change without making it
  --no-autostart     Do not start Sidedoor from mcp
  -v, --version      Show the version
  -h, --help         Show this help
`;

const print = (text) => process.stdout.write(`${text}\n`);
function fail(message) { process.stderr.write(`${message}\n`); process.exit(1); }

export function version() {
  return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
}

function port(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) fail(`${name} must be a port number from 0 to 65535`);
  return n;
}

function openBrowser(url) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        port: { type: 'string' }, 'ingest-port': { type: 'string' }, db: { type: 'string' }, open: { type: 'boolean' },
        reset: { type: 'boolean' }, client: { type: 'string' }, name: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'no-autostart': { type: 'boolean' }, version: { type: 'boolean', short: 'v' }, help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) { fail(`${error.message}\n\n${HELP}`); }
  const { values, positionals } = parsed;
  if (values.version) return print(version());
  if (values.help) return print(HELP);
  if (values.db) process.env.SIDEDOOR_DB = values.db;
  if (values.port != null) process.env.SIDEDOOR_PORT = String(port(values.port, '--port'));
  if (values['ingest-port'] != null) process.env.SIDEDOOR_INGEST_PORT = String(port(values['ingest-port'], '--ingest-port'));

  const command = positionals[0] || 'start';
  if (command === 'start') {
    const { boot } = await import('./server.js');
    const app = await boot();
    if (values.open) openBrowser(`http://localhost:${app.ctx.adminPort}`);
    return;
  }
  if (command === 'seed') { await import('./seed.js'); return; }
  if (command === 'backup') {
    const [{ loadConfig }, { openDb, backupDb }] = await Promise.all([import('./config.js'), import('./db.js')]);
    const { dbPath } = loadConfig();
    const db = openDb(dbPath);
    const file = backupDb(db, dbPath, 'manual');
    db.close();
    return print(file || 'An in-memory database cannot be backed up');
  }
  if (command === 'mcp') { const { mcpCommand } = await import('./mcp/cli.js'); return mcpCommand(positionals[1], values, { print, fail }); }
  fail(`Unknown command: ${command}\n\n${HELP}`);
}
