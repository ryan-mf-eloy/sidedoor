// Recording a real API, schemas, delivery simulation, tunnels, packs, search
// and the test SDK.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { startSidegate } from 'sidegate';
import { bootTestApp, api } from './helpers.js';

const start = async (t) => { const sd = await startSidegate(); t.after(() => sd.stop()); return sd; };
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
async function server(t, handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  t.after(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${s.address().port}`;
}

test('the SDK serves, verifies and waits', async (t) => {
  const sd = await start(t);
  const mock = await sd.mock({ path: '/orders/{id}', body: { id: '{{params.id}}' }, routes: [{ method: 'POST', path: '/orders', status: 201 }] });
  assert.deepEqual(await (await fetch(`${mock.url}/orders/7`)).json(), { id: '7' });
  assert.equal((await post(`${mock.url}/orders`, { a: 1 })).status, 201);
  assert.equal((await mock.verify({ method: 'POST', where: [{ field: 'body', key: 'a', value: '1' }] }, { exactly: 1 })).matched, 1);
  await assert.rejects(mock.verify({ method: 'DELETE' }), /found 0 matching/);
  const hook = await sd.webhook();
  setTimeout(() => post(hook.url, { n: 1 }), 30);
  assert.equal(JSON.parse((await hook.waitFor({ where: [{ field: 'body', key: 'n', value: '1' }] })).body).n, 1);
  await assert.rejects(hook.waitFor({ method: 'PUT' }, { timeoutMs: 100 }), /no matching request/);
  await mock.failNext();
  assert.equal((await fetch(`${mock.url}/orders/7`)).status, 500);
  await mock.reset();
  assert.equal((await mock.requests()).length, 0);
});

test('a real API is recorded once and then answers without it', async (t) => {
  let calls = 0;
  const real = await server(t, (req, res) => {
    calls++;
    res.setHeader('set-cookie', 'session=secret');
    res.setHeader('content-type', 'application/json');
    res.statusCode = req.url.startsWith('/missing') ? 404 : 200;
    res.end(JSON.stringify({ url: req.url, braces: '{{params.id}}' }));
  });
  const sd = await start(t);
  const mock = await sd.mock({ path: '/', body: 'root', contentType: 'text/plain' });
  await mock.update({ record: { target: real, mode: 'record' } });
  const read = async (path) => { const r = await fetch(mock.url + path); return [r.status, await r.json()]; };
  const paths = ['/users', '/users?page=2&size=5', '/missing', '/users/a%20b'];
  const live = [];
  for (const path of paths) live.push(await read(path));
  assert.equal(calls, 4);
  await mock.update({ record: { target: real, mode: 'off' } });
  for (const [i, path] of paths.entries()) assert.deepEqual(await read(path), live[i]);
  assert.equal(calls, 4);
  const saved = sd.app.store.getEndpoint(mock.id);
  assert.ok(!JSON.stringify(saved).includes('session=secret'));
  // Only what is not known goes out in fallback mode.
  await mock.update({ record: { target: real, mode: 'fallback' } });
  await read('/users');
  assert.equal(calls, 4);
  await read('/new');
  assert.equal(calls, 5);
  await assert.rejects(mock.update({ record: { target: `http://127.0.0.1:${sd.app.ctx.adminPort}`, mode: 'record' } }));
});

test('schemas mark or refuse what does not fit', async (t) => {
  const sd = await start(t);
  const schema = { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' }, tag: { type: 'string', pattern: '^(a+)+$' } } };
  const hook = await sd.webhook({ validation: { schema } });
  assert.equal((await post(hook.url, { email: 'x' })).status, 200);
  assert.match((await hook.requests())[0].note, /schema: \/email must match format/);
  await hook.update({ validation: { schema, reject: true } });
  assert.equal((await post(hook.url, {})).status, 422);
  assert.equal((await post(hook.url, { email: 'a@b.co' })).status, 200);
  const before = Date.now();
  await post(hook.url, { email: 'a@b.co', tag: `${'a'.repeat(40)}!` });
  assert.ok(Date.now() - before < 1500);
  await assert.rejects(hook.update({ validation: { schema: { type: 'nope' } } }), /not valid/);
  const mock = await sd.mock({ path: '/' });
  await mock.route({ method: 'POST', path: '/u', validation: { schema, reject: true } });
  assert.equal((await post(`${mock.url}/u`, {})).status, 422);
});

test('deliveries are repeated, shuffled, retried and forged', async (t) => {
  const seen = [];
  let failures = 3;
  const target = await server(t, async (req, res) => { let b = ''; for await (const c of req) b += c; seen.push(b); res.statusCode = failures-- > 0 ? 500 : 200; res.end(); });
  const sd = await start(t);
  const report = await sd.simulate({ provider: 'stripe', target, secret: 'whsec_x', copies: 5, duplicates: 1, shuffle: true, concurrency: 4, retries: 4, retryDelayMs: 5 });
  assert.equal(report.delivered, 5);
  assert.equal(report.retried, 3);
  assert.equal(report.sends, 13);
  assert.equal(new Set(seen).size, 5);
  const hook = await sd.webhook({ hmac: { enabled: true, provider: 'stripe', secret: 's', reject: true } });
  const forged = await sd.simulate({ provider: 'stripe', endpointId: hook.id, copies: 2, badSignatures: 3 });
  assert.deepEqual([forged.delivered, forged.badSignaturesAccepted, forged.sends], [2, 0, 5]);
});

test('the Pix pack plays a payment from charge to refund', async (t) => {
  const sd = await start(t);
  const { pix, 'pix-webhook': hook } = await sd.pack('pix');
  const call = async (method, path, body) => { const r = await fetch(pix.url + path, { method, body: body && JSON.stringify(body), headers: { 'content-type': 'application/json' } }); const text = await r.text(); return [r.status, text ? JSON.parse(text) : null]; };
  const txid = 'a'.repeat(30);
  assert.equal((await call('GET', `/v2/cob/${txid}`))[0], 404);
  assert.equal((await call('PUT', '/v2/cob/short', { valor: { original: '1.00' } }))[0], 400);
  assert.equal((await call('PUT', `/v2/cob/${txid}`, { valor: { original: '1' } }))[0], 400);
  const [status, charge] = await call('PUT', `/v2/cob/${txid}`, { calendario: { expiracao: 60 }, valor: { original: '12.50' }, chave: 'k@example.com', devedor: { cpf: '12345678909', nome: 'Zé "Q"' } });
  assert.equal(status, 201, JSON.stringify(charge));
  assert.deepEqual([charge.status, charge.valor.original, charge.calendario.expiracao, charge.devedor.nome, charge.solicitacaoPagador], ['ATIVA', '12.50', 60, 'Zé "Q"', null]);
  assert.deepEqual((await call('GET', `/v2/cob/${txid}`))[1], charge);
  const [, paid] = await call('POST', `/simular/pagar/${txid}`);
  assert.equal(paid.status, 'CONCLUIDA');
  const e2e = paid.pix[0].endToEndId;
  const notice = JSON.parse((await hook.waitFor({ path: '/pix-webhook/pix' })).body);
  assert.deepEqual(notice.pix, paid.pix);
  assert.equal((await call('POST', `/simular/pagar/${txid}`))[0], 409);
  const [, refund] = await call('PUT', `/v2/pix/${e2e}/devolucao/1`, { valor: '12.50' });
  assert.equal(refund.status, 'EM_PROCESSAMENTO');
  const [, later] = await call('GET', `/v2/pix/${e2e}/devolucao/1`);
  assert.deepEqual([later.status, later.rtrId], ['DEVOLVIDO', refund.rtrId]);
  await assert.rejects(sd.pack('pix'), /Already in use/);
});

test('the other packs load and behave as described', async (t) => {
  const sd = await start(t);
  const { llm } = await sd.pack('llm');
  const chat = (body, headers) => post(`${llm.url}/v1/chat/completions`, body, headers);
  const whole = await (await chat({ model: 'm' })).json();
  assert.deepEqual([whole.model, typeof whole.created], ['m', 'number']);
  assert.match(await (await chat({ stream: true })).text(), /a mock answer[^]*\[DONE\]/);
  assert.equal((await chat({}, { 'x-mock-error': 'rate_limit' })).status, 429);
  const { flaky } = await sd.pack('flaky');
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await fetch(`${flaky.url}/rate-limited`)).status);
  assert.deepEqual(statuses, [429, 429, 200]);
  await assert.rejects(fetch(`${flaky.url}/reset`));
});

test('realtime scripts can answer with what the client sent', async (t) => {
  const sd = await start(t);
  const ep = await sd.call('POST', '/endpoints', { body: { type: 'mock', protocol: 'websocket', name: 'WS', slug: 'ws' } });
  const script = await sd.call('POST', `/endpoints/${ep.id}/realtime-scripts`, { body: { name: 'S' } });
  await sd.call('POST', `/realtime-scripts/${script.id}/steps`, { body: { match: { kind: 'message', payload: {} }, actions: [{ type: 'send', payload: { echo: '{{message.id}}', n: 1 } }] } });
  const socket = new WebSocket(`${sd.url.replace('http', 'ws')}/ws`);
  await new Promise((r, x) => { socket.once('open', r); socket.once('error', x); });
  const answer = new Promise((r) => { socket.once('message', (m) => r(JSON.parse(m))); });
  socket.send('{"id":42}');
  assert.deepEqual(await answer, { echo: 42, n: 1 });
  socket.close();
});

test('search spans endpoints, and notes and saved searches are kept', async (t) => {
  const app = await bootTestApp();
  t.after(() => app.close());
  for (const slug of ['one', 'two']) { await api(app, 'POST', '/endpoints', { type: 'inspector', name: `Hook ${slug}`, slug }); await post(`${app.ingestUrl}/${slug}`, { order: `ORD-${slug}`, pad: '100%' }); }
  const find = async (q) => (await api(app, 'GET', `/search?q=${encodeURIComponent(q)}`)).json;
  const found = await find('ord-');
  assert.equal(found.requests.length, 2);
  assert.match(found.requests[0].excerpt, /ORD-/);
  assert.equal((await find('Hook t')).endpoints.length, 1);
  assert.equal((await find('0%')).requests.length, 2);
  assert.equal((await find('0_')).requests.length, 0);
  const { id } = found.requests[0];
  assert.equal((await api(app, 'PATCH', `/requests/${id}`, { annotation: 'the odd one' })).json.annotation, 'the odd one');
  assert.equal((await find('odd one')).requests[0].id, id);
  assert.equal((await api(app, 'GET', '/search?q=a')).status, 400);
  await api(app, 'PUT', '/saved-filters', { filters: [{ name: 'Errors', query: { status: '5xx' } }] });
  assert.equal((await api(app, 'GET', '/saved-filters')).json[0].name, 'Errors');
});

test('other tunnels publish, report problems and end with the app', { skip: process.platform === 'win32' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sd-tunnel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = join(dir, 'cloudflared');
  writeFileSync(fake, `#!${process.execPath}\nconsole.error('INF https://brave-test.trycloudflare.com '+process.argv.at(-1));setInterval(()=>{},1000);`);
  const broken = join(dir, 'ngrok');
  writeFileSync(broken, '#!/bin/sh\necho "authtoken missing"\nexit 1\n');
  for (const f of [fake, broken]) chmodSync(f, 0o755);
  const app = await bootTestApp({ tunnelBinaries: { cloudflare: fake, ngrok: broken } });
  const enable = async (provider) => (await api(app, 'POST', '/funnel/enable', { provider })).json;
  const on = await enable('cloudflare');
  assert.deepEqual([on.state.active, on.state.provider, on.baseUrls.publicBase], [1, 'cloudflare', 'https://brave-test.trycloudflare.com']);
  const { pid } = app.ctx.tailscale.child;
  assert.equal((await api(app, 'POST', '/funnel/refresh')).json.state.active, 1);
  const bad = await enable('ngrok');
  assert.equal(bad.state.active, 0);
  assert.match(bad.state.last_error, /authtoken missing/);
  assert.throws(() => process.kill(pid, 0));
  const again = await enable('cloudflare');
  assert.equal(again.state.active, 1);
  const second = app.ctx.tailscale.child.pid;
  await app.close();
  assert.throws(() => process.kill(second, 0));
});
