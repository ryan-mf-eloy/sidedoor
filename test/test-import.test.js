// Tests of other tools: what is read, what is turned into checks, and that what
// could not be read is said.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTests, readScript, templates } from '../src/tests/importers.js';
import { bootTestApp, api } from './helpers.js';

const plan = (value, options) => planTests(typeof value === 'string' ? value : JSON.stringify(value), options);
const short = (checks) => checks.map(({ on, path, op, value }) => [path ? `${on}.${path}` : on, op, ...(value === undefined ? [] : [value])]);

test('common assertions of scripts become checks', () => {
  const script = `
    const body = pm.response.json();
    const { x } = body;
    let first = body.items[0];
    pm.test("Status", function () { pm.response.to.have.status(201); });
    pm.test("Fast", () => pm.expect(pm.response.responseTime).to.be.below(500));
    pm.test("Many", () => {
      pm.expect(body.name).to.eql("Ana");            // a comment
      pm.expect(first.sku).to.equal('A-1');
      pm.expect(body['odd-key'].id, "message").to.be.a("number");
      pm.expect(body.items).to.have.lengthOf(2);
      pm.expect(body.items.length).to.equal(2);
      pm.expect(body.items.length).to.be.above(0);
      pm.expect(body.active).to.be.true;
      pm.expect(body.deleted).to.not.exist;
      pm.expect(body.error).to.be.undefined;
      pm.expect(body.total).to.be.at.least(10);
      pm.expect(body.tags).to.include("new");
      pm.expect(body).to.have.property("id");
      pm.expect(body.user).to.have.property("role", "admin");
      pm.expect(body.email).to.match(/@example\\.com$/i);
      pm.expect(body.address).to.deep.equal({ city: "Recife" });
      pm.expect(pm.response.code).to.be.oneOf([200, 201]);
      pm.expect(pm.response.headers.get("Content-Type")).to.include("json");
      pm.expect(pm.response.text()).to.not.include("error");
      pm.expect(custom(body)).to.equal(1);
    });
    tests["Old way"] = responseCode.code === 200;
    tests["Has it"] = responseBody.has("token");
    pm.environment.set("token", body.access_token);
    pm.collectionVariables.set("kind", "guest");
    pm.globals.set('when', Date.now());
    postman.setEnvironmentVariable("orderId", first.id);`;
  const found = readScript(script);
  assert.deepEqual(short(found.checks).sort((a, b) => String(a).localeCompare(String(b))), [
    ['status', 'equals', 201], ['status', 'in', [200, 201]], ['status', 'equals', 200], ['time', '<', 500], ['body.name', 'equals', 'Ana'], ['body.items[0].sku', 'equals', 'A-1'], ['body.odd-key.id', 'type', 'number'],
    ['body.items', 'length', 2], ['body.items', 'length', 2], ['body.active', 'equals', true], ['body.deleted', 'not_exists'], ['body.error', 'not_exists'], ['body.total', '>=', 10], ['body.tags', 'contains', 'new'], ['body.id', 'exists'],
    ['body.user.role', 'equals', 'admin'], ['body.email', 'regex', '(?i:@example\\.com$)'], ['body.address', 'matches', { city: 'Recife' }], ['header.Content-Type', 'contains', 'json'], ['text', 'not_contains', 'error'], ['text', 'contains', 'token'],
  ].sort((a, b) => String(a).localeCompare(String(b))));
  assert.deepEqual(found.save.map((s) => [s.name, s.path]), [['token', 'access_token'], ['orderId', 'items[0].id']]);
  assert.deepEqual(found.set, { kind: 'guest', when: '{{now.ms}}' });
  assert.equal(found.unknown, 3, 'the destructuring, the length comparison and the custom function');
  assert.deepEqual(short(readScript("test('x', () => { expect(res.status).to.equal(200); expect(res.getBody().ok).to.eql(true); }); bru.setVar('id', res.body.id)").checks), [['status', 'equals', 200], ['body.ok', 'equals', true]]);
  assert.equal(readScript('').unknown, 0);
});

test('variables of other tools get names that work here', () => {
  assert.equal(templates('{{base_url}}/{{user name}}/{{$guid}}/{{$timestamp}}/{{$randomEmail}}/{{a.b}}'), '{{base_url}}/{{user_name}}/{{uuid}}/{{now.unix}}/{{fake.email}}/{{a_b}}');
  assert.equal(templates('{{$randomInt 5 10}} {{$nothing.known}}'), '{{randomInt 5 10}} {{nothing_known}}');
  assert.equal(templates('{{ _.token }} <<legacy>>'), '{{token}} {{legacy}}');
});

const POSTMAN = {
  info: { name: 'Shop', schema: 'v2.1.0' }, auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] }, variable: [{ key: 'baseUrl', value: 'http://shop.test' }, { key: 'pass', value: 'x', type: 'secret' }],
  item: [
    { name: 'Log in', request: { method: 'POST', auth: { type: 'noauth' }, url: '{{baseUrl}}/login', body: { mode: 'raw', raw: '{"u": "{{user}}"}', options: { raw: { language: 'json' } } } }, event: [{ listen: 'test', script: { exec: ['pm.environment.set("token", pm.response.json().token);'] } }, { listen: 'prerequest', script: { exec: ['pm.variables.set("user", "ana");'] } }] },
    { name: 'Orders', item: [
      { name: 'Create', request: { method: 'POST', url: { raw: '{{baseUrl}}/users/:id/orders?x=1', variable: [{ key: 'id', value: '7' }] }, header: [{ key: 'X-A', value: '1' }, { key: 'X-Off', value: '1', disabled: true }, { key: 'Host', value: 'x' }], body: { mode: 'urlencoded', urlencoded: [{ key: 'a', value: '1' }] } }, event: [{ listen: 'test', script: { exec: ['pm.response.to.be.success;', 'somethingElse();'] } }] },
      { name: 'Deep', item: [{ name: 'Get', request: 'http://shop.test/x' }] },
    ] },
  ],
};
test('a Postman collection keeps its order, folders, sign-in and variables', () => {
  const found = plan(POSTMAN);
  assert.equal(found.kind, 'postman');
  assert.deepEqual(found.tests.map((t) => [t.name, t.suite, t.steps.length]), [['Orders / Deep', 'Shop', 2], ['Orders', 'Shop', 2], ['Shop', 'Shop', 2]].sort((a, b) => found.tests.findIndex((t) => t.name === a[0]) - found.tests.findIndex((t) => t.name === b[0])));
  const root = found.tests.find((t) => t.name === 'Shop');
  assert.deepEqual(root.steps[0].values, { user: 'ana' });
  assert.deepEqual([root.steps[1].auth, root.steps[1].save[0].path, root.steps[1].bodyType], [undefined, 'token', 'json']);
  const [first, create] = found.tests.find((t) => t.name === 'Orders').steps;
  assert.equal(first.test, 'Shop');
  assert.equal(create.url, '{{baseUrl}}/users/7/orders?x=1');
  assert.deepEqual(create.headers, { 'X-A': '1' });
  assert.deepEqual(create.auth, { type: 'bearer', token: '{{token}}' });
  assert.deepEqual(JSON.parse(create.body), { a: '1' });
  // Shared values are defaults of each test; private ones go into an environment.
  assert.deepEqual([root.variables, found.environments], [{ baseUrl: 'http://shop.test' }, [{ name: 'Shop', variables: [{ name: 'pass', value: 'x', secret: true }] }]]);
  assert.equal(found.tests[0].name, 'Shop', 'the sign-in at the top comes first');
  assert.match(found.warnings.join(' '), /1 line of script could not be turned into checks.*“somethingElse\(\);”/);
  assert.equal(plan(POSTMAN, { split: 'request', suite: 'Mine' }).tests.length, 3);
  const env = plan({ name: 'Staging', values: [{ key: 'baseUrl', value: 'http://s', enabled: true }, { key: 'k', value: '1', type: 'secret' }], _postman_variable_scope: 'environment' });
  assert.deepEqual([env.tests.length, env.environments[0].variables.length], [0, 2]);
});

test('Insomnia, Hoppscotch and Bruno', () => {
  const four = plan({ _type: 'export', __export_format: 4, resources: [
    { _id: 'w', _type: 'workspace', name: 'W' }, { _id: 'f', _type: 'request_group', parentId: 'w', name: 'F' }, { _id: 'e', _type: 'environment', parentId: 'w', data: { base: 'http://a', nested: { k: 1 } } },
    { _id: 'r', _type: 'request', parentId: 'f', name: 'R', method: 'POST', url: '{{ _.base }}/x', body: { mimeType: 'application/json', text: '{"a":1}' }, authentication: { type: 'basic', username: 'u', password: 'p' }, headers: [{ name: 'X', value: '1' }], afterResponseScript: 'insomnia.test("s", () => { insomnia.response.to.have.status(200); });' }] });
  assert.deepEqual([four.kind, four.tests[0].name, four.tests[0].steps[0].url, four.tests[0].steps[0].auth.user], ['insomnia', 'F', '{{base}}/x', 'u']);
  assert.deepEqual(four.environments[0].variables.map((v) => v.name), ['base', 'nested_k']);
  assert.deepEqual(short(four.tests[0].steps[0].checks), [['status', 'equals', 200]]);
  const five = plan('type: collection.insomnia.rest/5.0\nname: Five\ncollection:\n  - name: Get\n    url: http://a/{{ _.id }}\n    method: GET\nenvironments:\n  data: { id: 3 }\n');
  assert.deepEqual([five.kind, five.tests[0].name, five.tests[0].steps[0].url], ['insomnia', 'Five', 'http://a/{{id}}']);
  const hopp = plan([{ v: 2, name: 'H', folders: [], requests: [{ name: 'G', method: 'GET', endpoint: '<<base>>/x', params: [{ key: 'q', value: '1', active: true }], headers: [], auth: { authActive: true, authType: 'bearer', token: 't' }, body: { contentType: null, body: null }, testScript: 'pw.test("s", () => { pw.expect(pw.response.status).toBe(200); pw.expect(pw.response.body.ok).toBe(true); });' }] }]);
  assert.deepEqual([hopp.kind, hopp.tests[0].steps[0].url, hopp.tests[0].steps[0].auth.token], ['hoppscotch', '{{base}}/x', 't']);
  assert.deepEqual(short(hopp.tests[0].steps[0].checks), [['status', 'equals', 200], ['body.ok', 'equals', true]]);
  const bru = plan('meta {\n  name: Create\n  type: http\n}\n\npost {\n  url: {{host}}/orders\n  body: json\n}\n\nheaders {\n  X-A: 1\n  ~X-Off: 1\n}\n\nauth:bearer {\n  token: {{t}}\n}\n\nbody:json {\n  {\n    "a": { "b": 1 }\n  }\n}\n\nassert {\n  res.status: eq 201\n  res.body.id: isDefined\n}\n\nvars:post-response {\n  id: res.body.id\n}\n');
  assert.equal(bru.kind, 'bruno');
  const [step] = bru.tests[0].steps;
  assert.deepEqual([step.method, step.url, JSON.parse(step.body), step.headers, step.auth.token, step.save[0].name], ['POST', '{{host}}/orders', { a: { b: 1 } }, { 'X-A': '1' }, '{{t}}', 'id']);
  assert.deepEqual(short(step.checks), [['status', 'equals', '201'], ['body.id', 'exists']]);
});

test('HAR, OpenAPI, curl and .http files', () => {
  const entry = (method, url, mimeType = 'application/json', extra = {}) => ({ request: { method, url, headers: [{ name: 'Authorization', value: 'Bearer private' }, { name: 'X-A', value: '1' }], ...extra }, response: { status: 200, content: { mimeType } } });
  const har = plan({ log: { entries: [entry('GET', 'https://a.test/app.js', 'text/javascript'), entry('POST', 'https://a.test/api?q=1', 'application/json', { postData: { mimeType: 'application/json', text: '{"a":1}' } }), entry('GET', 'https://b.test/x')] } });
  assert.deepEqual(har.tests.map((t) => [t.name, t.variables.baseUrl, t.steps[0].url]), [['Calls to a.test', 'https://a.test', '{{baseUrl}}/api?q=1'], ['Calls to b.test', 'https://b.test', '{{baseUrl}}/x']]);
  assert.ok(!JSON.stringify(har).includes('private'));

  const openapi = plan({ openapi: '3.0.0', info: { title: 'Pets' }, servers: [{ url: 'http://pets.test/v1' }], components: { schemas: { Pet: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, parent: { $ref: '#/components/schemas/Pet' }, tag: { type: 'string', nullable: true } } } } },
    paths: { '/pets/{id}': { parameters: [{ name: 'id', in: 'path', schema: { type: 'integer', example: 7 } }], get: { tags: ['pets'], responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } }, 404: {} } }, delete: { tags: ['pets'], responses: { 204: {} } } }, '/pets': { post: { summary: 'Add', requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } }, responses: { 201: {} } } } } });
  assert.deepEqual(openapi.tests.map((t) => [t.name, t.steps.length, t.variables.baseUrl]), [['pets', 2, 'http://pets.test/v1'], ['All operations', 1, 'http://pets.test/v1']]);
  assert.equal(openapi.tests[0].steps[0].url, '{{baseUrl}}/pets/7');
  assert.equal(openapi.tests[0].steps[0].checks[1].op, 'schema');
  assert.deepEqual(short(openapi.tests[0].steps[1].checks), [['status', 'equals', 204]]);

  const curl = plan("curl -X POST https://a.test/x -H 'Content-Type: application/json' \\\n  -d '{\"a\":1}'\ncurl https://a.test/y");
  assert.deepEqual(curl.tests[0].steps.map((s) => [s.method, s.url, s.bodyType]), [['POST', 'https://a.test/x', 'json'], ['GET', 'https://a.test/y', 'none']]);

  const file = plan('@host = http://a.test\n@id=5\n\n### Create\nPOST {{host}}/orders HTTP/1.1\nContent-Type: application/json\n\n{ "a": 1 }\n\n> {%\n client.test("ok", function() { client.assert(response.status === 201, "x"); });\n client.global.set("order", response.body.id);\n%}\n\n###\n# @name read\nGET {{host}}/orders/{{id}}\n  ?full=1\n  &x=2\nX-A: 1\n');
  assert.equal(file.kind, 'http');
  assert.deepEqual(file.tests[0].variables, { host: 'http://a.test', id: '5' });
  assert.deepEqual(file.tests[0].steps.map((s) => [s.name, s.url]), [['Create', '{{host}}/orders'], ['read', '{{host}}/orders/{{id}}?full=1&x=2']]);
  assert.deepEqual([short(file.tests[0].steps[0].checks), file.tests[0].steps[0].save[0].path, JSON.parse(file.tests[0].steps[0].body)], [[['status', 'equals', 201]], 'id', { a: 1 }]);
});

test('what is not a test is refused in words, and a bad test does not stop the others', async (t) => {
  for (const [text, message] of [['', /Nothing to import/], ['hello', /Not valid|Not recognised/], ['{"a":1}', /Not recognised/], ['{"info":{"name":"x"},"item":[]}', /no requests/]]) assert.throws(() => planTests(text), message);
  const mixed = plan('tests:\n  - { name: Good, steps: [{ wait: 1 }] }\n  - { name: Bad, steps: [{ wait: x }] }\n  - { name: Good, steps: [{ wait: 1 }] }\n');
  assert.deepEqual(mixed.tests.map((item) => item.name), ['Good', 'Good (2)']);
  assert.match(mixed.warnings[0], /"Bad" was left out: step 1: Must be an integer/);

  const app = await bootTestApp();
  t.after(() => app.close());
  const preview = await api(app, 'POST', '/tests/import/preview', { text: JSON.stringify(POSTMAN) });
  assert.equal(preview.json.tests.length, 3);
  assert.equal(app.ctx.tests.store.list(app.store.getActiveWorkspace()).length, 0, 'a preview creates nothing');
  const twice = [];
  for (let i = 0; i < 2; i++) twice.push((await api(app, 'POST', '/tests/import', { text: JSON.stringify(POSTMAN), names: ['Orders'] })).json);
  // What it needs comes along, also under another name the second time.
  assert.deepEqual(twice.map((r) => [r.created.map((item) => item.name), r.environments[0].name]), [[['Shop', 'Orders'], 'Shop'], [['Shop (2)', 'Orders (2)'], 'Shop (2)']]);
  assert.equal((await api(app, 'GET', `/tests/${twice[1].created[1].id}`)).json.steps[0].test, 'Shop (2)');
  assert.equal((await api(app, 'POST', '/tests/import', { text: '{' })).status, 400);
});

test('what does not fit costs only itself, and is told', () => {
  const item = (name, request, exec) => ({ name, request, ...(exec ? { event: [{ listen: 'test', script: { exec: [exec] } }] } : {}) });
  const found = plan({ info: { name: 'P' }, variable: [{ key: 'api.url', value: 'http://a.test' }], item: [
    item('Good', { method: 'GET', url: '{{api.url}}/x' }, "pm.expect(pm.response.text()).to.match(/a{2,1}/); pm.expect(pm.response.text()).to.include('x').and.not.include('y');"),
    item('Odd', { method: 'PROPFIND', url: 'http://a.test' }), item('Empty', { method: 'GET', url: '' }),
    item('No raw', { method: 'POST', url: { protocol: 'https', host: ['a', 'test'], port: '8443', path: ['v1', 'x'], query: [{ key: 'q', value: '1' }] }, body: { mode: 'urlencoded', urlencoded: [{ key: 'ids', value: '1' }, { key: 'ids', value: '2' }] } }, "pm.expect(pm.response.json().list).to.be.an('array').that.is.not.empty; pm.expect(pm.response.json().text).to.equal('Done :)');"),
    item('File', { method: 'POST', url: 'http://a.test', body: { mode: 'formdata', formdata: [{ key: 'f', type: 'file', src: '/tmp/a.png' }] } }),
  ] });
  assert.deepEqual(found.tests[0].steps.map((s) => s.name), ['Good', 'No raw', 'File']);
  const [good, raw] = found.tests[0].steps;
  assert.equal(good.url, '{{api_url}}/x');
  assert.deepEqual(found.tests[0].variables, { api_url: 'http://a.test' });
  assert.deepEqual(short(good.checks), [['text', 'contains', 'x'], ['text', 'not_contains', 'y']]);
  assert.deepEqual([raw.url, JSON.parse(raw.body)], ['https://a.test:8443/v1/x?q=1', { ids: ['1', '2'] }]);
  assert.deepEqual(short(raw.checks), [['body.list', 'type', 'array'], ['body.list', 'not_empty'], ['body.text', 'equals', 'Done :)']]);
  assert.match(found.warnings.join('\n'), /1 request sends a file[\s\S]*3 parts do not fit here and were left out: Good: [\s\S]*Odd: [\s\S]*Empty: /);
});

test('recordings and descriptions keep private values out and can run', () => {
  const entry = (method, url, status, extra = {}) => ({ request: { method, url, headers: [{ name: 'X-Auth-Token', value: 'private-1' }, { name: 'If-None-Match', value: '1' }], ...extra }, response: { status, content: { mimeType: 'application/json' } } });
  const har = plan({ log: { entries: [entry('POST', 'https://a.test/login?access_token=private-2&page=2', 302, { postData: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'user', value: 'ana' }, { name: 'password', value: 'private-3' }] } }), entry('GET', 'https://a.test/me', 304), entry('POST', 'https://a.test/x', 200, { postData: { mimeType: 'application/json', text: '{"card":{"token":"private-4"},"n":1}' } })] } });
  assert.ok(!JSON.stringify(har).includes('private-'));
  const [login, next] = har.tests[0].steps;
  assert.deepEqual([login.url, login.followRedirects, JSON.parse(login.body), JSON.parse(next.body)], ['{{baseUrl}}/login?access_token={{access_token}}&page=2', false, { user: 'ana', password: '{{password}}' }, { card: { token: '{{token}}' }, n: 1 }]);
  assert.deepEqual(Object.keys(har.tests[0].variables).sort(), ['access_token', 'baseUrl', 'password', 'token']);
  assert.match(har.warnings.join(' '), /Fill them in before you run/);
  const api_ = plan({ openapi: '3.0.0', info: { title: 'S' }, components: { securitySchemes: { b: { type: 'http', scheme: 'bearer' }, k: { type: 'apiKey', in: 'header', name: 'X-K' } } }, security: [{ b: [] }], paths: { '/a': { get: { responses: { 200: {} } }, post: { security: [{ k: [] }], responses: { 201: {} } }, delete: { security: [], responses: { 204: {} } } } } });
  assert.deepEqual(api_.tests[0].steps.map((s) => s.auth && [s.auth.type, s.auth.name, s.auth.token]), [['bearer', undefined, '{{token}}'], ['apikey', 'X-K', '{{apiKey}}'], undefined]);
});

test('the smaller formats keep what they say', () => {
  const insomnia = plan({ _type: 'export', resources: [{ _id: 'w', _type: 'workspace', name: 'W' }, { _id: 's', _type: 'websocket_request', parentId: 'w', name: 'S', url: 'ws://a' }, { _id: 'r', _type: 'request', parentId: 'w', name: 'R', method: 'GET', url: 'http://a.test/:id', pathParameters: [{ name: 'id', value: '7' }], parameters: [{ name: 'a', value: '1' }, { name: 'a', value: '2' }], headers: [{ name: 'X', value: "{% uuid 'v4' %}" }] }] });
  assert.equal(insomnia.tests[0].steps[0].url, 'http://a.test/7?a=1&a=2');
  assert.match(insomnia.warnings.join(' '), /1 template tags of Insomnia.*1 item was left out/);
  const file = plan('PROPFIND http://a.test/dav\n\n### Create\nPOST http://a.test/{{ my id }}/x HTTP/1.1\n\n# a title\ntext\n');
  assert.deepEqual([file.tests[0].steps.length, file.tests[0].steps[0].url, file.tests[0].steps[0].body], [1, 'http://a.test/{{my_id}}/x', '# a title\ntext']);
  const curl = plan("curl -G http://a.test/s -d q=1\ncurl -I http://a.test/h\ncurl http://a.test/u -F name=x -F 'file=@/tmp/a.txt;type=text/plain'\ncurl http://a.test/f -d @body.json");
  assert.deepEqual(curl.tests[0].steps.map((s) => [s.method, s.url, s.bodyType]), [['GET', 'http://a.test/s?q=1', 'none'], ['HEAD', 'http://a.test/h', 'none'], ['POST', 'http://a.test/u', 'multipart'], ['POST', 'http://a.test/f', 'none']]);
  assert.deepEqual(JSON.parse(curl.tests[0].steps[2].body), { name: 'x', file: { filename: 'a.txt', content: '' } });
  const bru = plan('meta {\n  name: K\n}\n\nget {\n  url: http://a.test/:id\n}\n\nparams:path {\n  id: 7\n}\n\nauth:apikey {\n  key: X-K\n  value: {{k}}\n  placement: header\n}\n');
  assert.deepEqual([bru.tests[0].steps[0].url, bru.tests[0].steps[0].auth.name], ['http://a.test/7', 'X-K']);
  assert.throws(() => planTests('a: &a\n  b: *a\ntests: []\n'), /refers to itself|Not recognised|Nothing/);
});

test('hostile documents are read quickly', () => {
  const started = performance.now();
  templates(`{{${' '.repeat(50_000)}`);
  templates('{{'.repeat(50_000));
  for (const part of ['expect(', 'expect((', 'pm.expect(a).to', "pm.expect('", 'const a = b.c;', 'pm.test("a", () => { ', 'tests["a"] = ', '{% ']) readScript(part.repeat(2_000));
  assert.ok(performance.now() - started < 5_000, `${Math.round(performance.now() - started)} ms`);
});

test('tests that need each other are connected, and what is only true sometimes is not checked always', () => {
  const step = (name, url, exec = [], more = {}) => ({ name, request: { method: 'GET', url, ...more }, event: [{ listen: 'test', script: { exec } }] });
  const doc = { info: { name: 'Shop' }, variable: [{ key: 'host', value: 'http://a.test' }, { key: 'pass', value: 'p', type: 'secret' }, { key: 'unused', value: '1' }], item: [
    { name: 'Auth', item: [step('Sign in', '{{host}}/login?p={{pass}}', ["pm.environment.set('token', pm.response.json().token);"])] },
    { name: 'Orders', item: [step('List', '{{host}}/orders', ['const d = pm.response.json();', 'if (d.items.length > 0) {', "  pm.expect(d.items[0].sku).to.be.a('string');", "} else { pm.expect(d.empty).to.be.true; }", 'pm.response.to.have.status(200);', 'for (const x of d.items) pm.expect(x.id).to.exist;'], { header: [{ key: 'Authorization', value: 'Bearer {{token}}' }] })] },
  ] };
  const found = plan(doc);
  const [, orders] = found.tests;
  assert.deepEqual([orders.steps[0].type, orders.steps[0].test], ['test', 'Auth']);
  assert.deepEqual(short(orders.steps[1].checks), [['status', 'equals', 200]]);
  assert.match(found.warnings.join(' '), /3 lines of script.*“pm\.expect\(d\.items\[0\]\.sku\)/);
  assert.match(found.warnings.join(' '), /“Orders” begins with “Auth”, which saves \{\{token\}\}/);
  assert.deepEqual([orders.variables, found.environments], [{ host: 'http://a.test' }, [{ name: 'Shop', variables: [{ name: 'pass', value: 'p', secret: true }] }]]);
  const whole = plan(doc, { split: 'collection' });
  assert.deepEqual([whole.tests.length, whole.tests[0].steps.length], [1, 2]);
});

test('nothing private is kept from a recording, whatever its body calls itself', () => {
  const entry = (mimeType, text, more = {}) => ({ request: { method: 'POST', url: 'http://shop.test/login', headers: [{ name: 'Content-Type', value: mimeType }], postData: { mimeType, text, ...more } }, response: { status: 200, content: { mimeType: 'application/json' } } });
  const multipart = '--XX\r\nContent-Disposition: form-data; name="password"\r\n\r\nhunter2-pw\r\n--XX\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--XX--';
  const found = plan({ log: { entries: [entry('application/x-www-form-urlencoded', 'user=ann&password=hunter2-pw'), entry('text/plain;charset=UTF-8', '{"pin":"hunter2-pw","list":[{"pwd":"hunter2-pw"}]}'), entry('multipart/form-data; boundary=XX', multipart), entry('application/xml', '<a><password>hunter2-pw</password></a>'), entry('application/json', '{"max_tokens":100}')] } });
  assert.ok(!JSON.stringify(found).includes('hunter2'), JSON.stringify(found.tests));
  assert.deepEqual(found.tests[0].steps.map((step) => step.bodyType), ['form', 'json', 'multipart', 'text', 'json']);
  assert.match(found.tests[0].steps[4].body, /100/);
});

test('scripts with ways out, requests without a scheme, and names that come twice', () => {
  const code = "pm.test('if (a) // not a comment', () => { pm.response.to.have.status(200); });\npm.test('late', () => { if (!x) return; pm.expect(pm.response.json().a).to.equal(1); });\npm.expect(pm.response.json().url).to.equal('http://a // b');";
  const read = readScript(code);
  assert.deepEqual(short(read.checks), [['status', 'equals', 200], ['body.url', 'equals', 'http://a // b']]);
  assert.deepEqual(read.lines, ['pm.expect(pm.response.json().a).to.equal(1);']);
  const file = plan('GET localhost:3000/a\n\n###\nPOST /b\nHost: shop.test\n\n{"a":1}\n');
  assert.deepEqual(file.tests[0].steps.map((step) => step.url), ['http://localhost:3000/a', 'http://shop.test/b']);
  const item = (name, exec = [], header = []) => ({ name, request: { method: 'GET', url: 'http://a.test', header, body: { mode: 'formdata', formdata: [] } }, event: [{ listen: 'test', script: { exec } }] });
  const twice = plan({ info: { name: 'C' }, item: [item('Login'), item('Login ', ["pm.environment.set('token', pm.response.json().t);"]), item('Me', [], [{ key: 'X', value: '{{token}}' }]), ...Array.from({ length: 400 }, (_, i) => item(`n${i}`, [], [{ key: 'X', value: '{{token}}' }]))] }, { split: 'request' });
  assert.equal(twice.tests.find((one) => one.name === 'Me').steps[0].test, 'Login (2)');
  const whole = plan({ info: { name: 'C' }, item: Array.from({ length: 420 }, (_, i) => item(`n${i}`, i ? [] : ["pm.environment.set('token', pm.response.json().t);"], [{ key: 'X', value: '{{token}}' }])) }, { split: 'collection' });
  assert.equal(whole.tests.reduce((sum, one) => sum + one.steps.filter((step) => step.type === 'request').length, 0), 420, 'none is lost where they are split');
  const tags = plan({ _type: 'export', resources: [{ _id: 'w', _type: 'workspace', name: 'W' }, { _id: 'r', parentId: 'w', _type: 'request', name: 'R', method: 'GET', url: 'http://a.test/{% x', headers: [{ name: 'A', value: '%} b' }] }] });
  assert.equal(tags.tests.length, 1);
});
