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
    ['body.user.role', 'equals', 'admin'], ['body.email', 'regex', '@example\\.com$'], ['body.address', 'matches', { city: 'Recife' }], ['header.Content-Type', 'contains', 'json'], ['text', 'not_contains', 'error'], ['text', 'contains', 'token'],
  ].sort((a, b) => String(a).localeCompare(String(b))));
  assert.deepEqual(found.save.map((s) => [s.name, s.path]), [['token', 'access_token'], ['orderId', 'items[0].id']]);
  assert.deepEqual(found.set, { kind: 'guest', when: '{{now.ms}}' });
  assert.equal(found.unknown, 3, 'the destructuring, the length comparison and the custom function');
  assert.deepEqual(short(readScript("test('x', () => { expect(res.status).to.equal(200); expect(res.getBody().ok).to.eql(true); }); bru.setVar('id', res.body.id)").checks), [['status', 'equals', 200], ['body.ok', 'equals', true]]);
  assert.equal(readScript('').unknown, 0);
});

test('variables of other tools get names that work here', () => {
  assert.equal(templates('{{base_url}}/{{user name}}/{{$guid}}/{{$timestamp}}/{{$randomEmail}}/{{a.b}}'), '{{base_url}}/{{user_name}}/{{uuid}}/{{now.unix}}/{{fake.email}}/{{a.b}}');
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
  assert.deepEqual(found.tests.map((t) => [t.name, t.suite, t.steps.length]), [['Orders / Deep', 'Shop', 1], ['Orders', 'Shop', 1], ['Shop', 'Shop', 2]].sort((a, b) => found.tests.findIndex((t) => t.name === a[0]) - found.tests.findIndex((t) => t.name === b[0])));
  const root = found.tests.find((t) => t.name === 'Shop');
  assert.deepEqual(root.steps[0].values, { user: 'ana' });
  assert.deepEqual([root.steps[1].auth, root.steps[1].save[0].path, root.steps[1].bodyType], [undefined, 'token', 'json']);
  const [create] = found.tests.find((t) => t.name === 'Orders').steps;
  assert.equal(create.url, '{{baseUrl}}/users/7/orders?x=1');
  assert.deepEqual(create.headers, { 'X-A': '1' });
  assert.deepEqual(create.auth, { type: 'bearer', token: '{{token}}' });
  assert.deepEqual(JSON.parse(create.body), { a: '1' });
  assert.deepEqual(found.environments, [{ name: 'Shop', variables: [{ name: 'baseUrl', value: 'http://shop.test' }, { name: 'pass', value: 'x', secret: true }] }]);
  assert.match(found.warnings[0], /^1 line of script could not be turned into checks/);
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
  assert.match(mixed.warnings[0], /"Bad" was left out: steps\.0\.ms/);

  const app = await bootTestApp();
  t.after(() => app.close());
  const preview = await api(app, 'POST', '/tests/import/preview', { text: JSON.stringify(POSTMAN) });
  assert.equal(preview.json.tests.length, 3);
  assert.equal(app.ctx.tests.store.list(app.store.getActiveWorkspace()).length, 0, 'a preview creates nothing');
  const twice = [];
  for (let i = 0; i < 2; i++) twice.push((await api(app, 'POST', '/tests/import', { text: JSON.stringify(POSTMAN), names: ['Orders'] })).json);
  assert.deepEqual(twice.map((r) => [r.created[0].name, r.environments[0].name]), [['Orders', 'Shop'], ['Orders (2)', 'Shop (2)']]);
  assert.equal((await api(app, 'POST', '/tests/import', { text: '{' })).status, 400);
});
