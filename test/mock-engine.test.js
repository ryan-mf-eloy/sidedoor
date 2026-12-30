// Mock servers with many routes, templates, memory, faults, imports and files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootTestApp, api } from './helpers.js';
import { openDb } from '../src/db.js';
import { Store } from '../src/store.js';
import { render } from '../src/lib/template.js';
import { crc16, fake, pixCode } from '../src/lib/fake.js';
import { matchPath } from '../src/lib/mockPath.js';
import { exampleFor, parseCurl, planImport } from '../src/lib/importers.js';
import { EVENT_CATALOG } from '../src/lib/eventCatalog.js';

const boot = async (t, o) => { const app = await bootTestApp(o); t.after(() => app.close()); return app; };
const ok = async (app, ...args) => { const { status, json } = await api(app, ...args); assert.equal(status, 200, JSON.stringify(json)); return json; };
const post = (url, body, headers = {}) => fetch(url, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

test('templates keep JSON valid and types intact', () => {
  const context = { params: { id: '7' }, state: { n: 3 }, request: { query: { q: 'a' }, headers: { 'x-a': 'h' }, bodyJson: { name: 'O "Zé"\n', list: [1, { a: true }], zero: 0, nil: null }, body: 'raw' } };
  const json = JSON.parse(render('{"a":"{{request.body.name}}","b":{{request.body.list}},"c":{{request.body.zero}},"d":{{request.body.none}},"e":"{{params.id}}","f":{{state.n}},"g":"{{ request.query.p | default "x y" }}"}', context, { json: true }));
  assert.deepEqual(json, { a: 'O "Zé"\n', b: [1, { a: true }], c: 0, d: null, e: '7', f: 3, g: 'x y' });
  assert.equal(render('{{request.headers.X-A | upper}}|{{request.body.list.1.a}}|{{"é" | base64}}|{{request.body.__proto__}}', context), 'H|true|w6k=|');
  assert.match(render('{{now "-1d"}} {{randomInt 5 5}} {{oneOf "k"}} {{now.unix}}', {}), /^\d{4}-.*Z 5 k \d{10}$/);
  const warnings = [];
  assert.equal(render('{{nope}} {{x | y}}', context, { warnings }), '{{nope}} {{x | y}}');
  assert.equal(warnings.length, 2);
  assert.throws(() => render('{{params.zz}}', context, { strict: true }), /Unknown/);
});

test('generated Brazilian documents are well formed', () => {
  const valid = (text, weights) => { const n = [...text].map(Number); const at = weights.length; const r = weights.reduce((s, w, i) => s + w * n[i], 0) % 11; return n[at] === (r < 2 ? 0 : 11 - r); };
  for (let i = 0; i < 200; i++) {
    const cpf = fake('cpf');
    assert.ok(valid(cpf, [10, 9, 8, 7, 6, 5, 4, 3, 2]) && valid(cpf, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]), cpf);
    const cnpj = fake('cnpj');
    assert.ok(valid(cnpj, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) && valid(cnpj, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]), cnpj);
  }
  assert.equal(crc16('123456789'), '29B1');
  assert.match(fake('txid'), /^[a-zA-Z0-9]{26,35}$/);
  assert.match(fake('endToEndId'), /^E\d{8}\d{12}[a-zA-Z0-9]{11}$/);
  const code = pixCode();
  assert.equal(crc16(code.slice(0, -4)), code.slice(-4));
});

test('paths match by how specific they are', () => {
  assert.deepEqual({ ...matchPath('/a/:id/b', 'exact', '/a/x%20y/b/').params }, { id: 'x y' });
  assert.equal(matchPath('/a/:id', 'exact', '/a'), null);
  assert.equal(matchPath('/a', 'exact', '/a/b'), null);
  assert.equal(matchPath('/files/*', 'exact', '/files/a/b').params['*'], 'a/b');
  const score = (pattern, mode = 'exact') => matchPath(pattern, mode, '/a/b').score;
  assert.ok(score('/a/b') > score('/a/:x') && score('/a/:x') > score('/a/*') && score('/a/*') >= score('/a', 'prefix'));
});

test('one mock answers on many routes, remembers, and can be reset', async (t) => {
  const app = await boot(t);
  const mock = await ok(app, 'POST', '/endpoints', { type: 'mock', name: 'Shop', slug: 'shop', method: 'GET', path: '/orders', status: 200, body: '{"total":{{state.total | default 0}}}' });
  const add = (body) => ok(app, 'POST', `/endpoints/${mock.id}/routes`, body);
  await add({ methods: ['POST'], path: '/orders', scenarios: [{ name: 'Created', status: 201, body: '{"id":"{{state.last}}"}', behavior: { actions: [{ op: 'add', key: 'total' }, { op: 'set', key: 'last', value: '{{request.body.ref}}' }] } }] });
  const one = await add({ methods: ['GET', 'DELETE'], path: '/orders/{id}', scenarios: [{ name: 'Found', status: 200, body: '{"id":"{{params.id}}"}' }, { name: 'Missing', status: 404, body: '{}' }] });
  await add({ methods: ['GET'], path: '/orders/latest', scenarios: [{ name: 'Latest', status: 200, body: '{"latest":true}' }] });
  await ok(app, 'POST', `/endpoints/${mock.id}/match-rules`, { routeId: one.id, when: 'params', key: 'id', op: 'equals', value: 'nope', then: one.scenarios[1].id });
  const url = `${app.ingestUrl}/shop`;
  assert.equal((await post(`${url}/orders`, { ref: 'A-1' })).status, 201);
  assert.deepEqual(await (await fetch(`${url}/orders`)).json(), { total: 1 });
  assert.deepEqual(await (await fetch(`${url}/orders/9`)).json(), { id: '9' });
  assert.deepEqual(await (await fetch(`${url}/orders/latest`)).json(), { latest: true });
  assert.equal((await fetch(`${url}/orders/nope`)).status, 404);
  const wrong = await fetch(`${url}/orders`, { method: 'PATCH' });
  assert.equal(wrong.status, 405);
  assert.deepEqual(wrong.headers.get('allow').split(', ').sort(), ['GET', 'POST']);
  assert.equal((await fetch(`${url}/none`)).status, 404);
  // Clashes and foreign ids are refused.
  assert.equal((await api(app, 'POST', `/endpoints/${mock.id}/routes`, { methods: ['GET'], path: '/orders/:other' })).status, 409);
  assert.equal((await api(app, 'POST', `/endpoints/${mock.id}/match-rules`, { when: 'path', op: 'exists', then: one.scenarios[0].id })).status, 400);
  await ok(app, 'POST', `/endpoints/${mock.id}/reset`, {});
  assert.deepEqual(await (await fetch(`${url}/orders`)).json(), { total: 0 });
  await ok(app, 'DELETE', `/routes/${one.id}`);
  assert.equal((await fetch(`${url}/orders/9`)).status, 404);
});

test('routes, rules and memory survive a restart', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sd-db-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a.db');
  const store = new Store(openDb(file));
  const id = store.createEndpoint({ workspaceId: store.getActiveWorkspace(), type: 'mock', name: 'M', slug: 'm', method: 'GET', path: '/x', config: {} });
  const route = store.addRoute(id, { methods: ['GET'], path: '/y' });
  const scenario = store.addScenario(id, { name: 's', routeId: route.id, behavior: { fault: 'close' } });
  store.addMatchRule(id, { when: 'params', key: 'a', op: 'equals', value: '1', then: scenario.id, routeId: route.id, conditions: { items: [] } });
  store.setState(id, 'k', { v: 1 });
  store.db.close();
  for (let i = 0; i < 2; i++) {
    const again = new Store(openDb(file));
    const [loaded] = again.getEndpoint(id).routes;
    assert.equal(loaded.scenarios[0].behavior.fault, 'close');
    assert.deepEqual([loaded.matchRules[0].when, loaded.matchRules[0].conditions], ['params', { items: [] }]);
    assert.deepEqual(again.getState(id), { k: { v: 1 } });
    again.db.close();
  }
});

test('sequences end as chosen, count per key, and failures can be ordered', async (t) => {
  const app = await boot(t);
  const make = (slug, selection, scenarios) => ok(app, 'POST', '/endpoints', { type: 'mock', name: slug, slug, method: 'GET', path: '/j/:id', mode: 'sequence', selection, scenarios });
  const calls = async (slug, ...ids) => { const out = []; for (const id of ids) out.push((await fetch(`${app.ingestUrl}/${slug}/j/${id}`)).status); return out; };
  const three = [{ name: 'a', status: 503, behavior: { times: 2 } }, { name: 'b', status: 200 }];
  await make('stay', { onEnd: 'stay' }, three);
  assert.deepEqual(await calls('stay', 1, 1, 1, 1), [503, 503, 200, 200]);
  await make('repeat', {}, three);
  assert.deepEqual(await calls('repeat', 1, 1, 1, 1), [503, 503, 200, 503]);
  const keyed = await make('keyed', { onEnd: 'stay', key: 'params.id' }, three);
  assert.deepEqual(await calls('keyed', 1, 2, 1, 1, 2), [503, 503, 503, 200, 503]);
  await ok(app, 'PATCH', `/endpoints/${keyed.id}`, { failNext: 1 });
  assert.deepEqual(await calls('keyed', 1, 1), [500, 200]);
});

test('conditions combine, and faults and streams behave like broken servers', async (t) => {
  const app = await boot(t);
  const mock = await ok(app, 'POST', '/endpoints', { type: 'mock', name: 'F', slug: 'f', method: 'POST', path: '/', scenarios: [
    { name: 'ok', status: 200, body: '{"fine":true}' }, { name: 'closed', status: 200, behavior: { fault: 'close' } }, { name: 'cut', status: 200, body: '{"long":"0123456789"}', behavior: { fault: 'truncate' } },
    { name: 'bad', status: 200, body: '{"long":"0123456789"}', behavior: { fault: 'invalid-json' } }, { name: 'sse', status: 200, behavior: { stream: [{ event: 'delta', data: { t: '{{request.body.kind}}' } }, { data: '[DONE]' }] } },
  ] });
  for (const s of mock.scenarios.slice(1)) await ok(app, 'POST', `/endpoints/${mock.id}/match-rules`, { when: 'body', key: 'kind', op: 'equals', value: s.name, then: s.id, conditions: { match: 'all', items: [{ when: 'header', key: 'x-on', op: 'equals', value: '1' }] } });
  const call = (kind, on = '1') => post(`${app.ingestUrl}/f`, { kind }, { 'x-on': on });
  assert.deepEqual(await (await call('closed', '0')).json(), { fine: true });
  await assert.rejects(call('closed'));
  await assert.rejects(async () => (await call('cut')).text());
  await assert.rejects(async () => (await call('bad')).json(), SyntaxError);
  const sse = await call('sse');
  assert.match(sse.headers.get('content-type'), /text\/event-stream/);
  assert.equal(await sse.text(), 'event: delta\ndata: {"t":"sse"}\n\ndata: [DONE]\n\n');
  const { items } = await ok(app, 'GET', `/endpoints/${mock.id}/requests/page`);
  assert.equal(items.length, 5);
  const closed = items.find((r) => r.event === 'closed');
  assert.deepEqual([closed.note, closed.status], ['fault: close', 0]);
});

test('webhooks answer as configured and complete provider handshakes', async (t) => {
  const app = await boot(t);
  const hook = await ok(app, 'POST', '/endpoints', { type: 'inspector', name: 'H', slug: 'h', answer: { status: 202, body: '{"got":"{{request.body.id}}"}', handshake: 'meta', verifyToken: 'tk' } });
  const url = `${app.ingestUrl}/h`;
  const answer = await post(url, { id: 'x"y' });
  assert.equal(answer.status, 202);
  assert.deepEqual(await answer.json(), { got: 'x"y' });
  const check = (token) => fetch(`${url}?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${token}`);
  assert.equal(await (await check('tk')).text(), '42');
  assert.equal((await check('no')).status, 403);
  await ok(app, 'PATCH', `/endpoints/${hook.id}`, { answer: { handshake: 'slack' } });
  assert.equal(await (await post(url, { type: 'url_verification', challenge: 'c1' })).text(), 'c1');
  assert.deepEqual(await (await post(url, {})).json(), { received: true });
});

test('every catalogue event is sent as valid JSON, signed when the provider signs', async (t) => {
  const app = await boot(t);
  const secrets = { standard: `whsec_${Buffer.from('a'.repeat(24)).toString('base64')}` };
  for (const provider of EVENT_CATALOG) {
    const hook = await ok(app, 'POST', '/endpoints', { type: 'inspector', name: provider.id, slug: `p-${provider.id}`, ...(provider.signature ? { hmac: { enabled: true, provider: provider.signature, secret: secrets[provider.id] || 'shh', reject: true } } : {}) });
    for (const event of provider.events) {
      const sent = await ok(app, 'POST', '/events/send', { provider: provider.id, type: event.type, endpointId: hook.id });
      assert.equal(sent.status, 200, `${provider.id} ${event.type}: ${sent.error || sent.body}`);
      assert.equal(sent.signature, provider.signature ? 'valid' : null, `${provider.id} ${event.type}`);
      assert.ok(!/\{\{/.test(sent.sentBody));
      JSON.parse(sent.sentBody);
    }
  }
  assert.equal((await api(app, 'POST', '/events/send', { provider: 'stripe', target: `${app.adminUrl}/__sd/api/state` })).status, 400);
});

const SPEC = { openapi: '3.0.0', info: { title: 'Pedidos' }, paths: {
  '/orders/{id}': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } }, 404: { description: 'missing' } } }, delete: { responses: { 204: { description: 'gone' } } } },
  '/orders': { post: { responses: { 201: { content: { 'application/json': { examples: { a: { value: { id: 1 } }, b: { value: { id: 2 } } } } } } } } },
}, components: { schemas: { Order: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, parent: { $ref: '#/components/schemas/Order' }, tags: { type: 'array', items: { enum: ['x'] } } } } } } };

test('API descriptions become mocks', async (t) => {
  const app = await boot(t);
  const plan = await ok(app, 'POST', '/import/preview', { text: JSON.stringify(SPEC) });
  assert.deepEqual(plan.routes.map((r) => `${r.methods} ${r.path} ${r.scenarios.map((s) => s.status)}`), ['GET /orders/{id} 200,404', 'DELETE /orders/{id} 204', 'POST /orders 201,201']);
  assert.equal((await ok(app, 'GET', '/endpoints')).length, 0);
  const made = await ok(app, 'POST', '/import', { text: JSON.stringify(SPEC) });
  assert.equal(made.imported, 3);
  const order = await (await fetch(`${app.ingestUrl}/pedidos/orders/5`)).json();
  assert.deepEqual(order.tags, ['x']);
  assert.equal((await fetch(`${app.ingestUrl}/pedidos/orders/5`, { method: 'DELETE' })).status, 204);
  assert.equal((await api(app, 'POST', '/import/preview', { text: 'hello: [' })).status, 400);
  assert.equal((await api(app, 'POST', '/import/preview', { text: '{"a":1}' })).status, 400);
  // References to files or the network are never followed.
  assert.throws(() => planImport(JSON.stringify({ openapi: '3.0.0', paths: { '/a': { $ref: 'file:///etc/passwd' } } })), /External/);

  const postman = planImport(JSON.stringify({ info: { name: 'P' }, item: [{ name: 'F', item: [{ name: 'Get', request: { method: 'GET', url: { path: ['users', '{{uid}}'] } }, response: [{ name: 'ok', code: 200, body: '{}' }] }] }] }));
  assert.equal(postman.routes[0].path, '/users/:uid');
  const har = planImport(JSON.stringify({ log: { entries: [{ request: { method: 'GET', url: 'https://a.example/x?q=1' }, response: { status: 200, headers: [{ name: 'Set-Cookie', value: 's' }, { name: 'X-A', value: '1' }], content: { mimeType: 'application/json', text: '{"a":1}' } } }] } }));
  assert.deepEqual(har.routes[0].scenarios[0].headers, { 'X-A': '1' });
  assert.deepEqual(parseCurl(`curl -X PUT 'https://a.example/v1?x=1' \\\n -H 'X-Key: it'\\''s' --data-raw '{"a":"b c"}' -u me:pw`), { method: 'PUT', url: 'https://a.example/v1?x=1', headers: { 'X-Key': "it's", Authorization: `Basic ${Buffer.from('me:pw').toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '{"a":"b c"}' });
  assert.equal(exampleFor({ allOf: [{ properties: { a: { type: 'integer' } } }, { properties: { b: { type: 'boolean' } } }] }, (x) => x).b, true);
});

test('a configuration file reproduces a workspace, without secrets, and applying twice changes nothing', async (t) => {
  const app = await boot(t);
  await ok(app, 'POST', '/import', { text: JSON.stringify(SPEC) });
  const mock = await ok(app, 'POST', '/endpoints', { type: 'mock', name: 'Pay', slug: 'pay', method: 'GET', path: '/', scenarios: [{ name: 'ok', status: 200, body: '{"a":1.10}' }, { name: 'no', status: 402, body: '{}' }] });
  await ok(app, 'POST', `/endpoints/${mock.id}/match-rules`, { when: 'query', key: 'x', op: 'equals', value: '1', then: mock.scenarios[1].id });
  await ok(app, 'POST', `/scenarios/${mock.scenarios[0].id}/events`, { name: 'cb', request: { url: 'https://example.com/cb', auth: { enabled: true, method: 'bearer', token: 'cb-secret' } }, schedule: { delayMs: 10 } });
  await ok(app, 'POST', '/endpoints', { type: 'inspector', name: 'Hook', slug: 'hook', auth: 'bearer', authToken: 'hook-secret', forwardTarget: 'http://localhost:9999/' });
  await ok(app, 'POST', '/endpoints', { type: 'mock', protocol: 'websocket', name: 'WS', slug: 'ws' });
  await ok(app, 'POST', '/endpoints', { type: 'mock', protocol: 'graphql', name: 'GQL', slug: 'gql', sdl: 'type Query { a: Int }' });
  const yaml = await (await fetch(`${app.adminUrl}/__sd/api/config`)).text();
  assert.ok(!/cb-secret|hook-secret/.test(yaml));
  assert.match(yaml, /\$\{SIDEGATE_HOOK_AUTH_TOKEN\}/);
  const same = await ok(app, 'POST', '/config/diff', { text: yaml });
  assert.deepEqual([same.create.length, same.update.length, same.unchanged.length], [0, 0, 5], JSON.stringify(same));

  const other = await boot(t);
  const variables = { SIDEGATE_HOOK_AUTH_TOKEN: 'fresh', SIDEGATE_PAY_CB_AUTH_TOKEN: 'fresh2' };
  const applied = await ok(other, 'POST', '/config/apply', { text: yaml, variables });
  assert.deepEqual(applied.problems, []);
  assert.deepEqual(applied.missingVariables, []);
  const again = await ok(other, 'POST', '/config/diff', { text: yaml });
  assert.equal(again.unchanged.length, 5, JSON.stringify(again.update));
  assert.equal((await fetch(`${other.ingestUrl}/pay?x=1`)).status, 402);
  assert.equal(await (await fetch(`${other.ingestUrl}/pay`)).text(), '{"a":1.10}');
  assert.equal((await fetch(`${other.ingestUrl}/pedidos/orders/5`)).status, 200);
  assert.equal((await post(`${other.ingestUrl}/hook`, {}, { authorization: 'Bearer wrong' })).status, 401);
  // A file in fewer words, once applied, is recognised too, until something changes.
  const short = 'sidegate: 1\nendpoints:\n  - { slug: brief, type: inspector, auth: { method: bearer, token: "${BRIEF}" } }\n';
  const plan = async (value) => { const d = await ok(other, 'POST', '/config/diff', { text: short, variables: { BRIEF: value } }); return [d.create.length, d.update.length, d.unchanged.length]; };
  assert.deepEqual(await plan('t1'), [1, 0, 0]);
  await ok(other, 'POST', '/config/apply', { text: short, variables: { BRIEF: 't1' } });
  assert.deepEqual(await plan('t1'), [0, 0, 1]);
  assert.deepEqual(await plan('t2'), [0, 1, 0]);
  await ok(other, 'DELETE', `/endpoints/${other.store.getEndpointBySlug('brief').id}`);
  // A change keeps the history, a mistake keeps the endpoint.
  const before = (await ok(other, 'GET', '/endpoints')).find((e) => e.slug === 'pay');
  const changed = await ok(other, 'POST', '/config/apply', { text: yaml.replace('status: 402', 'status: 409'), variables });
  assert.deepEqual(changed.update.map((u) => u.slug), ['pay']);
  assert.equal((await fetch(`${other.ingestUrl}/pay?x=1`)).status, 409);
  const after = (await ok(other, 'GET', '/endpoints')).find((e) => e.slug === 'pay');
  assert.equal(after.id, before.id);
  assert.ok(after.requestCount >= 3);
  const bad = await ok(other, 'POST', '/config/apply', { text: 'sidegate: 1\nendpoints:\n  - slug: pay\n    type: mock\n    routes: [{ methods: [GET], path: /, scenarios: [{ name: a, status: 99999 }] }]\n' });
  assert.equal(bad.problems[0].slug, 'pay');
  assert.equal((await fetch(`${other.ingestUrl}/pay?x=1`)).status, 409);
  const pruned = await ok(other, 'POST', '/config/apply', { text: 'sidegate: 1\nendpoints: []\n', prune: true });
  assert.equal(pruned.remove.length, 5);
  assert.equal((await ok(other, 'GET', '/endpoints')).length, 0);
});
