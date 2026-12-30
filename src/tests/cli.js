// `sidegate test`: runs tests of the app that is open, or of a file with an app of
// its own that exists only for the run. For people and for CI.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { appRequest, describeProblem, variablesIn } from '../commands.js';
import { findApp } from '../mcp/bridge.js';
import { lines, spent, titleOf } from './report.js';

const FORMATS = ['pretty', 'json', 'junit', 'html'];
const SIGNALS = process.platform === 'win32' ? ['SIGINT', 'SIGTERM'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
const FILES = ['sidegate.yaml', 'sidegate.yml'];
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
class Problem extends Error {}

// The app under test, started with the run and stopped with it.
function startProgram(command) {
  const child = spawn(command, { shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let output = '';
  const keep = (data) => { output = (output + data).slice(-20_000); };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const program = { output: () => output, ended: null, kill: () => { try { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']); else process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } }, stop: async () => {
    if (process.platform === 'win32') { if (program.ended === null) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f']); return; }
    // The shell may be gone while what it started goes on: the whole group is asked.
    const signal = (name) => { try { process.kill(-child.pid, name); return true; } catch { return false; } };
    if (!signal('SIGTERM')) return;
    for (let i = 0; i < 50; i++) { await sleep(100); if (!signal(0)) return; }
    signal('SIGKILL');
  } };
  child.on('exit', (code, signal) => { program.ended = code ?? signal; });
  child.on('error', (error) => { program.ended = error.message; });
  return program;
}
async function waitFor(url, program, seconds) {
  for (const until = Date.now() + seconds * 1000; Date.now() < until;) {
    // One that ends well may have left the app in the background, as Docker does.
    if (program && program.ended !== null && program.ended !== 0) throw new Problem(`The program ended before it answered (${program.ended}):\n${program.output()}`);
    try { const res = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' }); await res.body?.cancel(); if (res.status < 500) return; } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Problem(`${url} did not answer in ${seconds} seconds${program ? `. What the program said:\n${program.output()}` : ''}`);
}

export async function testCommand(names, values, { print }) {
  const reporter = values.reporter || 'pretty';
  if (values.workflow && (names.length || values.suite || values.tag)) { process.stderr.write('Use --workflow by itself: it says which tests run, and in which order\n'); process.exitCode = 2; return; }
  if (!FORMATS.includes(reporter)) { process.stderr.write(`--reporter must be one of: ${FORMATS.join(', ')}\n`); process.exitCode = 2; return; }
  const note = (text) => (reporter === 'pretty' || values.out ? print(text) : process.stderr.write(`${text}\n`));
  let app = null;
  let program = null;
  let running = null; // { base, id }
  let starting = null; // the answer that will say its id
  const stop = async () => { if (program) await program.stop(); if (app) await app.close(); };
  let stopping = false;
  // First the run, whose clean-up still needs the app, then the app.
  const halt = async () => {
    if (starting) await starting.catch(() => {});
    if (running) {
      const { base, id } = running;
      await appRequest(base, 'POST', `/test-runs/${id}/cancel`, {}).catch(() => {});
      for (let i = 0; i < 175 && !(await appRequest(base, 'GET', `/test-runs/${id}`).catch(() => ({ finishedAt: 1 }))).finishedAt; i++) await sleep(200);
    }
    await stop();
  };
  const interrupted = () => { if (stopping) { if (program) program.kill(); process.exit(130); } stopping = true; process.stderr.write('Stopping, and cleaning up. Again to leave at once.\n'); halt().finally(() => process.exit(130)); };
  for (const name of SIGNALS) process.on(name, interrupted);
  // A terminal that was closed cannot be written to, which is no reason to leave things running.
  for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
  try {
    let file = values.file;
    if (file && values.port) throw new Problem('Use --file or --port, not both: the tests of a file run in an app of their own');
    let base = file ? null : await findApp({ autostart: false, ...(values.port ? { url: `http://127.0.0.1:${values.port}` } : {}) });
    if (!base && !file && values.port) throw new Problem(`No Sidegate answers at port ${values.port}`);
    if (!base && !file) file = FILES.find((name) => existsSync(name));
    if (!base && !file) throw new Problem('Sidegate is not running and there is no sidegate.yaml here. Start it with: sidegate start\nor say which file has the tests: sidegate test --file <file>');
    if (file) {
      let text;
      try { text = readFileSync(file, 'utf8'); } catch (error) { throw new Problem(`Cannot read ${file}: ${error.message}`); }
      const { createApp } = await import('../server.js');
      app = createApp({ dbPath: ':memory:', adminPort: 0, adminHost: '127.0.0.1', funnelPollMs: 0, adminToken: '' });
      await app.start();
      base = `http://127.0.0.1:${app.ctx.adminPort}`;
      const done = await appRequest(base, 'POST', '/config/apply', { text, variables: variablesIn(text) });
      if (done.problems.length) throw new Problem(done.problems.map(describeProblem).join('\n'));
      note(`${file}: mocks and webhooks at http://localhost:${app.ctx.ingestPort}`);
      for (const name of done.missingVariables) note(`! ${name} is not set`);
    }
    if (values.start) program = startProgram(values.start);
    if (values['wait-for']) await waitFor(values['wait-for'], program, Number(values['wait-seconds']) || 60);

    const variables = Object.fromEntries((values.var || []).map((pair) => { const at = pair.indexOf('='); if (at < 1) throw new Problem(`--var needs name=value, not "${pair}"`); return [pair.slice(0, at), pair.slice(at + 1)]; }));
    // Stopped while the app was starting: then no test begins.
    if (stopping) return;
    starting = appRequest(base, 'POST', '/test-runs', { ...(values.workflow ? { workflow: values.workflow } : {}), ...(names.length ? { names } : {}), ...(values.suite ? { suites: values.suite } : {}), ...(values.tag ? { tags: values.tag } : {}), ...(values.env ? { environment: values.env } : {}), variables, bail: !!values.bail, trigger: 'cli' }).then((begun) => { running = { base, id: begun.id }; return begun; });
    const run = await starting;

    let current;
    const told = new Set();
    for (;;) {
      current = await appRequest(base, 'GET', `/test-runs/${run.id}`);
      if (reporter === 'pretty') {
        for (const result of current.results) {
          if (told.has(result.id) || ['queued', 'running'].includes(result.status)) continue;
          told.add(result.id);
          if (result.status === 'not_run') { print(`· ${titleOf(result)}: not run${result.message ? ` (${result.message})` : ''}`); continue; }
          print(`${result.status === 'passed' ? '✓' : '✗'} ${titleOf(result)} (${spent(result.durationMs)}${result.tries > 1 ? `, ${result.tries} tries` : ''})`);
          if (result.status !== 'failed' && !values.verbose) continue;
          for (const line of lines(await appRequest(base, 'GET', `/test-results/${result.id}`))) print(`    ${line}`);
        }
      }
      if (current.finishedAt || stopping) break;
      await sleep(150);
    }
    if (stopping) return;
    running = null;
    const count = (status) => current.results.filter((result) => result.status === status).length;
    const report = reporter === 'pretty' ? null : await appRequest(base, 'GET', `/test-runs/${run.id}/report?format=${reporter}`);
    const written = report && (typeof report === 'string' ? report : `${JSON.stringify(report, null, 2)}\n`);
    if (written && values.out) { writeFileSync(values.out, written); print(`Written to ${values.out}`); } else if (written) process.stdout.write(written);
    note(`\n${count('passed')} passed, ${count('failed')} failed${count('not_run') ? `, ${count('not_run')} not run` : ''} in ${spent(current.durationMs)}${current.environment ? ` · ${current.environment}` : ''}`);
    if (current.status !== 'passed') process.exitCode = 1;
  } catch (error) {
    if (stopping) return;
    // 1 says a test failed; 2 says they could not be run at all.
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  } finally {
    if (!stopping) { for (const name of SIGNALS) process.removeListener(name, interrupted); await stop(); }
  }
}
