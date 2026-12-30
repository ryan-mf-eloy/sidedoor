// Tests people write in Sidegate: how they are read, what each step does, what a
// failure says, and that nothing leaks from one test or into a report.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { TestRunError, startSidegate } from '../src/sdk.js';
import { checkProblem, difference, equal, evaluateCheck } from '../src/tests/checks.js';
import { CookieJar } from '../src/tests/cookies.js';
import { duration, normalize, shortTest } from '../src/tests/definition.js';
import { isCredentialName } from '../src/tests/names.js';
import { html, junit } from '../src/tests/report.js';

const signedBy = (secret, header, body) => { const [, time, given] = /t=(\d+),v1=(\w+)/.exec(header || '') || []; return !!given && given === createHmac('sha256', secret).update(`${time}.${body}`).digest('hex'); };

let sg;
let shop;
let base;
let calls = [];
const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };
before(async () => {
  sg = await startSidegate();
  await sg.mock({ slug: 'payments', name: 'Payments', method: 'POST', path: '/charges', scenarios: [{ name: 'Approved', status: 201, body: { id: 'ch_1', status: 'paid' } }, { name: 'Declined', status: 402, body: { error: 'declined' } }] });
  await sg.webhook({ slug: 'events', name: 'Events', hmac: { enabled: true, provider: 'stripe', secret: 'whsec_known', reject: true } });
  let ready = 0;
  const seen = new Set();
  shop = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (url.pathname === '/login') return json(res, 200, { access_token: 'tok_very_secret', user: { roles: ['admin', 'dev'] } }, { 'set-cookie': ['sid=abc; Path=/; HttpOnly', 'evil=1; Domain=example.com'] });
    if (url.pathname === '/me') return json(res, /sid=abc/.test(req.headers.cookie || '') ? 200 : 401, { cookie: req.headers.cookie || '' });
    if (url.pathname === '/session') { const name = url.searchParams.get('name'); return json(res, 200, { name, cookie: req.headers.cookie || '' }, name ? { 'set-cookie': `name=${name}; Path=/` } : {}); }
    if (url.pathname === '/old') { res.writeHead(302, { location: '/me' }); return res.end(); }
    if (url.pathname === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
    if (url.pathname === '/echo') return json(res, 200, { method: req.method, query: Object.fromEntries(url.searchParams), headers: req.headers, body });
    if (url.pathname === '/slow') { setTimeout(() => res.end('late'), 2000).unref(); return undefined; }
    if (url.pathname === '/eventually') return json(res, 200, { done: ++ready >= 3 });
    if (url.pathname === '/broken') return json(res, 500, { error: 'down' });
    if (url.pathname === '/hook') { const { id } = JSON.parse(body); const again = seen.has(id); seen.add(id); return json(res, signedBy('whsec_app_secret', req.headers['stripe-signature'], body) ? 200 : 400, { again }); }
    if (url.pathname === '/checkout') { const answer = await fetch(`${sg.url}/payments/charges`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }); return json(res, answer.status, { order: 'o_9', charge: await answer.json() }); }
    return json(res, 404, {});
  });
  const sockets = new WebSocketServer({ server: shop });
  sockets.on('connection', (socket) => { socket.send('{"type":"hello"}'); socket.on('message', (data) => { const { type } = JSON.parse(data); if (type === 'bye') socket.close(4001); else socket.send(JSON.stringify({ type: `${type}-ok`, at: 1 })); }); });
  await new Promise((resolve) => { shop.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${shop.address().port}`;
});
after(async () => { shop.close(); shop.closeAllConnections(); await sg.stop(); });
const ok = (steps, extra = {}, options = {}) => sg.test({ name: 'T', variables: { shop: base }, steps, ...extra }, options).then((run) => run.results[0]);
const bad = (steps, extra, options) => ok(steps, extra, options).then(() => assert.fail('should have failed'), (error) => { assert.ok(error instanceof TestRunError, error.stack); return error.run.results[0]; });

test('values are compared the way a person means it', () => {
  assert.ok(equal(10, '10'));
  assert.ok(equal(true, 'true'));
  assert.ok(equal({ a: [1, { b: 2 }] }, '{"a":[1,{"b":2}]}'));
  assert.ok(!equal({ a: 1 }, { a: 1, b: 2 }));
  assert.ok(!equal(null, undefined));
  assert.equal(difference({ status: 'paid', items: [{ id: '*' }] }, { status: 'paid', items: [{ id: 1, x: 2 }], more: 1 }), null);
  assert.match(difference({ a: { b: 1 } }, { a: { b: 2 } }), /a\.b should be 1, but is 2/);
  assert.match(difference({ a: '*' }, {}), /a is missing/);
  const subject = { status: 200, body: { id: 7, items: [{ sku: 'A' }, { sku: 'B' }], empty: '', none: null, 'odd key': 1 }, headers: { 'Content-Type': 'application/json' }, time: 12, variables: { x: '5' } };
  for (const [on, path, op, value, passed] of [
    ['body', 'items[1].sku', 'equals', 'B', true], ['body', 'items.0.sku', 'equals', 'A', true], ['body', 'items', 'length', 2, true], ['body', 'items.length', '>', 1, true], ['body', '["odd key"]', 'equals', 1, true],
    ['body', 'nope', 'exists', undefined, false], ['body', 'none', 'exists', undefined, true], ['body', 'nope', 'not_exists', undefined, true], ['body', 'empty', 'empty', undefined, true], ['body', 'nope', '>', 0, false],
    ['header', 'content-type', 'contains', 'json', true], ['time', '', '<', 1000, true], ['status', '', 'in', '200, 201', true], ['status', '', 'in', [404], false], ['body', 'id', 'type', 'integer', true], ['body', 'none', 'type', 'null', true],
    ['body', '', 'schema', { type: 'object', required: ['id'], properties: { id: { type: 'string' } } }, false], ['body', '', 'matches', '{"items":[{"sku":"A"}]}', true], ['body', 'items', 'contains', { sku: 'B' }, true], ['variable', 'x', 'equals', 5, true], ['body', 'id', 'regex', '^\\d$', true], ['body', '__proto__', 'exists', undefined, false],
  ]) assert.equal(evaluateCheck({ on, path, op, value }, subject).passed, passed, `${on} ${path} ${op} ${JSON.stringify(value)}`);
  assert.equal(evaluateCheck({ on: 'status', op: 'equals', value: 201 }, subject).message, 'Status should be 201, but got 200');
  assert.deepEqual(checkProblem({ on: 'status', op: '>', value: 'x' }), ['value', 'Must be a number']);
  assert.deepEqual(checkProblem({ on: 'body', op: 'regex', value: '(' })[0], 'value');
  assert.equal(checkProblem({ on: 'status', op: '>', value: '{{min}}' }), null);
});

test('a test keeps its meaning between the short and the full form', () => {
  assert.deepEqual([duration('1.5s'), duration('200'), duration('2m'), duration('soon')], [1500, 200, 120_000, 'soon']);
  const written = {
    name: 'All of it', suite: 'S', tags: 'a, b', timeout: '2m', every: '1h', retries: 1, variables: { a: 1 }, data: [{ name: 'x', n: 1 }],
    steps: [
      { request: 'POST http://x.test/a', name: 'Send', body: { a: { b: 1 } }, headers: { X: 1 }, query: { q: 'v' }, auth: { type: 'bearer', token: '{{t}}' }, timeout: '5s', times: 3, concurrency: 2, checks: [{ status: 201 }, { 'body.id': { exists: true } }, { 'body.n': { '>': 1, '<=': 9 } }, { body: { is: { a: 1 } } }], save: { id: 'body.id', code: { from: 'text', match: 'x(.)' } }, retry: { within: '2s', every: '100ms' }, continueOnFailure: true, delay: '10ms' },
      { request: 'http://x.test/form', form: { a: '1' } }, { request: 'http://x.test/q', graphql: { query: '{ a { b } }', variables: { v: 1 } } }, { request: 'GET http://x.test/' }, { request: 'POST http://x.test/t', body: 'plain' },
      { event: 'stripe charge.refunded', to: 'events', secret: 's', duplicates: 2, sign: false }, { expect: 'payments', method: 'POST', where: { 'body.id': 1 }, exactly: 0, within: '1s', onlyNew: true }, { expect: 'payments', atLeast: 2, where: [{ when: 'header', key: 'x', op: 'exists' }] },
      { mock: 'payments', route: 'POST /charges', respond: 'Declined' }, { mock: 'payments', fail: 2 }, { mock: 'payments', remember: { a: 1 } }, { mock: 'payments', reset: true }, { wait: '3s' }, { set: { b: 2 } }, { check: { 'variable.b': 2 } },
      { websocket: 'chat', messages: [{ send: { a: 1 }, within: '1s' }, { expect: 'hi' }] }, { test: 'Log in', values: { user: 'x' } }, { group: [{ wait: 1 }], each: [1, 2], as: 'n', parallel: true }, { group: [{ wait: 1 }], times: 3, enabled: false, when: { 'variable.a': { not_empty: true } } },
    ],
    cleanup: [{ request: 'DELETE http://x.test/a' }],
  };
  const { value, problems } = normalize(written);
  assert.equal(problems, null);
  const again = normalize(JSON.parse(JSON.stringify(shortTest(value))));
  assert.equal(again.problems, null);
  const bare = (v) => JSON.parse(JSON.stringify(v), (key, item) => (key === 'id' && typeof item === 'string' ? undefined : item));
  assert.deepEqual(bare(again.value), bare(value));
  assert.deepEqual(value.steps[0].checks.map((c) => [c.on, c.path, c.op]), [['status', '', 'equals'], ['body', 'id', 'exists'], ['body', 'n', '>'], ['body', 'n', '<='], ['body', '', 'equals']]);
  // What is wrong is named by its place.
  const found = normalize({ name: 'x', variables: { '1a': 1 }, steps: [{ request: 'GET' }, { foo: 1 }, { type: 'request', method: 'GET' }, { mock: 'a' }, { wait: 'soon' }, { request: 'GET http://a', checks: [{ status: { '>': 'x' } }, { count: 1 }] }, { group: [{ type: 'wait' }] }, { check: { 'variable.x': { regex: '(' } } }] }).problems;
  assert.deepEqual(Object.keys(found).sort(), ['steps.1.type', 'steps.2.url', 'steps.3.action', 'steps.4.ms', 'steps.5.checks.0.value', 'steps.5.checks.1.on', 'steps.6.steps.0.ms', 'steps.7.checks.0.value', 'variables.1a']);
});

test('requests carry variables, values, cookies and every kind of body', async () => {
  calls = [];
  const result = await ok([
    { request: 'POST {{shop}}/login', save: { token: 'body.access_token', role: 'body.user.roles[1]', half: { from: 'text', match: '"access_token":"tok_(\\w+)"' } }, checks: [{ 'body.user.roles': { contains: 'admin' } }] },
    { request: 'GET {{shop}}/old', checks: [{ status: 200 }, { 'result.redirects': 1 }, { 'body.cookie': 'sid=abc' }] },
    { request: 'GET {{shop}}/old', followRedirects: false, checks: [{ status: 302 }, { 'header.location': '/me' }] },
    { request: 'GET {{shop}}/echo?a=1', query: { b: '{{role}} & more' }, auth: { type: 'bearer', token: '{{token}}' }, checks: [{ 'body.query': { is: { a: '1', b: 'dev & more' } } }] },
    { request: 'POST {{shop}}/echo', body: { n: '{{amount | number}}', whole: '{{list}}', deep: { x: { y: '{{role}}' } } }, save: { sent: 'body.body' } },
    { request: 'POST {{shop}}/echo', form: { a: 'x y', b: ['1', '2'] }, checks: [{ 'body.body': 'a=x+y&b=1&b=2' }, { 'body.headers.content-type': { contains: 'urlencoded' } }] },
    { request: 'POST {{shop}}/echo', multipart: { note: 'hi', file: { filename: 'a.txt', content: 'inside' } }, checks: [{ 'body.body': { contains: 'filename="a.txt"' } }, { 'body.headers.content-type': { regex: '^multipart/form-data; boundary=' } }] },
    { request: 'POST {{shop}}/echo', graphql: { query: 'query($n: Int){ a(n: $n){b{c}} }', variables: { n: '{{amount | number}}' } }, checks: [{ 'body.body': { matches: { variables: { n: 5 } } } }].slice(1) },
    { request: 'QUERY {{shop}}/echo', body: 'plain {{role}}', checks: [{ 'body.body': 'plain dev' }] },
    { request: '/echo', checks: [{ 'body.method': 'GET' }] },
    { check: [{ 'variable.sent': { matches: { n: 5, whole: '["a","b"]', deep: { x: { y: 'dev' } } } } }, { 'variable.half': { not_empty: true } }] },
  ], { variables: { shop: base, baseUrl: base, amount: '5', list: ['a', 'b'] } });
  assert.equal(result.steps.length, 11);
  assert.equal(calls.find((c) => c.url.startsWith('/echo?a=1')).headers.authorization, 'Bearer tok_very_secret');
  // Credentials are used, but never kept.
  assert.ok(!JSON.stringify(result).includes('tok_very_secret'), 'the token is in the result');
  assert.equal(result.steps[0].saved.token, '••••••');
  assert.equal(result.steps[0].saved.role, 'dev');
});

test('a failure says what was expected, what came and stops there, but always cleans up', async () => {
  const result = await bad([
    { request: 'GET {{shop}}/me', checks: [{ status: 200 }, { 'body.id': { exists: true } }, { 'body.cookie': '' }] },
    { request: 'GET {{shop}}/echo' },
  ], { cleanup: [{ request: 'GET {{shop}}/broken' }, { request: 'GET {{shop}}/echo?clean=1' }] });
  assert.equal(result.message, `GET ${base}/me: Status should be 200, but got 401; Body id should exist, but got nothing`);
  assert.deepEqual(result.steps.map((s) => s.status), ['failed', 'not_run']);
  assert.deepEqual(result.steps[0].checks.map((c) => c.passed), [false, false, true]);
  assert.deepEqual(result.cleanup.map((s) => s.status), ['failed', 'passed']);
  // No check at all: an error answer is still not a success.
  assert.match((await bad([{ request: 'GET {{shop}}/broken' }])).message, /Status should be less than 400, but got 500/);
  assert.equal((await ok([{ request: 'GET {{shop}}/broken', checks: [{ status: 500 }] }])).status, 'passed');
  const going = await bad([{ request: 'GET {{shop}}/broken', continueOnFailure: true }, { request: 'GET {{shop}}/echo' }]);
  assert.deepEqual(going.steps.map((s) => s.status), ['failed', 'passed']);
  assert.match((await bad([{ request: 'GET {{shop}}/{{order}}' }])).message, /"order" has no value/);
  assert.match((await bad([{ request: 'GET {{shop}}/login', save: { id: 'body.nope' } }])).message, /Nothing to save as "id": Body nope is missing/);
  assert.match((await bad([{ request: 'GET http://127.0.0.1:1/' }])).message, /No answer from GET .*ECONNREFUSED|No answer from GET/);
  assert.match((await bad([{ request: 'GET {{shop}}/slow', timeout: '100ms' }])).message, /no response in \d+ ms/);
  assert.match((await bad([{ request: 'GET {{shop}}/loop' }])).message, /More than 10 redirects/);
  assert.match((await bad([{ request: `GET http://127.0.0.1:${sg.app.ctx.adminPort}/__sd/api/state` }])).message, /admin port cannot be a destination/);
});

test('steps wait, repeat, depend on values and run at the same time', async () => {
  const again = await ok([{ request: 'GET {{shop}}/eventually', retry: { within: '3s', every: '50ms' }, checks: [{ 'body.done': true }] }]);
  assert.equal(again.steps[0].tries, 3);
  assert.match((await bad([{ request: 'GET {{shop}}/broken', retry: { within: '250ms', every: '50ms' } }])).message, /tried \d+ times in 250 ms/);
  const branches = await ok([
    { set: { mode: 'b', full: '{{mode}}-{{shop | slice 0 4}}' } },
    { wait: 1, when: { 'variable.mode': 'a' } }, { wait: 1, when: { 'variable.mode': 'b' } }, { wait: 1, enabled: false },
    { check: { 'variable.full': 'b-http' } },
    { group: [{ request: 'GET {{shop}}/echo', query: { i: '{{index}}', name: '{{who.name}}' }, checks: [{ 'body.query.name': '{{who.name}}' }], save: { last: 'body.query.i' } }], each: [{ name: 'Ana' }, { name: 'Bia' }], as: 'who' },
    { check: { 'variable.last': 1 } },
  ]);
  assert.deepEqual(branches.steps.slice(1, 4).map((s) => s.status), ['skipped', 'passed', 'skipped']);
  assert.equal(branches.steps[5].children.length, 2);
  const started = Date.now();
  await ok([{ group: [{ wait: 300 }, { wait: 300 }, { wait: 300 }], parallel: true }, { group: [{ wait: 300 }], times: 5, parallel: true }]);
  assert.ok(Date.now() - started < 1400, `took ${Date.now() - started} ms`);
  const load = await ok([{ request: 'GET {{shop}}/echo', times: 25, concurrency: 5, checks: [{ status: 200 }, { 'result.answered': 25 }, { 'result.p95': { '<': 5000 } }] }]);
  assert.equal(load.steps[0].summary.sent, 25);
  assert.match((await bad([{ request: 'GET {{shop}}/me', times: 3 }])).message, /3 of 3: Status should be less than 400, but got 401/);
  assert.match((await bad([{ wait: '5s' }], { timeout: '200ms' })).message, /took longer than 200 ms/);
});

test('steps that run at the same time: who has to pass, what ends them, and what each one keeps to itself', async () => {
  const states = (result) => result.steps[0].children.map((item) => item.status);
  // One item left and two that want it: exactly one may get it.
  let stock = 1;
  const shop_ = http.createServer((req, res) => { setTimeout(() => { res.writeHead(stock-- > 0 ? 201 : 409); res.end('{}'); }, 20); });
  await new Promise((resolve) => { shop_.listen(0, '127.0.0.1', resolve); });
  const buy = (name) => ({ name, request: `POST http://127.0.0.1:${shop_.address().port}/buy`, checks: [{ status: 201 }] });
  try {
    const race = await ok([{ together: [buy('Ana'), buy('Bia')], passes: 1, checks: [{ 'result.failed': 1 }, { time: { '<': 1000 } }] }, { check: { 'variable.shop': { not_empty: true } } }]);
    assert.deepEqual(states(race).sort(), ['failed', 'passed']);
    assert.equal(race.steps[0].children.find((item) => item.status === 'failed').excused, true);
    stock = 2;
    assert.match((await bad([{ together: [buy('Ana'), buy('Bia')], passes: 1 }])).message, /At the same time: 2 of 2 passed, but it should be exactly 1/);
    stock = 0;
    assert.match((await bad([{ together: [buy('Ana'), buy('Bia')], passes: 'any' }])).message, /None of the 2 passed: Ana: Status should be 201, but got 409/);
    stock = 3;
    const rush = await ok([{ group: [buy('Buyer {{number}}')], times: 10, parallel: true, passes: 3 }]);
    assert.deepEqual([rush.steps[0].summary.failed, rush.steps[0].children.length], [7, 10]);
  } finally { shop_.close(); }

  // The first that is done, or that fails, ends the others. None of them has failed by that.
  const began = Date.now();
  const first = await ok([{ together: [{ wait: 60 }, [{ wait: 5000 }, { wait: 1 }], { wait: 5000 }], until: 'first' }, { wait: 1 }]);
  assert.deepEqual(states(first), ['passed', 'canceled', 'canceled']);
  assert.deepEqual(first.steps[0].children[1].children.map((item) => item.status), ['canceled', 'not_run']);
  const broken = await bad([{ together: [{ wait: 5000 }, { request: 'GET {{shop}}/broken' }], until: 'failure' }]);
  assert.deepEqual(states(broken), ['canceled', 'failed']);
  assert.match(broken.message, /broken: Status should be less than 400/);
  // One that fails is not the first that will do.
  assert.deepEqual(states(await ok([{ together: [{ request: 'GET {{shop}}/broken' }, { wait: 150 }, { wait: 5000 }], passes: 'any', until: 'first' }])), ['failed', 'passed', 'canceled']);
  assert.ok(Date.now() - began < 3000, `took ${Date.now() - began} ms`);

  // How many at once, and how far apart.
  const at = (result) => result.steps[0].children.map((item) => item.startedAt - result.steps[0].startedAt);
  const two = at(await ok([{ group: [{ wait: 100 }], times: 4, parallel: true, concurrency: 2 }]));
  assert.ok(two[1] < 60 && two[2] >= 90 && two[3] >= 90, String(two));
  const apart = at(await ok([{ together: [{ wait: 1 }, { wait: 1 }, { wait: 1 }], stagger: '60ms' }]));
  assert.ok(apart[1] >= 50 && apart[2] >= 110, String(apart));

  // Two people sign in at once: each keeps the cookies and values of its own.
  const person = (name) => [{ request: `POST {{shop}}/session?name=${name}`, save: { who: 'body.name', [`${name}Id`]: 'body.name' } }, { wait: 40 }, { request: 'GET {{shop}}/session', checks: [{ 'body.cookie': `name=${name}` }] }, { check: { 'variable.who': name } }];
  await ok([
    { together: [person('ana'), person('bia'), [{ wait: 25 }, { check: { 'variable.anaId': 'ana' } }]] },
    // Whichever was faster, the last one that is written counts afterwards.
    { check: [{ 'variable.who': 'bia' }, { 'variable.anaId': 'ana' }] }, { request: 'GET {{shop}}/session', checks: [{ 'body.cookie': 'name=bia' }] },
  ]);
});

test('what runs at the same time is written as lanes', () => {
  const lanes = { name: 'x', steps: [{ together: [{ wait: '1s' }, [{ wait: '2s' }, { wait: '3s' }], { name: 'Named', group: [{ wait: '4s' }] }], passes: 1, stagger: '200ms', concurrency: 2 }, { group: [{ together: [{ wait: '1s' }, { wait: '1s' }] }], times: 3 }] };
  const { value, problems } = normalize(lanes);
  assert.equal(problems, null);
  assert.deepEqual([value.steps[0].type, value.steps[0].parallel, value.steps[0].staggerMs, value.steps[0].steps.map((step) => step.type)], ['group', true, 200, ['wait', 'group', 'group']]);
  assert.deepEqual(shortTest(value).steps, lanes.steps);
  // The older way to write it, and the one a person may guess, mean the same.
  for (const other of [{ group: [{ wait: 1 }, { wait: 1 }], parallel: true }, { parallel: [{ wait: 1 }, { wait: 1 }] }]) assert.deepEqual(shortTest(normalize({ name: 'x', steps: [other] }).value).steps, [{ together: [{ wait: '1ms' }, { wait: '1ms' }] }]);
  const wrong = (step) => normalize({ name: 'x', steps: [step] }).problems;
  assert.match(wrong({ together: [{ wait: 1 }], times: 2 })['steps.0.times'], /Put them into a group/);
  assert.match(wrong({ group: [{ wait: 1 }], passes: 1 })['steps.0.passes'], /at the same time/);
  assert.match(wrong({ together: [{ wait: 1 }], passes: 1, until: 'first' })['steps.0.until'], /all of them have to end/);
  assert.match(wrong({ together: [{ wait: 1 }], passes: 'any', until: 'failure' })['steps.0.until'], /all of them have to pass/);
  assert.match(wrong({ together: [{ wait: 1 }, { wait: 1 }], passes: 3 })['steps.0.passes'], /Only 2 run here/);
  assert.match(wrong({ group: [{ wait: 1 }], times: 3, parallel: true, passes: 4 })['steps.0.passes'], /Only 3 run here/);
  assert.match(wrong({ together: [{ wait: 1 }], passes: 'some' })['steps.0.passes'], /all, any or a number/);
});

test('mocks answer as the test wants, and are as before afterwards', async () => {
  const buy = (status) => ({ request: 'POST {{shop}}/checkout', body: { amount: 4990 }, checks: [{ status }] });
  const result = await ok([
    buy(201), { expect: 'payments', path: '/charges', method: 'POST', where: [{ when: 'body', key: 'amount', value: '4990' }], exactly: 1, checks: [{ 'body.amount': 4990 }, { count: 1 }], save: { paid: 'body.amount' } },
    { mock: 'Payments', respond: 'declined' }, buy(402), { mock: 'payments', fail: 1 }, buy(500), buy(402),
    { mock: 'payments', route: 'POST /charges', respond: '201' }, buy(201), { expect: 'payments', onlyNew: true, exactly: 4 }, { check: { 'variable.paid': 4990 } },
  ]);
  assert.equal(result.steps[2].name, 'Payments answers “Approved”'.replace('Approved', 'Declined'));
  const after = await fetch(`${sg.url}/payments/charges`, { method: 'POST' });
  assert.equal(after.status, 201);
  // Requests from before the test do not count.
  const none = await bad([{ expect: 'payments', within: '150ms' }]);
  assert.match(none.message, /Payments should have received at least 1 request, but got none in 150 ms/);
  const near = await bad([buy(201), { expect: 'payments', where: { 'body.amount': 1 }, within: '100ms' }]);
  assert.match(near.message, /but got none that match, and 1 request that do not/);
  assert.deepEqual(near.steps[1].near[0].differences, ['body amount equals 1']);
  assert.match((await bad([buy(201), { expect: 'payments', exactly: 0, within: '100ms' }])).message, /should have received no request, but got 1/);
  await ok([{ expect: 'payments', exactly: 0, within: '100ms' }]);
  assert.match((await bad([{ mock: 'payments', respond: 'Nope' }])).message, /no response "Nope". There is: Approved, Declined/);
  assert.match((await bad([{ mock: 'nobody', reset: true }])).message, /no webhook or mock called "nobody"/);
  assert.match((await bad([{ mock: 'events', respond: 'x' }])).message, /not an HTTP mock/);
});

test('events are signed, repeated and refused like real ones', async () => {
  const result = await ok([
    { event: 'stripe payment_intent.succeeded', to: 'events', checks: [{ status: 200 }, { 'result.signature': 'valid' }], save: { eventId: 'result.sent.id' } },
    { expect: 'events', where: { 'body.id': '{{eventId}}' }, signature: 'valid', exactly: 1 },
    { event: 'stripe payment_intent.succeeded', to: '{{shop}}/hook', secret: 'whsec_app_secret', duplicates: 2, checks: [{ 'result.sends': 3 }] },
    { event: 'custom', to: 'events', body: { id: 'evt_{{shop | length}}', at: '{{now}}' } },
  ]);
  assert.equal(result.steps[2].summary.delivered, 1);
  assert.ok(!JSON.stringify(result).includes('whsec_app_secret'));
  assert.match((await bad([{ event: 'stripe nope', to: 'events' }])).message, /Unknown event/);
  assert.match((await bad([{ event: 'stripe charge.refunded', to: 'http://127.0.0.1:1/x' }])).message, /could not be delivered/);
});

test('sockets, reused tests and data rows', async () => {
  const chat = base.replace('http', 'ws');
  const talk = await ok([{ websocket: chat, messages: [{ expect: { type: 'hello' } }, { send: { type: 'join' }, expect: { type: 'join-ok', at: '*' } }], checks: [{ count: 2 }, { 'body.type': 'join-ok' }, { 'result[0].type': 'hello' }] }]);
  assert.equal(talk.steps[0].messages.length, 3);
  assert.match((await bad([{ websocket: chat, messages: [{ send: { type: 'x' }, expect: { type: 'never' }, within: '100ms' }] }])).message, /Message 1: nothing like .*never.* arrived in 100 ms/);
  assert.match((await bad([{ websocket: chat, messages: [{ send: { type: 'bye' }, expect: 'x' }] }])).message, /closed with code 4001/);
  assert.match((await bad([{ websocket: 'ws://127.0.0.1:1/' }])).message, /Could not connect/);

  const create = (definition) => sg.call('POST', '/tests', { body: definition });
  await create({ name: 'Log in', variables: { user: 'ana' }, steps: [{ request: `POST ${base}/login`, save: { token: 'body.access_token', who: 'body.user.roles[0]' } }], cleanup: [{ request: `GET ${base}/echo?logout={{user}}` }] });
  await create({ name: 'Loop', steps: [{ test: 'Loop' }] });
  calls = [];
  const reused = await ok([{ test: 'log in', values: { user: 'bia' } }, { check: { 'variable.who': 'admin' } }, { request: 'GET {{shop}}/me' }]);
  assert.equal(reused.steps[0].children[0].status, 'passed');
  assert.equal(calls.at(-1).url, '/echo?logout=bia', 'the clean-up of a reused test comes last');
  assert.match((await bad([{ test: 'Loop' }])).message, /uses itself/);
  assert.match((await bad([{ test: 'Nope' }])).message, /no test called "Nope"/);

  const rows = await sg.test({ name: 'Rows', variables: { shop: base, n: 0 }, data: [{ name: 'one', n: 1 }, { n: 2 }], steps: [{ request: 'GET {{shop}}/echo?n={{n}}', checks: [{ 'body.query.n': '{{n}}' }] }] });
  assert.deepEqual(rows.results.map((r) => r.row), ['one', '#2 n=2']);
});

test('secrets of an environment never reach a result or a report', async () => {
  await sg.call('POST', '/test-environments', { body: { name: 'Staging', variables: [{ name: 'shop', value: base }, { name: 'apiKey', value: 'sk_live_"quoted"', secret: true }, { name: 'plain', value: 'visible-text' }] } });
  const run = await sg.test({ name: 'Secret', steps: [{ request: 'POST {{shop}}/echo?key={{apiKey}}', headers: { 'X-Custom': '{{apiKey}}', 'X-Plain': '{{plain}}' }, body: { key: '{{apiKey}}' }, auth: { type: 'basic', user: 'u', pass: '{{apiKey}}' }, checks: [{ 'body.query.key': 'other' }] }] }, { environment: 'Staging' }).catch((error) => error.run);
  assert.equal(run.status, 'failed');
  const everything = [JSON.stringify(run), junit(run, run.results), html(run, run.results)];
  for (const text of everything) { assert.ok(!text.includes('sk_live_'), text.slice(Math.max(0, text.indexOf('sk_live_') - 100), text.indexOf('sk_live_') + 40)); assert.ok(!text.includes(Buffer.from('u:sk_live_"quoted"').toString('base64'))); }
  assert.ok(everything[0].includes('visible-text'));
  assert.match(everything[1], /<failure message="POST/);
});

test('cookies go only where they belong', () => {
  const jar = new CookieJar();
  jar.store('https://shop.test/a/b', ['a=1; Path=/', 'b=2', 'c=3; Domain=shop.test; Secure', 'd=4; Domain=other.test', 'e=5; Path=/admin', 'f=6; Max-Age=0']);
  assert.equal(jar.header('https://shop.test/a/x'), 'a=1; b=2; c=3');
  assert.equal(jar.header('https://api.shop.test/a'), 'c=3');
  assert.equal(jar.header('http://shop.test/'), 'a=1');
  assert.equal(jar.header('https://shop.test/admin/x'), 'a=1; e=5');
  jar.store('https://shop.test/', 'a=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  assert.equal(jar.header('http://shop.test/'), '');
});

test('values from outside stay values, whoever passes them on', async () => {
  await sg.mock({ slug: 'evil', path: '/', body: '{"evil":"{{token}}"}', behavior: { raw: true } });
  await sg.call('POST', '/test-environments', { body: { name: 'Layers', variables: [{ name: 'auth', value: 'Bearer {{token}}' }, { name: 'token', value: 'layer-secret', secret: true }, { name: 'where', value: base }, { name: 'loopA', value: '{{loopB}}' }, { name: 'loopB', value: '{{loopA}}' }] } });
  await sg.call('POST', '/tests', { body: { name: 'Greet', variables: { greeting: 'Hi {{name}}', name: 'nobody', where: 'default' }, steps: [{ request: `POST ${base}/echo`, body: { text: '{{greeting}}', where: '{{where}}' }, save: { said: 'body.body' } }] } });
  await sg.call('POST', '/tests', { body: { name: 'New order', variables: { orderId: '' }, steps: [{ set: { orderId: '{{uuid}}' } }] } });
  const steps = [
    // An answer that looks like a template is not one.
    { request: `GET ${sg.url}/evil`, save: { raw: 'body.evil' } }, { test: 'Greet', values: { name: '{{raw}}' } }, { check: { 'variable.said': { regex: 'Hi .{2}token' } } },
    { test: 'New order' }, { set: { first: '{{orderId}}' } }, { test: 'New order' }, { check: { 'variable.orderId': { not: '{{first}}' } } },
    // The order of variables does not matter, and a value may build on the one below it.
    { request: 'GET {{shop}}/echo', headers: { Authorization: '{{auth}}' }, checks: [{ 'body.headers.authorization': { length: 19 } }] },
    { check: [{ 'variable.shop2': `${base}/v2` }, { 'variable.where': { not_empty: true } }] },
  ];
  const run = await sg.test({ name: 'T', variables: { shop: base, shop2: '{{shop}}/v2' }, steps }, { environment: 'Layers' }).catch((error) => error.run);
  assert.equal(run.status, 'passed', run.results[0].message);
  assert.ok(!JSON.stringify(run).includes('layer-secret'));
  assert.match((await bad([{ check: { 'variable.loopA': 1 } }], {}, { environment: 'Layers' })).message, /uses itself/);
  // What the run was given wins over everything, in reused tests too.
  const given = await sg.test({ name: 'G', variables: { a: '1' }, steps: [{ set: { a: '2' } }, { check: { 'variable.a': 3 } }, { test: 'Greet' }, { check: { 'variable.said': { matches: { where: 'given' } } } }] }, { variables: { a: 3, where: 'given' } });
  assert.equal(given.status, 'passed');
});

test('checks can name a place with a variable, and rounds that run together keep apart', async () => {
  const at = (op) => ({ request: 'POST {{shop}}/login', checks: [{ 'body.user.roles[{{i}}]': op }], save: { role: 'body.user.roles[{{i}}]' } });
  await ok([{ set: { i: 0 } }, at({ exists: true }), at('admin'), { check: { 'variable.role': 'admin' } }]);
  assert.match((await bad([{ set: { i: 0 } }, at({ exists: false })])).message, /should not exist, but got admin/);
  await ok([{ group: [{ set: { mine: '{{who}}' } }, { wait: 20 }, { check: { 'variable.mine': '{{who}}' } }], each: ['a', 'b', 'c'], as: 'who', parallel: true }, { check: { 'variable.mine': 'c' } }]);
  await sg.call('POST', '/tests', { body: { name: 'Inner clean-up', steps: [{ wait: 1 }], cleanup: [{ set: { x: 1 } }] } });
  await sg.call('POST', '/tests', { body: { name: 'Outer clean-up', steps: [{ wait: 1 }], cleanup: [{ test: 'Inner clean-up' }] } });
  assert.equal((await ok([{ test: 'Outer clean-up' }])).cleanup.length, 2);
  // Exactly the time that was given, and one last try at its end.
  assert.equal((await bad([{ request: 'GET {{shop}}/broken', retry: { within: '200ms', every: '200ms' } }])).steps[0].tries, 2);
  assert.match((await bad([{ request: 'GET {{shop}}/echo', checks: [{ text: { not_regex: '{{p}}' } }] }], { variables: { shop: base, p: '(' } })).message, /pattern \( is not valid/);
  assert.match((await bad([{ request: 'GET {{shop}}/echo', body: { a: 1 } }])).message, /GET request cannot carry a body/);
});

test('credentials are cut out of everything a result says', async () => {
  const run = await sg.test({ name: 'Leaks', data: [{ user: 'bob', password: 'row-password-1' }], variables: { shop: base }, steps: [
    { request: 'POST {{shop}}/login', checks: [{ body: { is: { nothing: 1 } } }, { text: { contains: 'nope' } }, { body: { matches: { access_token: 'x' } } }], save: { session: 'body' }, continueOnFailure: true },
    { request: 'GET {{shop}}/echo?access_token=in-the-address-1', query: { api_key: 'in-the-query-22' }, checks: [{ 'body.query.access_token': 'x' }], continueOnFailure: true },
    { request: 'GET {{shop}}/echo', headers: { X: `${'long '.repeat(56)}{{password}}` }, checks: [{ 'body.headers.x': 'short' }] },
  ] }).catch((error) => error.run);
  for (const text of [JSON.stringify(run), junit(run, run.results), html(run, run.results)]) for (const secret of ['tok_very', 'row-pass', 'in-the-address', 'in-the-query']) assert.ok(!text.includes(secret), `${secret} in ${text.slice(Math.max(0, text.indexOf(secret) - 80), text.indexOf(secret) + 30)}`);
  assert.equal(run.results[0].steps[0].saved.session.user.roles[0], 'admin', 'only the credential is hidden');
});

test('a call counts when it comes in, and starting over undoes what the test chose', async () => {
  await sg.mock({ slug: 'slow', name: 'Slow', path: '/', scenarios: [{ name: 'Late', status: 200, delay: 800 }] });
  assert.match((await bad([{ group: [{ request: `GET ${sg.url}/slow` }, { group: [{ wait: 100 }, { expect: 'slow', exactly: 0, within: '200ms' }] }], parallel: true }])).message, /Slow should have received no request, but got 1/);
  const buy = (status) => ({ request: 'POST {{shop}}/checkout', body: { amount: 1 }, checks: [{ status }] });
  await ok([{ mock: 'payments', respond: 'Declined' }, buy(402), { mock: 'payments', reset: true }, buy(201), { mock: 'payments', fail: 3 }, { mock: 'payments', reset: true }, buy(201)]);
});

test('names tell credentials from what only sounds like them', () => {
  for (const name of ['token', 'accessToken', 'X-Api-Key', 'client_secret', 'body.user.password', 'passwordConfirmation', 'token2', 'Authorization', 'X-Auth', 'X-Partner-Key', 'apikey', 'secrets']) assert.ok(isCredentialName(name), name);
  for (const name of ['max_tokens', 'total_tokens', 'tokenUrl', 'cookieName', 'token_type', 'Idempotency-Key', 'key', 'sort_key', 'passed', 'author', 'authType', 'secretary']) assert.ok(!isCredentialName(name), name);
});

test('long numbers, empty forms and values that change', async () => {
  const passed = await ok([
    { set: { amount: 500, id: 1 } }, { check: { 'variable.path': '/orders/1' } }, { set: { id: 2 } }, { check: { 'variable.path': '/orders/2', 'variable.unique': '{{unique}}' } },
    { request: 'POST {{shop}}/echo', bodyType: 'text', body: '{"big":12345678901234567890}', save: { big: { from: 'body.body', match: '\\d{20}' } } },
  ], { variables: { shop: base, path: '/orders/{{id}}', unique: '{{uuid}}' } });
  assert.equal(passed.status, 'passed');
  // Many that use each other are worked out once each, not twice as often with every one.
  const chain = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`v${i + 1}`, `{{v${i} | slice 0 5}}{{v${i} | slice 0 5}}`]));
  const started = Date.now();
  await ok([{ set: { v0: 'ab' } }, { check: { 'variable.v200': 'ababaababa' } }, { set: { v0: 'cd' } }, { check: { 'variable.v200': 'cdcdccdcdc' } }], { variables: chain });
  assert.ok(Date.now() - started < 2000);
  const numbers = await sg.mock({ slug: 'numbers', name: 'Numbers', method: 'POST', path: '/', scenarios: [{ name: 'N', body: '{"id":12345678901234567890,"got":"{{request.body | hash}}"}' }] });
  assert.ok(numbers);
  await ok([
    { request: 'POST {{sidegate}}/numbers', body: { a: 1 }, checks: [{ body: { schema: { type: 'object', properties: { id: { type: 'integer' } } } } }, { 'body.id': '12345678901234567890' }], save: { id: 'body.id' } },
    { request: 'POST {{shop}}/echo', bodyType: 'json', body: '{"id": {{id}}}', checks: [{ 'body.body': '{"id": 12345678901234567890}' }] },
    { request: 'GET {{shop}}/echo', form: {}, checks: [{ 'body.body': '' }] },
  ]);
});
