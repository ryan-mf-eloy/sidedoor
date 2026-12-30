// `sidegate` command. Each command loads only what it needs.
import './lib/quiet.js';
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const HELP = `Usage: sidegate [command] [options]

Commands:
  start            Start Sidegate (default)
  seed             Load demo data into an empty database
  backup           Copy the database next to itself
  apply [file]     Create or update endpoints from sidegate.yaml
  export [file]    Write the endpoints as a configuration file
  import <file>    Create a mock from OpenAPI, Postman, HAR or curl
  send <provider> [event] --to <slug or address>   Send a provider event
  test [name…]     Run tests: of the running app, or of a file with --file
  mcp              Connect an AI agent over stdin/stdout (started by the agent)
  mcp install --client <id>    Add Sidegate to an agent, for example claude-code
  mcp uninstall --client <id>  Remove it again
  mcp clients      List supported agents
  mcp list         List connected agents
  mcp stop         Pause every agent (resume in the app)
  mcp doctor       Check the connection

Options:
  --port <n>         Admin UI and API port (4600)
  --ingest-port <n>  Webhook and mock port (4601)
  --db <path>        Database file, or :memory:
  --config <file>    Apply this file when starting
  --open             Open the UI in the browser
  --client <id>      Agent, for mcp commands
  --dry-run          Show the change without making it
  --prune            With apply: delete endpoints the file does not have
  --no-autostart     Do not start Sidegate from mcp

Options of test:
  --file <file>      Run the tests of this file in a Sidegate of their own
  --suite <name>     Only this suite (may be repeated)
  --tag <name>       Only tests with this tag (may be repeated)
  --workflow <name>  Run this workflow: its tests in their order
  --env <name>       Environment to use
  --var <name=value> Set a variable (may be repeated)
  --start <command>  Start your app before the tests and stop it afterwards
  --wait-for <url>   Begin when this address answers
  --wait-seconds <n> How long to wait for it (60)
  --reporter <name>  pretty, junit, json or html
  --out <file>       Write the report to a file
  --bail             Stop after the first test that fails
  --verbose          Show the steps of tests that passed too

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

// For CI: the app only counts as started once the whole file is in place.
async function applyAtStart(app, file) {
  const { appRequest, describeProblem, variablesIn } = await import('./commands.js');
  try {
    const text = readFileSync(file, 'utf8');
    const done = await appRequest(`http://127.0.0.1:${app.ctx.adminPort}`, 'POST', '/config/apply', { text, variables: variablesIn(text) });
    if (done.problems.length) throw new Error(done.problems.map(describeProblem).join('\n'));
    print(`Applied ${file}`);
  } catch (error) {
    await app.close();
    fail(`Could not apply ${file}: ${error.message}`);
  }
}

export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        port: { type: 'string' }, 'ingest-port': { type: 'string' }, db: { type: 'string' }, open: { type: 'boolean' },
        reset: { type: 'boolean' }, client: { type: 'string' }, config: { type: 'string' }, prune: { type: 'boolean' }, to: { type: 'string' }, name: { type: 'string' },
        file: { type: 'string' }, suite: { type: 'string', multiple: true }, tag: { type: 'string', multiple: true }, workflow: { type: 'string' }, env: { type: 'string' }, var: { type: 'string', multiple: true }, start: { type: 'string' }, 'wait-for': { type: 'string' }, 'wait-seconds': { type: 'string' }, reporter: { type: 'string' }, out: { type: 'string' }, bail: { type: 'boolean' }, verbose: { type: 'boolean' },
        'dry-run': { type: 'boolean' }, 'no-autostart': { type: 'boolean' }, version: { type: 'boolean', short: 'v' }, help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    // For tests, 1 means that one failed.
    if (argv[0] === 'test') { process.stderr.write(`${error.message}\nSee: sidegate --help\n`); process.exit(2); }
    fail(`${error.message}\n\n${HELP}`);
  }
  const { values, positionals } = parsed;
  if (values.version) return print(version());
  if (values.help) return print(HELP);
  if (values.db) process.env.SIDEGATE_DB = values.db;
  if (values.port != null) process.env.SIDEGATE_PORT = String(port(values.port, '--port'));
  if (values['ingest-port'] != null) process.env.SIDEGATE_INGEST_PORT = String(port(values['ingest-port'], '--ingest-port'));

  const command = positionals[0] || 'start';
  if (command === 'start') {
    const { boot } = await import('./server.js');
    const app = await boot();
    if (values.config) await applyAtStart(app, values.config);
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
  if (['apply', 'export', 'import', 'send'].includes(command)) { const { run } = await import('./commands.js'); return run(command, positionals.slice(1), values, { print, fail }); }
  if (command === 'test') { const { testCommand } = await import('./tests/cli.js'); return testCommand(positionals.slice(1), values, { print, fail }); }
  if (command === 'mcp') { const { mcpCommand } = await import('./mcp/cli.js'); return mcpCommand(positionals[1], values, { print, fail }); }
  fail(`Unknown command: ${command}\n\n${HELP}`);
}
