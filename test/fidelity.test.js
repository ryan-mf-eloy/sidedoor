// Captured traffic must be usable exactly as it was sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { bootTestApp, api } from './helpers.js';
import { buildOutboundHmacHeaders, HMAC_PRESETS, verify } from '../src/lib/hmac.js';
import { regexTest } from '../src/lib/safeRegex.js';

const boot = async (t, overrides) => { const app = await bootTestApp(overrides); t.after(() => app.close()); return app; };
const create = async (app, body) => { const { status, json } = await api(app, 'POST', '/endpoints', body); assert.equal(status, 200, JSON.stringify(json)); return json; };
const latest = async (app, ep) => { const { items } = (await api(app, 'GET', `/endpoints/${ep.id}/requests/page`)).json; return (await api(app, 'GET', `/requests/${items[0].id}`)).json; };

async function receiver(t, answer = (_q, res) => res.end('ok')) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => { seen.push({ url: req.url, method: req.method, headers: req.headers, raw: req.rawHeaders, bytes: Buffer.concat(chunks) }); answer(req, res); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

test('binary and compressed bodies keep their bytes in capture, signature, forward and replay', async (t) => {
  const app = await boot(t);
  const to = await receiver(t);
  const ep = await create(app, { type: 'inspector', name: 'B', slug: 'b', forwardTarget: `${to.url}/hook`, hmac: { enabled: true, secret: 'k', prefix: '' } });
  const json = Buffer.from('{"type":"zipped","n":1}');
  for (const [body, headers] of [[randomBytes(256), {}], [gzipSync(json), { 'content-encoding': 'gzip', 'content-type': 'application/json' }]]) {
    const signature = createHmac('sha256', 'k').update(body).digest('hex');
    const res = await fetch(`${app.ingestUrl}/b`, { method: 'POST', body, headers: { ...headers, 'x-signature': signature } });
    assert.equal(res.status, 200);
    assert.deepEqual(to.seen.at(-1).bytes, body);
    const saved = await latest(app, ep);
    assert.equal(saved.signature, 'valid');
    assert.deepEqual(Buffer.from(saved.bodyBase64, 'base64'), body);
    const download = await fetch(`${app.adminUrl}/__sd/api/requests/${saved.id}/body`);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), body);
    await api(app, 'POST', `/requests/${saved.id}/replay`, {});
    assert.deepEqual(to.seen.at(-1).bytes, body);
  }
  const zipped = await latest(app, ep);
  assert.equal(zipped.body, json.toString());
  assert.equal(zipped.event, 'zipped');
});

test('forwarding keeps path, query, repeated headers, and returns a readable answer', async (t) => {
  const app = await boot(t);
  const to = await receiver(t, (_q, res) => {
    const body = gzipSync('{"ok":true}');
    res.writeHead(201, { 'content-encoding': 'gzip', 'content-length': body.length, 'set-cookie': ['a=1', 'b=2'], 'access-control-allow-origin': 'https://app.example', 'content-type': 'application/json' }).end(body);
  });
  const ep = await create(app, { type: 'inspector', name: 'F', slug: 'f', forwardTarget: `${to.url}/base?k=0` });
  const { port } = new URL(app.ingestUrl);
  const res = await new Promise((resolve) => {
    const req = http.request({ port, host: '127.0.0.1', method: 'POST', path: '/f/sub/a%2Fb?x=1&x=2', headers: ['X-Multi', '1', 'X-Multi', '2', 'Expect', '100-continue', 'Content-Length', '2', 'Host', 'h'] }, (r) => { let text = ''; r.on('data', (c) => { text += c; }).on('end', () => resolve({ r, text })); });
    req.end('{}');
  });
  assert.equal(res.r.statusCode, 201);
  assert.equal(res.text, '{"ok":true}');
  assert.deepEqual(res.r.headers['set-cookie'], ['a=1', 'b=2']);
  assert.equal(res.r.headers['access-control-allow-origin'], 'https://app.example');
  assert.equal(to.seen[0].url, '/base/sub/a%2Fb?k=0&x=1&x=2');
  assert.equal(to.seen[0].headers['x-multi'], '1, 2');
  assert.equal(to.seen[0].headers['x-forwarded-host'], 'h');
  const saved = await latest(app, ep);
  assert.deepEqual(saved.query.x, ['1', '2']);
  assert.ok(saved.rawHeaders.some(([name]) => name === 'X-Multi'));
  assert.equal(saved.outcome, 'forwarded');
  assert.ok(saved.durationMs >= 0);
});

test('a slow forward is visible while it runs and completed afterwards', async (t) => {
  const app = await boot(t);
  let release;
  const to = await receiver(t, (_q, res) => { release = () => res.end('done'); });
  const ep = await create(app, { type: 'inspector', name: 'S', slug: 's', forwardTarget: to.url });
  const pending = fetch(`${app.ingestUrl}/s`, { method: 'POST', body: '{}' });
  while (!release) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await latest(app, ep)).outcome, 'pending');
  release();
  await (await pending).text();
  assert.equal((await latest(app, ep)).outcome, 'forwarded');
});

test('replay to a new origin drops credentials and keeps a record', async (t) => {
  const app = await boot(t);
  const to = await receiver(t);
  const ep = await create(app, { type: 'inspector', name: 'R', slug: 'r' });
  await fetch(`${app.ingestUrl}/r?a=1`, { method: 'POST', body: '{}', headers: { authorization: 'Bearer S', cookie: 'c=1', 'x-hub-signature-256': 'sha256=0', 'x-keep': 'y' } });
  const req = await latest(app, ep);
  const plain = (await api(app, 'POST', `/requests/${req.id}/replay`, { target: to.url })).json;
  assert.equal(plain.credentialsRemoved, true);
  assert.equal(to.seen[0].headers.authorization, undefined);
  assert.equal(to.seen[0].headers['x-hub-signature-256'], undefined);
  assert.equal(to.seen[0].headers['x-keep'], 'y');
  assert.equal(to.seen[0].url, '/?a=1');
  await api(app, 'POST', `/requests/${req.id}/replay`, { target: to.url, includeCredentials: true, body: '{"edited":1}' });
  assert.equal(to.seen[1].headers.authorization, 'Bearer S');
  assert.equal(String(to.seen[1].bytes), '{"edited":1}');
  assert.equal((await api(app, 'GET', `/requests/${req.id}/replays`)).json.length, 2);
  const exported = (await api(app, 'GET', `/requests/${req.id}/export`)).json;
  assert.equal(exported.headers.authorization, '••••••');
});

test('form fields work in rules', async (t) => {
  const app = await boot(t);
  await create(app, { type: 'inspector', name: 'Q', slug: 'q', rules: [{ enabled: true, field: 'body', key: 'kind', op: 'equals', value: 'b', action: 'respond', respondStatus: 202 }] });
  const send = (body) => fetch(`${app.ingestUrl}/q`, { method: 'POST', body }).then((r) => r.status);
  assert.equal(await send(new URLSearchParams([['kind', 'a'], ['kind', 'b']])), 202);
  const form = new FormData(); form.append('kind', 'b'); form.append('f', new Blob(['x']), 'x.bin');
  assert.equal(await send(form), 202);
  assert.equal(await send(new URLSearchParams({ kind: 'c' })), 200);
});

test('provider signatures', () => {
  const now = Date.now(), ts = String(Math.floor(now / 1000)), body = '{"é":1}';
  // Everything Sidegate can sign, it accepts, and nothing else.
  for (const provider of Object.keys(HMAC_PRESETS).filter((p) => p !== 'discord')) {
    const cfg = { enabled: true, provider, secret: provider === 'standard' ? 'whsec_c2VjcmV0' : 'secret', tolerance: 300 };
    const url = 'https://h.example/x?data.id=AB1', query = { 'data.id': 'AB1' };
    const headers = buildOutboundHmacHeaders(cfg, { body, now, url, query });
    const check = (extra = {}) => verify({ ...cfg, ...extra }, { headers, rawBody: Buffer.from(body), query, urls: [url], now }).result;
    assert.equal(check(), 'valid', provider);
    assert.equal(check({ secret: 'whsec_b3RoZXI=' }), 'invalid', provider);
    assert.equal(check({ secret: 'b3RoZXI=', previousSecret: cfg.secret }), 'valid', provider);
  }
  // Example from Twilio's documentation.
  const twilio = verify({ enabled: true, provider: 'twilio', secret: '12345' }, {
    headers: { 'x-twilio-signature': 'RSOYDt4T1cUTdK1PDd93/VVr8B8=' }, rawBody: '', urls: ['https://mycompany.com/myapp.php?foo=1&bar=2'],
    form: { CallSid: 'CA1234567890ABCDE', Caller: '+14158675309', Digits: '1234', From: '+14158675309', To: '+18005551212' },
  });
  assert.equal(twilio.result, 'valid');
  const mac = (v) => createHmac('sha256', 'secret').update(v).digest('hex');
  const stripe = (header) => verify({ enabled: true, provider: 'stripe', secret: 'secret', tolerance: 300 }, { headers: { 'stripe-signature': header }, rawBody: body, now });
  assert.equal(stripe(`t=${ts},v1=${'0'.repeat(64)},v1=${mac(`${ts}.${body}`)}`).result, 'valid');
  assert.equal(stripe(`t=${ts},v0=${mac(`${ts}.${body}`)}`).result, 'invalid');
  assert.equal(stripe(`t=${ts - 1000},v1=${mac(`${ts - 1000}.${body}`)}`).reason, 'timestamp-out-of-tolerance');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const secret = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const headers = { 'x-signature-ed25519': sign(null, Buffer.from(ts + body), privateKey).toString('hex'), 'x-signature-timestamp': ts };
  assert.equal(verify({ enabled: true, provider: 'discord', secret }, { headers, rawBody: body, now }).result, 'valid');
  assert.equal(verify({ enabled: true, provider: 'discord', secret: 'zz' }, { headers, rawBody: body, now }).result, 'invalid');
  assert.equal(createHash('sha256').update('secret-' + body).digest('hex'), buildOutboundHmacHeaders({ enabled: true, provider: 'pagbank', secret: 'secret' }, { body })['x-authenticity-token']);
});

test('a hostile pattern cannot block the process', () => {
  const started = performance.now();
  assert.equal(regexTest('^(a+)+$', `${'a'.repeat(40)}!`), false);
  assert.ok(performance.now() - started < 1000);
  assert.equal(regexTest('^a+$', 'aaa'), true);
});

// What a busy computer does: the process stands still, again and again, while a limit runs.
test('a harmless pattern has its answer although the computer is busy', { skip: process.platform === 'win32' }, async () => {
  const lib = new URL('../src/lib/safeRegex.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { regexAnswer } from '${lib}'; const until = Date.now() + 1500; let lost = 0; while (Date.now() < until) if (regexAnswer('^form; boundary=', 'form; boundary=x') !== true) lost++; console.log(lost);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  child.stdout.on('data', (data) => { said += data; });
  const beat = setInterval(() => { child.kill('SIGSTOP'); setTimeout(() => child.kill('SIGCONT'), 70); }, 110);
  await new Promise((resolve) => { child.on('exit', resolve); });
  clearInterval(beat);
  assert.equal(said.trim(), '0');
});

test('forwarded addresses are only believed from a local proxy, and guessing is limited', async (t) => {
  const { clientAddress } = await import('../src/ingest/handler.js');
  const from = (remoteAddress, trustProxy) => clientAddress({ headers: { 'x-forwarded-for': '9.9.9.9' }, socket: { remoteAddress } }, { trustProxy }).ip;
  assert.equal(from('127.0.0.1'), '9.9.9.9');
  assert.equal(from('10.0.0.5'), '10.0.0.5');
  assert.equal(from('10.0.0.5', true), '9.9.9.9');
  const app = await boot(t);
  await create(app, { type: 'inspector', name: 'A', slug: 'a', auth: 'bearer', authToken: 't' });
  const codes = [];
  for (let i = 0; i < 65; i++) codes.push((await fetch(`${app.ingestUrl}/a`, { method: 'POST' })).status);
  assert.equal(codes[0], 401);
  assert.equal(codes.at(-1), 429);
  assert.equal((await fetch(`${app.ingestUrl}/a`, { method: 'POST', headers: { authorization: 'Bearer t' } })).status, 200);
});
