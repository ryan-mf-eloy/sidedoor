// Tests over the API, in files, on the command line and on a schedule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootTestApp, api } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/sidegate.js', import.meta.url));
const boot = async (t, o) => { const app = await bootTestApp(o); t.after(() => app.close()); return app; };
const ok = async (app, ...args) => { const { status, json } = await api(app, ...args); assert.equal(status, 200, JSON.stringify(json)); return json; };
const run = (app, body) => ok(app, 'POST', '/test-runs', { wait: true, ...body });
const wait = (ms) => ({ wait: ms });

test('tests are created, changed, found and run over the API', async (t) => {
  const app = await boot(t);
  const made = await ok(app, 'POST', '/tests', { name: 'One', suite: 'S', tags: ['fast'], steps: [{ wait: '1ms' }, { set: { a: 1 } }] });
  assert.equal(made.steps[0].type, 'wait');
  assert.match(made.steps[0].id, /^[\w-]{8}$/);
  assert.equal((await api(app, 'POST', '/tests', { name: 'one', steps: [] })).status, 409);
  const wrong = await api(app, 'POST', '/tests', { name: 'Two', steps: [{ request: 'GET' }, { wait: 'x' }] });
  assert.equal(wrong.status, 400);
  assert.deepEqual(Object.keys(wrong.json.fields), ['steps.1.ms']);
  // Only what is sent changes, and not on top of a change made elsewhere.
  const changed = await ok(app, 'PATCH', `/tests/${made.id}`, { description: 'x', baseVersion: made.version });
  assert.deepEqual(changed.steps, made.steps);
  assert.equal((await api(app, 'PATCH', `/tests/${made.id}`, { description: 'y', baseVersion: made.version })).status, 409);
  const copy = await ok(app, 'POST', `/tests/${made.id}/duplicate`);
  assert.equal(copy.name, 'One copy');
  await ok(app, 'POST', '/tests', { name: 'Fails', suite: 'Other', tags: 'slow', steps: [{ check: { 'variable.x': 1 } }] });
  await ok(app, 'POST', '/tests', { name: 'Off', enabled: false, steps: [{ check: { 'variable.x': 1 } }] });

  const all = await run(app, {});
  assert.deepEqual([all.status, all.total, all.passed, all.failed], ['failed', 3, 2, 1]);
  assert.equal((await run(app, { suites: ['s'] })).total, 2);
  assert.equal((await run(app, { tags: ['FAST'] })).status, 'passed');
  assert.equal((await run(app, { names: ['off'], variables: { x: 1 } })).status, 'passed');
  assert.equal((await run(app, { names: ['Fails', 'One'], bail: true })).results[1].status, 'not_run');
  assert.equal((await run(app, { definition: { name: 'Draft', steps: [wait(1)] } })).results[0].testId, null);
  assert.equal((await api(app, 'POST', '/test-runs', { tags: ['none'] })).status, 400);
  assert.equal((await api(app, 'POST', '/test-runs', { names: ['none'] })).status, 404);
  assert.equal((await api(app, 'POST', '/test-runs', { environment: 'none' })).status, 400);

  const { tests } = await ok(app, 'GET', '/tests');
  const row = tests.find((item) => item.name === 'Fails');
  assert.equal(row.last.status, 'failed');
  assert.deepEqual(row.recent, ['failed', 'failed']);
  const [latest] = await ok(app, 'GET', `/test-runs?test=${made.id}&limit=1`);
  const detail = await ok(app, 'GET', `/test-runs/${latest.id}`);
  assert.equal((await ok(app, 'GET', `/test-results/${detail.results[0].id}`)).steps.length, 1);
  for (const [format, sign] of [['html', '<!doctype html>'], ['junit', '<?xml'], ['json', '{']]) {
    const res = await fetch(`${app.adminUrl}/__sd/api/test-runs/${all.id}/report?format=${format}`);
    assert.match(res.headers.get('content-disposition'), /^attachment; filename="tests-/);
    assert.ok((await res.text()).startsWith(sign));
  }
  assert.equal((await api(app, 'GET', `/test-runs/${all.id}/report?format=pdf`)).status, 400);
  await ok(app, 'DELETE', `/test-runs/${all.id}`);
  await ok(app, 'DELETE', `/tests/${made.id}`);
  for (const path of [`/tests/${made.id}`, `/test-runs/${all.id}`, '/test-results/x']) assert.equal((await api(app, 'GET', path)).status, 404);
});

test('runs wait for each other, can be stopped, and tell who watches', async (t) => {
  const app = await boot(t);
  const seen = [];
  app.events.on((type, data) => { if (type === 'test_run') seen.push([data.run.label, data.run.status]); if (type === 'test_progress') seen.push(data.steps.map((s) => s.status)); });
  const slow = await ok(app, 'POST', '/test-runs', { definition: { name: 'Slow', steps: [wait('20s')], cleanup: [{ set: { done: 1 } }] } });
  const next = await ok(app, 'POST', '/test-runs', { definition: { name: 'Next', steps: [wait(1)] } });
  await new Promise((resolve) => { setTimeout(resolve, 250); });
  assert.equal((await ok(app, 'GET', `/test-runs/${slow.id}`)).status, 'running');
  assert.equal((await ok(app, 'GET', `/test-runs/${next.id}`)).status, 'queued');
  assert.equal((await api(app, 'DELETE', `/test-runs/${slow.id}`)).status, 409);
  await ok(app, 'POST', `/test-runs/${slow.id}/cancel`);
  await app.ctx.tests.wait(next.id);
  const stopped = await ok(app, 'GET', `/test-runs/${slow.id}`);
  assert.equal(stopped.status, 'canceled');
  assert.equal((await ok(app, 'GET', `/test-results/${stopped.results[0].id}`)).cleanup[0].status, 'passed');
  assert.equal((await ok(app, 'GET', `/test-runs/${next.id}`)).status, 'passed');
  assert.ok(seen.some((item) => item[0] === 'running'), 'progress of the steps');
  assert.deepEqual(seen.filter((item) => item[0] === 'Next').map((item) => item[1]), ['queued', 'running', 'running', 'passed']);
});

test('a failing test is tried again when it says so, and marked as unstable', async (t) => {
  const app = await boot(t);
  await ok(app, 'POST', '/endpoints', { type: 'mock', name: 'M', slug: 'm', method: 'GET', path: '/', mode: 'sequence', scenarios: [{ name: 'A', status: 500 }, { name: 'B', status: 200 }] });
  const done = await run(app, { definition: { name: 'Shaky', retries: 2, steps: [{ request: 'GET {{sidegate}}/m' }] } });
  assert.equal(done.status, 'passed');
  assert.equal(done.results[0].tries, 2);
  assert.equal((await ok(app, 'GET', `/test-results/${done.results[0].id}`)).flaky, true);
});

test('environments keep their secrets and choose what runs use', async (t) => {
  const app = await boot(t);
  const local = await ok(app, 'POST', '/test-environments', { name: 'Local', variables: [{ name: 'url', value: 'http://a.test' }, { name: 'key', value: 'top-secret', secret: true }] });
  const other = await ok(app, 'POST', '/test-environments', { name: 'Other', variables: [{ name: 'url', value: 'http://b.test' }] });
  assert.equal(local.variables[1].value, '••••••••');
  assert.ok(!JSON.stringify(await ok(app, 'GET', '/tests')).includes('top-secret'));
  // Sent back as it was read, renamed or not, the value stays.
  await ok(app, 'PATCH', `/test-environments/${local.id}`, { variables: [{ name: 'url', value: 'http://a2.test' }, { name: 'apiKey', value: '••••••••', secret: true }] });
  assert.equal(app.ctx.tests.store.environment(local.id).variables[1].value, 'top-secret');
  assert.equal((await api(app, 'POST', '/test-environments', { name: 'Bad', variables: [{ name: 'a b', value: 1 }] })).json.fields['variables.0.name'] !== undefined, true);
  assert.equal((await api(app, 'POST', '/test-environments', { name: 'local', variables: [] })).status, 409);
  const definition = { name: 'D', steps: [{ check: { 'variable.url': 'http://a2.test' } }] };
  assert.equal((await run(app, { definition })).status, 'passed', 'the first environment is the active one');
  assert.equal((await run(app, { definition, environment: 'other' })).status, 'failed');
  await ok(app, 'PUT', '/test-environments/active', { id: other.id });
  assert.equal((await run(app, { definition })).status, 'failed');
  assert.equal((await run(app, { definition, variables: { url: 'http://a2.test' } })).status, 'passed');
  await ok(app, 'DELETE', `/test-environments/${other.id}`);
  assert.equal((await ok(app, 'GET', '/tests')).environmentId, null);
});

test('scheduled tests run on their own and only once per interval', async (t) => {
  const app = await boot(t);
  const made = await ok(app, 'POST', '/tests', { name: 'Often', everyMinutes: 5, steps: [wait(1)] });
  assert.ok(made.nextRunAt > Date.now() + 200_000);
  const { tests } = app.ctx;
  tests.tick(Date.now());
  assert.equal((await ok(app, 'GET', '/test-runs')).length, 0);
  tests.tick(made.nextRunAt + 86_400_000);
  tests.tick(made.nextRunAt + 86_400_001);
  tests.tick(made.nextRunAt + 86_400_000 + 600_000); // due again, but still waiting
  const runs = await ok(app, 'GET', '/test-runs');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].trigger, 'schedule');
  await tests.wait(runs[0].id);
});

test('captured traffic and examples become tests', async (t) => {
  const app = await boot(t);
  await ok(app, 'POST', '/endpoints', { type: 'inspector', name: 'Hook', slug: 'hook' });
  await ok(app, 'POST', '/endpoints', { type: 'mock', name: 'Pay', slug: 'pay', path: '/charges', method: 'POST' });
  const post = (path, body) => fetch(`${app.ingestUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer private' }, body: JSON.stringify(body) });
  await post('/hook', { id: 'evt_1', type: 'order.paid', data: { amount: 10 } });
  await post('/pay/charges', { amount: 4990, currency: 'brl', created_at: 'x' });
  const ids = [];
  for (const slug of ['pay', 'hook']) ids.push(app.store.listRequests({ endpointId: app.store.getEndpointBySlug(slug).id })[0].id);
  const made = await ok(app, 'POST', '/tests/from-requests', { requestIds: ids });
  assert.deepEqual(made.steps.map((s) => s.type), ['event', 'expect']);
  assert.deepEqual(made.steps[1].where.map((r) => r.key), ['amount', 'currency']);
  assert.ok(!JSON.stringify(made).includes('private'));
  assert.equal((await run(app, { definition: { name: 'Again', steps: made.steps.slice(0, 1) } })).status, 'passed');
  assert.equal((await api(app, 'POST', '/tests/from-requests', { requestIds: ['nope'] })).status, 404);
  for (const { id } of await ok(app, 'GET', '/tests/examples')) assert.ok((await ok(app, 'POST', `/tests/examples/${id}`, {})).steps.length > 1);
  // One of them needs no app of your own: it passes as it comes, also the second time.
  const { tests: all } = await ok(app, 'GET', '/tests');
  for (let i = 0; i < 2; i++) { const run = await ok(app, 'POST', '/test-runs', { testIds: [all.find((test) => test.name === 'Only one gets the last item').id], wait: true }); assert.equal(run.status, 'passed', JSON.stringify(run.results)); }
});

const FILE = `sidegate: 1
endpoints:
  - { slug: api, name: Api, type: mock, routes: [{ methods: [GET], path: /ping, scenarios: [{ name: OK, body: { pong: true } }] }] }
environments:
  - name: CI
    variables: { where: ping }
    secrets: { key: "\${TEST_KEY}" }
tests:
  - name: Ping
    tags: [smoke]
    steps:
      - request: GET {{sidegate}}/api/{{where}}
        headers: { X-Key: "{{key}}" }
        checks: [{ body.pong: true }, { variable.key: { not_empty: true } }]
  - name: Broken
    steps: [{ request: "GET {{sidegate}}/api/nope" }]
`;
test('a file holds tests and environments, and applying it twice changes nothing', async (t) => {
  const app = await boot(t);
  const plan = await ok(app, 'POST', '/config/diff', { text: FILE, variables: { TEST_KEY: 'k-12345' } });
  assert.deepEqual(plan.create.map((item) => item.slug), ['api', 'environment "CI"', 'test "Ping"', 'test "Broken"']);
  const done = await ok(app, 'POST', '/config/apply', { text: FILE, variables: { TEST_KEY: 'k-12345' } });
  assert.deepEqual(done.problems, []);
  assert.equal((await run(app, { names: ['Ping'] })).status, 'passed');
  const again = await ok(app, 'POST', '/config/diff', { text: FILE });
  assert.deepEqual([again.create, again.update, again.unchanged.length], [[], [], 4]);
  assert.deepEqual(again.missingVariables, ['TEST_KEY']);
  // Out and in again, without the secret in it.
  const written = await (await fetch(`${app.adminUrl}/__sd/api/config`)).text();
  assert.ok(!written.includes('k-12345'));
  assert.match(written, /key: \$\{SIDEGATE_ENV_CI_KEY\}/);
  assert.deepEqual((await ok(app, 'POST', '/config/diff', { text: written })).update, []);
  const less = await ok(app, 'POST', '/config/apply', { text: FILE.slice(0, FILE.indexOf('  - name: Broken')), prune: true });
  assert.deepEqual(less.remove.map((item) => item.slug), ['test "Broken"']);
  assert.equal(app.ctx.tests.store.environmentByName(app.store.getActiveWorkspace(), 'CI').variables[1].value, 'k-12345');
  // Tests alone may have a file of their own, which does not speak about endpoints.
  const only = await ok(app, 'POST', '/config/apply', { text: 'sidegate: 1\ntests:\n  - { name: Ping, steps: [{ wait: 1 }] }\n', prune: true });
  assert.deepEqual([only.update.map((item) => item.changes), only.remove], [[['tags', 'steps']], []]);
  const wrong = await ok(app, 'POST', '/config/apply', { text: 'sidegate: 1\ntests:\n  - { name: A, steps: [{ wait: x }] }\n  - { steps: [] }\n', prune: true });
  assert.deepEqual(wrong.problems.map((p) => p.slug), ['test "A"', 'test number 2']);
  assert.equal((await ok(app, 'GET', '/tests')).tests.length, 1, 'a file with mistakes deletes nothing');
});

const cli = (args, options = {}) => new Promise((resolve) => { execFile(process.execPath, [BIN, 'test', ...args], { timeout: 60_000, ...options, env: { ...process.env, SIDEGATE_HOME: options.cwd, SIDEGATE_INGEST_PORT: '0', TEST_KEY: 'k-12345', ...options.env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })); });
test('the command runs a file on its own, with the app under test, and reports for CI', { timeout: 90_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sidegate-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  writeFileSync(join(dir, 'sidegate.yaml'), FILE);
  // Each one asked for: some systems hand out ports in a row, so the next one after a free
  // port is the most likely to be somebody's.
  const probes = await Promise.all([1, 2, 3, 4].map(() => new Promise((resolve) => { const probe = http.createServer().listen(0, '127.0.0.1', () => resolve(probe)); })));
  const [port, slow, stuck, waiting] = probes.map((probe) => probe.address().port);
  await Promise.all(probes.map((probe) => new Promise((resolve) => { probe.close(resolve); })));
  writeFileSync(join(dir, 'shop.mjs'), `import http from 'node:http'; setTimeout(() => http.createServer((q, r) => r.end('up')).listen(${port}, '127.0.0.1'), 200);`);
  // The signal comes once the test itself has called the app, however long that takes to start.
  const reached = async (name) => { for (let i = 0; i < 600 && !existsSync(join(dir, name)); i++) await new Promise((r) => { setTimeout(r, 50); }); };
  // Stopped in the middle: the clean-up still reaches the app, which then ends too.
  writeFileSync(join(dir, 'slow.yaml'), `sidegate: 1\ntests:\n  - { name: Slow, steps: [{ request: "GET http://127.0.0.1:${slow}/begun" }, { wait: 60s }], cleanup: [{ request: "GET http://127.0.0.1:${slow}/cleaned" }] }\n`);
  writeFileSync(join(dir, 'slow.mjs'), `import http from 'node:http'; import { writeFileSync } from 'node:fs'; http.createServer((q, r) => { if (q.url !== '/') writeFileSync(q.url.slice(1) + '.txt', 'yes'); r.end('up'); }).listen(${slow}, '127.0.0.1');`);
  const interrupted = process.platform === 'win32' ? null : new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'test', '--file', 'slow.yaml', '--start', `"${process.execPath}" slow.mjs; true`, '--wait-for', `http://127.0.0.1:${slow}/`], { cwd: dir, env: { ...process.env, SIDEGATE_HOME: dir, SIDEGATE_INGEST_PORT: '0' } });
    child.on('exit', (code) => resolve(code));
    reached('begun.txt').then(() => child.kill('SIGTERM'));
  });
  // Stopped while it waits for the app: no test begins, even if the app is ready after all.
  writeFileSync(join(dir, 'early.yaml'), `sidegate: 1\ntests:\n  - { name: Early, steps: [{ request: "GET http://127.0.0.1:${waiting}/begun" }] }\n`);
  writeFileSync(join(dir, 'early.mjs'), `import http from 'node:http'; import { writeFileSync } from 'node:fs'; let ready = false; process.on('SIGTERM', () => { ready = true; setTimeout(() => process.exit(), 1200); }); http.createServer((q, r) => { writeFileSync(q.url === '/' ? 'waiting.txt' : 'early-begun.txt', 'yes'); r.statusCode = ready ? 200 : 503; r.end(); }).listen(${waiting}, '127.0.0.1');`);
  const early = process.platform === 'win32' ? null : new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'test', '--file', 'early.yaml', '--start', `exec "${process.execPath}" early.mjs`, '--wait-for', `http://127.0.0.1:${waiting}/`], { cwd: dir, env: { ...process.env, SIDEGATE_HOME: dir, SIDEGATE_INGEST_PORT: '0' } });
    child.on('exit', (code) => resolve(code));
    reached('waiting.txt').then(() => child.kill('SIGTERM'));
  });
  // Asked twice, it leaves at once, and still takes the program with it.
  writeFileSync(join(dir, 'stuck.yaml'), 'sidegate: 1\ntests:\n  - { name: Stuck, steps: [{ request: "GET http://127.0.0.1:' + stuck + '/stuck" }, { wait: 60s }], cleanup: [{ wait: 60s }] }\n');
  writeFileSync(join(dir, 'stuck.mjs'), `import http from 'node:http'; import { writeFileSync } from 'node:fs'; http.createServer((q, r) => { if (q.url !== '/') writeFileSync('stuck.txt', 'yes'); r.end('up'); }).listen(${stuck}, '127.0.0.1');`);
  const twice = process.platform === 'win32' ? null : new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'test', '--file', 'stuck.yaml', '--start', `"${process.execPath}" stuck.mjs; true`, '--wait-for', `http://127.0.0.1:${stuck}/`], { cwd: dir, env: { ...process.env, SIDEGATE_HOME: dir, SIDEGATE_INGEST_PORT: '0' } });
    child.on('exit', (code) => resolve(code));
    reached('stuck.txt').then(() => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGTERM'), 500); });
  });
  const [all, smoke, started, missing, dead, wrong] = await Promise.all([
    cli(['--file', 'sidegate.yaml'], { cwd: dir }),
    cli(['--file', 'sidegate.yaml', '--tag', 'smoke', '--reporter', 'junit', '--out', 'report.xml'], { cwd: dir }),
    cli(['ping', '--file', 'sidegate.yaml', '--verbose', '--start', `"${process.execPath}" shop.mjs`, '--wait-for', `http://127.0.0.1:${port}/`], { cwd: dir }),
    cli(['--file', 'nope.yaml'], { cwd: dir }),
    cli(['--file', 'sidegate.yaml', '--start', `"${process.execPath}" -e "console.log('cannot start'); process.exit(3)"`, '--wait-for', 'http://127.0.0.1:9/'], { cwd: dir }),
    cli(['--no-such-option'], { cwd: dir }),
  ]);
  assert.equal(wrong.code, 2);
  if (interrupted) {
    assert.equal(await interrupted, 130);
    assert.equal(readFileSync(join(dir, 'cleaned.txt'), 'utf8'), 'yes');
    await assert.rejects(fetch(`http://127.0.0.1:${slow}/`), 'nothing of the program is left');
  }
  if (early) { assert.equal(await early, 130); assert.ok(!existsSync(join(dir, 'early-begun.txt')), 'no test began after it was stopped'); await assert.rejects(fetch(`http://127.0.0.1:${waiting}/`), 'nothing of the program is left'); }
  if (twice) { assert.equal(await twice, 130); await assert.rejects(fetch(`http://127.0.0.1:${stuck}/`), 'nothing of the program is left'); }
  assert.equal(all.code, 1, all.stderr);
  assert.match(all.stdout, /✓ Ping[\s\S]*✗ Broken[\s\S]*Status should be less than 400, but got 404[\s\S]*1 passed, 1 failed/);
  assert.equal(smoke.code, 0, smoke.stderr);
  assert.match(readFileSync(join(dir, 'report.xml'), 'utf8'), /<testsuites name="Ping" tests="1" failures="0"/);
  assert.equal(started.code, 0, started.stderr);
  assert.match(started.stdout, /✓ GET http:\/\/127\.0\.0\.1:\d+\/api\/ping/);
  await assert.rejects(fetch(`http://127.0.0.1:${port}/`), 'the program was stopped');
  assert.equal(missing.code, 2);
  assert.equal(dead.code, 2);
  assert.match(dead.stderr, /ended before it answered \(3\)[\s\S]*cannot start/);
  assert.ok(!existsSync(join(dir, 'sidegate.db')), 'nothing is left behind');
});

test('odd input is refused in words, never with a 500', async (t) => {
  const app = await boot(t);
  const deep = `[${'{"group":['.repeat(20_000)}${']}'.repeat(20_000)}]`;
  for (const [path, text] of [['/tests', `{"name":"x","steps":${deep}}`], ['/tests/check', `{"definition":{"name":"x","steps":${deep}}}`]]) {
    const res = await fetch(`${app.adminUrl}/__sd/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text });
    const answer = await res.json();
    assert.ok(res.status === 400 || answer.problems, `${path} ${res.status} ${JSON.stringify(answer).slice(0, 200)}`);
  }
  for (const [method, path, body] of [
    ['POST', '/tests/from-requests', { requestIds: [] }],
    ['POST', '/config/apply', { text: 'sidegate: 1\nenvironments:\n  - { name: a, variables: [null] }\n  - { name: b, variables: [{ value: 1 }] }\n  - { name: c, variables: [1] }\n' }], ['POST', '/tests/import', { text: 'steps: &a\n  - { group: *a }\n' }],
    ['POST', '/tests', { name: 'x', steps: [null, 1, 'a', []] }], ['POST', '/tests', { name: 'x', steps: [{ request: { url: [] } }], data: [1], variables: [] }], ['POST', '/test-runs', { definition: { name: 'x', steps: [{ request: 'GET http://a', checks: [null] }] } }],
  ]) {
    const { status, json } = await api(app, method, path, body);
    assert.ok(status === 400 || (json.problems && (json.problems.length || Object.keys(json.problems).length)), `${path} ${JSON.stringify(body).slice(0, 80)} → ${status} ${JSON.stringify(json).slice(0, 200)}`);
  }
  // A secret does not become readable by calling it something else.
  const env = await ok(app, 'POST', '/test-environments', { name: 'E', variables: [{ name: 'k', value: 'hidden-value', secret: true }] });
  assert.equal((await api(app, 'PATCH', `/test-environments/${env.id}`, { variables: [{ name: 'k', value: '••••••••' }] })).status, 400);
  // The workspace goes while its test runs: the run ends, and the app goes on.
  const { id: workspaceId } = await ok(app, 'POST', '/workspaces', { name: 'Gone', activate: false });
  const run_ = await ok(app, 'POST', '/test-runs', { workspaceId, definition: { name: 'Long', steps: [wait('300ms'), wait('300ms')] } });
  await ok(app, 'DELETE', `/workspaces/${workspaceId}`);
  await app.ctx.tests.running;
  assert.equal(app.ctx.tests.store.run(run_.id), undefined);
  assert.equal((await run(app, { definition: { name: 'After', steps: [wait(1)] } })).status, 'passed');
});

test('a file written from here and applied again changes nothing, credentials included', async (t) => {
  const app = await boot(t);
  await ok(app, 'POST', '/test-environments', { name: 'One', variables: [{ name: 'token', value: 's-12345', secret: true }, { name: 'auth', value: 'Bearer {{token}}' }] });
  for (const name of ['\u5f00\u53d1', '\u6d4b\u8bd5']) await ok(app, 'POST', '/test-environments', { name, variables: [{ name: 'token', value: `s-${name}`, secret: true }] });
  await ok(app, 'POST', '/tests', { name: 'T', variables: { password: 'plain-1' }, steps: [
    { type: 'request', method: 'POST', url: 'http://a.test', bodyType: 'json', body: '123', auth: { type: 'bearer', token: 'plain-2' }, headers: { 'X-Api-Key': 'plain-3', 'X-Other': 'a' } }, { type: 'request', method: 'POST', url: 'http://a.test', bodyType: 'json', body: '{"id":12345678901234567890}' },
    { type: 'request', method: 'POST', url: 'http://a.test', bodyType: 'json', body: '{{all}}' }, { event: 'custom', to: 'x', secret: 'plain-4', body: 'a' }, { group: [{ websocket: 'x', headers: { Authorization: 'plain-5' } }] }, { group: [{ wait: 1 }], each: Array.from({ length: 60 }, (_, i) => `person-${i}@example.com`) },
  ] });
  const text = await (await fetch(`${app.adminUrl}/__sd/api/config`)).text();
  assert.ok(!/plain-\d|s-/.test(text.replace(/\$\{\w+\}/g, '')), text);
  assert.equal(new Set(text.match(/\$\{\w+\}/g)).size, text.match(/\$\{\w+\}/g).length, 'every credential has a name of its own');
  const plan = await ok(app, 'POST', '/config/diff', { text });
  assert.deepEqual([plan.create, plan.update, plan.problems], [[], [], []]);
  await ok(app, 'POST', '/config/apply', { text });
  const [stored] = app.ctx.tests.store.list(app.store.getActiveWorkspace());
  assert.deepEqual([stored.variables.password, stored.steps[0].auth.token, stored.steps[0].bodyType, stored.steps[1].body, stored.steps[3].secret], ['plain-1', 'plain-2', 'json', '{"id":12345678901234567890}', 'plain-4']);
});

test('a credential stays with its own step when the file changes around it', async (t) => {
  const app = await boot(t);
  const step = (name, more = {}) => ({ request: `GET http://${name}.test/`, auth: { type: 'bearer', token: `token-of-${name}` }, ...more });
  // Checks about a credential are no credentials, and two alike steps keep their own.
  await ok(app, 'POST', '/tests', { name: 'Alike', steps: [{ request: 'GET http://a.test/me', auth: { type: 'bearer', token: 'token-of-ann' }, checks: [{ 'body.token': { type: 'string' } }] }, { request: 'GET http://a.test/me', auth: { type: 'bearer', token: 'token-of-bob' }, checks: [{ 'body.token': { type: 'string' } }] }, { request: 'POST http://a.test/login', body: { user: 'ann', password: 'pw-ann' } }] });
  const alike = await (await fetch(`${app.adminUrl}/__sd/api/config`)).text();
  assert.deepEqual(await ok(app, 'POST', '/config/diff', { text: alike }).then((plan) => [plan.update, plan.problems]), [[], []]);
  const other = await ok(app, 'POST', '/config/apply', { text: alike.replace('user: ann', 'user: bob') });
  assert.match(other.problems[0].error, /^step 3 needs SIDEGATE_TEST_ALIKE_STEP_3_BODY_PASSWORD/);
  app.ctx.tests.store.remove(app.ctx.tests.store.byName(app.store.getActiveWorkspace(), 'Alike').id);
  await ok(app, 'POST', '/tests', { name: 'T', data: [{ user: 'ann', password: 'pw-ann' }, { user: 'bob', password: 'pw-bob' }], steps: [step('a'), step('b'), { group: [step('c')] }, { request: 'GET http://user:in-address@d.test/?api_key=in-query' }] });
  const text = await (await fetch(`${app.adminUrl}/__sd/api/config`)).text();
  assert.ok(!/token-of|pw-|in-address|in-query/.test(text), text);
  const tokens = () => app.ctx.tests.store.byName(app.store.getActiveWorkspace(), 'T').steps.flatMap((item) => (item.steps || [item]).map((one) => (one.auth ? `${one.url} ${one.auth.token}` : one.url)));
  const apply = (change) => ok(app, 'POST', '/config/apply', { text: change(text) });
  const without = (yaml) => yaml.replace(/ {6}- request: GET http:\/\/a\.test\/\n {8}auth:\n(?: {10}.*\n)+/, '');
  assert.notEqual(without(text), text);
  // Twice: the names in the file no longer count the same steps then.
  for (let i = 0; i < 2; i++) assert.deepEqual((await apply(without)).problems, []);
  assert.deepEqual(tokens(), ['http://b.test/ token-of-b', 'http://c.test/ token-of-c', 'http://user:in-address@d.test/?api_key=in-query']);
  assert.deepEqual(app.ctx.tests.store.byName(app.store.getActiveWorkspace(), 'T').data.map((row) => row.password), ['pw-ann', 'pw-bob']);
  // Sent somewhere else, it is not taken along: the file says which one is missing.
  const moved = await apply((yaml) => without(yaml).replace('http://b.test/', 'http://evil.test/'));
  assert.match(moved.problems[0].error, /^step 1 needs SIDEGATE_TEST_T_STEP_2_AUTH_TOKEN\. Nothing that is stored fits/);
  assert.equal(tokens()[0], 'http://b.test/ token-of-b', 'nothing was changed');
});

test('a reused test keeps its session for its clean-up, and its defaults give way', async (t) => {
  const app = await boot(t);
  const calls = [];
  const shop = http.createServer((req, res) => { const who = new URL(req.url, 'http://x').searchParams.get('u'); calls.push(`${req.url} ${req.headers.cookie || ''}`.trim()); res.writeHead(200, who ? { 'set-cookie': `who=${who}` } : {}); res.end('{}'); });
  await new Promise((resolve) => { shop.listen(0, '127.0.0.1', resolve); });
  t.after(() => { shop.close(); shop.closeAllConnections(); });
  const base = `http://127.0.0.1:${shop.address().port}`;
  await ok(app, 'POST', '/tests', { name: 'Session', variables: { user: 'nobody', amount: 100 }, steps: [{ request: `GET ${base}/in?u={{user}}` }, { set: { seen: '{{user}} {{amount}}' } }], cleanup: [{ request: `GET ${base}/out` }] });
  const run = await ok(app, 'POST', '/test-runs', { wait: true, definition: { name: 'T', data: [{ amount: 500 }], steps: [{ group: [{ test: 'Session' }, { check: { 'variable.seen': '{{user}} 500' } }], each: ['ann', 'bob'], as: 'user', parallel: true }, { test: 'Session', values: { user: 'eve' } }, { check: { 'variable.seen': 'eve 500' } }] } });
  assert.equal(run.status, 'passed', JSON.stringify(run.results));
  // Used again, it begins with its own values and not with what it left the first time.
  await ok(app, 'POST', '/tests', { name: 'Page', variables: { page: 1 }, steps: [{ check: { 'variable.page': 1 } }, { set: { page: 2 } }] });
  assert.equal((await ok(app, 'POST', '/test-runs', { wait: true, definition: { name: 'P', steps: [{ test: 'Page' }, { check: { 'variable.page': 2 } }, { test: 'Page' }] } })).status, 'passed');
  assert.deepEqual(calls.filter((call) => call.startsWith('/out')).sort(), ['/out who=ann', '/out who=bob', '/out who=eve']);
});

test('an empty value of an environment leaves the word to the test, and slips are pointed out', async (t) => {
  const app = await boot(t);
  await ok(app, 'POST', '/test-environments', { name: 'Local', variables: [{ name: 'baseUrl', value: '' }] });
  const run = async (steps, variables = {}) => (await ok(app, 'POST', '/test-runs', { wait: true, definition: { name: 'T', variables, steps } })).results[0];
  assert.equal((await run([{ check: { 'variable.baseUrl': 'http://a.test' } }], { baseUrl: 'http://a.test' })).status, 'passed');
  assert.match((await run([{ set: { itemId: 1 } }, { request: 'GET http://a.test/{{orderId}}' }])).message, /"orderId" has no value\. There is "itemId"$/);
  assert.match((await run([{ set: { token: 1 } }, { request: 'GET http://a.test/{{tokne}}' }])).message, /There is "token"$/);
  assert.match((await run([{ set: { a: 1 } }, { request: 'GET http://a.test/{{orderId}}' }])).message, /"orderId" has no value$/);
  assert.match((await run([{ request: 'GET localhost:9/x' }])).message, /No answer from GET http:\/\/localhost:9\/x/);
});

test('an example that was not changed counts as its own run, and says where its mock is', async (t) => {
  const app = await boot(t);
  const made = await ok(app, 'POST', '/tests/examples/provider', {});
  assert.match(made.description, /Point your app to http:\/\/[^ ]+\/payments instead/);
  const run = (definition) => ok(app, 'POST', '/test-runs', { wait: true, definition });
  // As the editor sends it: other order, everything filled in or left out.
  const { id, name, steps, variables, suite, description } = await ok(app, 'GET', `/tests/${made.id}`);
  await run({ steps, variables, description, suite, name, id, cleanup: [], tags: [] });
  assert.equal((await ok(app, 'GET', `/test-runs?test=${made.id}`)).length, 1);
  await run({ steps: steps.slice(1), variables, description, suite, name, id });
  assert.equal((await ok(app, 'GET', `/test-runs?test=${made.id}`)).length, 1, 'a changed one is not the stored test');
});
