// Regressions for the ways one request, message or page could lose data, stop
// the process or drive the admin API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { bootTestApp, api } from './helpers.js';
import { diffLines, diffSummary } from '../src/lib/diff.js';
import { verifyAuth } from '../src/lib/auth.js';
import { redactBody } from '../src/lib/eventConfig.js';
import { safeRealtimePayload } from '../src/lib/realtime.js';
import { analyzeGraphqlOperation } from '../src/lib/graphql.js';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const boot = async (t, overrides) => { const app = await bootTestApp(overrides); t.after(() => app.close()); return app; };
const create = async (app, body) => {
  const { status, json } = await api(app, 'POST', '/endpoints', body);
  assert.equal(status, 200, JSON.stringify(json));
  return json;
};
const captured = async (app, ep) => (await api(app, 'GET', `/endpoints/${ep.id}/requests`)).json;
const healthy = async (app) => assert.equal((await api(app, 'GET', '/health')).status, 200);
const post = (app, path, body, headers = {}) => fetch(app.ingestUrl + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

function raw(base, { method = 'GET', path = '/', headers = {}, body } = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('events whose name is an object are captured and labelled', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'P', slug: 'p' });
  const bodies = [
    [{ event: { id: '1', event_type: 'incident.triggered' } }, 'incident.triggered'],
    [{ api_version: '1.0', event: { type: 'INITIAL_PURCHASE' } }, 'INITIAL_PURCHASE'],
    [{ subscription: { type: 'channel.follow' }, event: { user_id: '1' } }, 'channel.follow'],
    [{ type: ['a'] }, 'POST /p'],
    [{ type: 'charge.succeeded' }, 'charge.succeeded'],
  ];
  for (const [body] of bodies) assert.equal((await post(app, '/p', body)).status, 200);
  assert.deepEqual((await captured(app, ep)).map((r) => r.event), bodies.map(([, label]) => label));
});

test('a request that cannot be stored is not acknowledged', async (t) => {
  const app = await boot(t);
  await create(app, { type: 'inspector', name: 'P', slug: 'p' });
  await create(app, { type: 'mock', name: 'M', slug: 'm', path: '/', status: 200, body: '{}' });
  app.store.insertRequest = () => { throw new Error('disk full'); };
  for (const path of ['/p', '/m']) {
    const res = await post(app, path, {});
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('retry-after'), '5');
  }
});

test('clients offering h2c are captured as plain HTTP', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'P', slug: 'p' });
  const res = await raw(app.ingestUrl, { method: 'POST', path: '/p', body: '{"a":1}', headers: { Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c', 'HTTP2-Settings': 'AAMAAABk', 'content-length': 7 } });
  assert.equal(res.status, 200);
  assert.equal((await captured(app, ep))[0].body, '{"a":1}');
});

test('deeply nested messages close or record one connection, never the process', async (t) => {
  const app = await boot(t);
  const nested = '['.repeat(6000) + ']'.repeat(6000);
  for (const protocol of ['websocket', 'graphql']) {
    await create(app, { type: 'inspector', protocol, name: protocol, slug: protocol });
    const ws = new WebSocket(`${app.ingestUrl.replace('http', 'ws')}/${protocol}`, protocol === 'graphql' ? 'graphql-transport-ws' : undefined);
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    ws.send(nested);
    await pause(150);
    ws.terminate();
    await healthy(app);
  }
});

test('an upgrade nobody handles is answered, and a reset does not end the process', async (t) => {
  const app = await boot(t);
  const { hostname, port } = new URL(app.ingestUrl);
  const socket = net.connect(port, hostname);
  const answer = new Promise((resolve) => socket.once('data', (d) => resolve(String(d))));
  socket.on('error', () => {});
  socket.write('GET /x/../_sidegate/socket.io/ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  assert.match(await answer, /^HTTP\/1\.1 404/);
  socket.resetAndDestroy();
  await pause(50);
  await healthy(app);
});

test('storage errors on a socket close that socket only', async (t) => {
  const app = await boot(t);
  await create(app, { type: 'inspector', protocol: 'websocket', name: 'W', slug: 'w' });
  const url = `${app.ingestUrl.replace('http', 'ws')}/w`;
  const ws = new WebSocket(url);
  await new Promise((resolve) => ws.on('open', resolve));
  const original = app.store.appendRealtimeMessage;
  app.store.appendRealtimeMessage = () => { throw new Error('database is locked'); };
  const closed = new Promise((resolve) => ws.on('close', resolve));
  ws.send('hi');
  assert.equal(await closed, 1011);
  app.store.appendRealtimeMessage = original;
  app.store.createRealtimeSession = () => { throw new Error('database is locked'); };
  const second = new WebSocket(url);
  assert.equal(await new Promise((resolve) => second.on('close', resolve)), 1011);
  await healthy(app);
});

test('outgoing messages keep a connection from being closed as idle', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'mock', protocol: 'websocket', name: 'W', slug: 'w', realtime: { idleTimeoutMs: 250 } });
  await api(app, 'POST', `/endpoints/${ep.id}/realtime-scripts`, { name: 'S', connectActions: Array.from({ length: 5 }, (_, i) => ({ type: 'send', delayMs: 120, payload: i })) });
  const ws = new WebSocket(`${app.ingestUrl.replace('http', 'ws')}/w`);
  let count = 0;
  ws.on('message', () => { count++; });
  await new Promise((resolve) => ws.on('close', resolve));
  assert.equal(count, 5);
});

test('oversized GraphQL documents are refused quickly', () => {
  const sdl = 'type Query { a: String b: Query }';
  for (const query of [`{${' a'.repeat(10_000)}}`, `{${' a'.repeat(1500)}}`, `{${' b{'.repeat(900)} a ${'}'.repeat(900)}}`]) {
    const started = performance.now();
    analyzeGraphqlOperation({ sdl, query });
    assert.ok(performance.now() - started < 500);
  }
  assert.equal(analyzeGraphqlOperation({ sdl, query: `{${' a'.repeat(1500)}}` }).errors[0].extensions.code, 'GRAPHQL_QUERY_TOO_COMPLEX');
});

test('unauthenticated uploads are not buffered and the total is bounded', async (t) => {
  const app = await boot(t, { maxInflightBytes: 200_000 });
  const locked = await create(app, { type: 'inspector', name: 'L', slug: 'l', auth: 'bearer', authToken: 'secret' });
  await create(app, { type: 'inspector', name: 'O', slug: 'o' });
  const big = 'x'.repeat(150_000);
  assert.equal((await post(app, '/l', big)).status, 401);
  assert.equal((await captured(app, locked))[0].body, '');
  assert.equal((await post(app, '/o', big)).status, 200);
  assert.equal((await post(app, '/o', big + big)).status, 503);
  assert.equal(app.ctx.bodyBudget.used, 0);
});

test('an upload cut short is not recorded', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'P', slug: 'p' });
  const { hostname, port } = new URL(app.ingestUrl);
  const socket = net.connect(port, hostname);
  socket.write('POST /p HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{"a":');
  await pause(50);
  socket.destroy();
  await pause(50);
  assert.equal((await captured(app, ep)).length, 0);
  assert.equal(app.ctx.bodyBudget.used, 0);
});

test('forwarding stops at loops, redirects and the admin port', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'L', slug: 'loop', forwardTarget: `${app.ingestUrl}/loop` });
  assert.equal((await post(app, '/loop', {})).status, 508);
  assert.ok((await captured(app, ep)).length <= 7);

  let hits = 0;
  const away = http.createServer((_q, res) => { hits++; res.end(); }).listen(0, '127.0.0.1');
  const redirect = http.createServer((_q, res) => { res.writeHead(307, { Location: `http://127.0.0.1:${away.address().port}/` }).end(); }).listen(0, '127.0.0.1');
  t.after(() => { away.close(); redirect.close(); });
  await pause(20);
  const redirected = await create(app, { type: 'inspector', name: 'R', slug: 'r', forwardTarget: `http://127.0.0.1:${redirect.address().port}` });
  const res = await fetch(`${app.ingestUrl}/r`, { method: 'POST', body: '{}', redirect: 'manual' });
  assert.equal(res.status, 307);
  const [req] = await captured(app, redirected);
  await api(app, 'POST', `/requests/${req.id}/replay`, {});
  assert.equal(hits, 0);

  for (const host of ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0', '2130706433']) {
    const target = `http://${host}:${app.ctx.adminPort}/__sd/api/funnel/enable`;
    assert.equal((await api(app, 'PATCH', `/endpoints/${ep.id}`, { forwardTarget: target })).status, 400, host);
    assert.equal((await api(app, 'POST', `/requests/${req.id}/replay`, { target })).status, 400, host);
  }
  for (const forwardTarget of ['h', 'ftp://x/', 'not a url']) {
    assert.equal((await api(app, 'PATCH', `/endpoints/${ep.id}`, { forwardTarget })).status, 400);
  }
});

test('the admin API refuses other sites, unknown names and replayed traffic', async (t) => {
  const app = await boot(t);
  const { host, port } = new URL(app.adminUrl);
  const call = (headers) => raw(app.adminUrl, { method: 'POST', path: '/__sd/api/workspaces', body: '{"name":"x"}', headers: { 'content-type': 'application/json', 'content-length': 12, ...headers } }).then((r) => r.status);
  assert.equal(await call({}), 200);
  assert.equal(await call({ origin: `http://${host}` }), 200);
  assert.equal(await call({ origin: 'https://evil.example' }), 403);
  assert.equal(await call({ origin: `http://127.0.0.1:${new URL(app.ingestUrl).port}` }), 403);
  assert.equal(await call({ origin: 'null' }), 403);
  assert.equal(await call({ host: `evil.example:${port}` }), 403);
  assert.equal(await call({ 'sec-fetch-site': 'same-site' }), 403);
  assert.equal(await call({ 'x-sidegate-hop': '1' }), 403);
  assert.equal(await call({ 'content-type': 'text/plain' }), 415);
  const page = await raw(app.adminUrl);
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
});

test('auth fails closed for unknown methods and webhooks honour auth on creation', async (t) => {
  assert.equal(verifyAuth({ enabled: true, method: 'oauth', token: 'x' }, {}).ok, false);
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'A', slug: 'a', auth: 'bearer', authToken: 's' });
  assert.equal((await post(app, '/a', {})).status, 401);
  assert.equal((await post(app, '/a', {}, { authorization: 'Bearer s' })).status, 200);
  assert.equal((await api(app, 'PATCH', `/endpoints/${ep.id}`, { auth: { method: 'oauth' } })).status, 400);
  assert.equal((await api(app, 'POST', '/workspaces', { name: 'x', icon: '__proto__' })).status, 400);
  assert.equal((await api(app, 'POST', '/workspaces', { name: 'x', color: 'url(https://e.example)' })).status, 400);
});

test('comparing very large bodies stays bounded', () => {
  const lines = (seed) => Array.from({ length: 40_000 }, (_, i) => `${i * seed}`).join('\n');
  const rows = diffLines(`same\n${lines(2)}\nend`, `same\n${lines(3)}\nend`);
  assert.equal(rows.coarse, true);
  assert.equal(rows[0].type, 'ctx');
  assert.equal(rows.at(-1).type, 'ctx');
  assert.equal(diffSummary(rows).add, 39_999);
});

test('secrets are masked before a payload is shortened', () => {
  for (const size of [100, 41_000, 70_000, 1_000_000]) {
    const { payload } = safeRealtimePayload(JSON.stringify({ pad: 'a'.repeat(size), token: 'TOPSECRET' }), 2_000_000);
    assert.doesNotMatch(payload, /TOPSECRET/);
    assert.doesNotMatch(safeRealtimePayload(`{"token":"TOPSECRET","pad":"${'a'.repeat(size)}`, 64_000).payload, /TOPSECRET/);
  }
  assert.doesNotMatch(redactBody('authorization: Bearer TOPSECRET'), /TOPSECRET/);
  assert.doesNotMatch(redactBody({ toString: () => JSON.stringify({ query: 'mutation { login(password: "TOPSECRET") }' }) }), /TOPSECRET/);
  const started = performance.now();
  redactBody('a'.repeat(1_000_000)); redactBody('token '.repeat(100_000)); redactBody('"'.repeat(500_000));
  assert.ok(performance.now() - started < 3000);
});

test('clearing history with callback runs uses an index', async (t) => {
  const app = await boot(t);
  const plan = app.db.prepare('EXPLAIN QUERY PLAN SELECT 1 FROM event_runs WHERE request_id=?').all('x');
  assert.match(plan[0].detail, /idx_event_runs_request/);
});

test('a locked database pauses callbacks and they resume', async (t) => {
  const app = await boot(t);
  const { nextEventJobAt } = app.store;
  app.store.nextEventJobAt = () => { throw new Error('database is locked'); };
  app.dispatcher.wake();
  assert.equal((await api(app, 'GET', '/health')).json.callbacks, 'paused');
  app.store.nextEventJobAt = nextEventJobAt;
  await pause(700);
  app.dispatcher.wake();
  assert.equal(app.dispatcher.stopped, false);
});

test('a busy port is explained, leaves the running database alone, and shutdown is prompt', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'a.db');
  const app = await bootTestApp({ dbPath });
  t.after(() => app.close().catch(() => {}));
  await create(app, { type: 'inspector', protocol: 'websocket', name: 'W', slug: 'w' });
  await create(app, { type: 'mock', name: 'S', slug: 's', path: '/', status: 200, body: '{}', delay: 6_000 });
  const ws = new WebSocket(`${app.ingestUrl.replace('http', 'ws')}/w`);
  ws.on('error', () => {});
  await new Promise((resolve) => ws.on('open', resolve));
  const run = (db) => new Promise((resolve) => {
    let err = '';
    const child = spawn(process.execPath, ['bin/sidegate.js'], { env: { ...process.env, SIDEGATE_DB: db, SIDEGATE_PORT: String(app.ctx.adminPort), SIDEGATE_FUNNEL_POLL_MS: '0' } });
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ code, err }));
  });
  const [samePort, sameDb] = await Promise.all([run(':memory:'), run(dbPath)]);
  assert.equal(samePort.code, 1);
  assert.match(samePort.err, /already in use\. Set SIDEGATE_PORT/);
  assert.equal(sameDb.code, 1);
  assert.match(sameDb.err, /already running with this database/);
  assert.doesNotMatch(samePort.err + sameDb.err, /\n\s+at /);
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM realtime_sessions WHERE state='connected'").get().n, 1);
  fetch(`${app.ingestUrl}/s`, { method: 'POST', body: '{}' }).catch(() => {});
  await pause(100);
  const started = performance.now();
  await app.close();
  assert.ok(performance.now() - started < 6000);
  new DatabaseSync(dbPath).close();
});
