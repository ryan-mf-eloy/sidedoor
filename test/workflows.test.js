// Workflows: tests in an order of their own, on a canvas with what they call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootTestApp, api } from './helpers.js';
import { normalize, placeOf, short } from '../src/workflows/definition.js';
import { after, combine, inOrder, verdict } from '../public/core/board-plan.js';
import { SIZE, arrange, boundsOf, heightOf, lineAt, linesOf, placeNew, widthOf } from '../public/core/board-layout.js';

const BIN = fileURLToPath(new URL('../bin/sidegate.js', import.meta.url));
const boot = async (t, o) => { const app = await bootTestApp(o); t.after(() => app.close()); return app; };
const ok = async (app, ...args) => { const { status, json } = await api(app, ...args); assert.equal(status, 200, JSON.stringify(json)); return json; };
const run = (app, body) => ok(app, 'POST', '/test-runs', { wait: true, ...body });
const outcome = (done) => Object.fromEntries(done.results.map((item) => [item.nodeId, item.status]));
// Answers with what it was sent, and gives out one id per call.
async function shop(t) {
  const calls = [];
  const server = http.createServer((req, res) => { calls.push(`${req.method} ${req.url} ${req.headers.cookie || ''}`.trim()); res.writeHead(/broken/.test(req.url) ? 500 : 201, { 'content-type': 'application/json', ...(req.url === '/login' ? { 'set-cookie': 'session=abc' } : {}) }); res.end(JSON.stringify({ id: `o-${calls.length}`, url: req.url })); });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, calls };
}
const find = (names) => ({ test: (name) => (names.includes(name) ? { id: `t-${name}`, name } : null), endpoint: (name) => (name === 'pay' ? { id: 'ep-1', name: 'Payments' } : null) });

test('a workflow is read from the short way of writing, and written back', () => {
  const { value } = normalize({
    name: ' Shop ', every: '2h', parallel: true,
    nodes: [{ test: 'Order', at: [40, 80] }, { test: 'Order', wait: '2s', needs: 'any', values: { a: 1 } }, 'Refund', { endpoint: 'pay', at: '400, 80' }, { place: 'https://api.example.com/v1/x' }, { note: 'Hi', color: 'green', size: [200, 100] }],
    links: [{ from: 'Order', to: 'refund' }, { from: 'order', to: 'order-2', when: 'failed' }],
  }, find(['Order', 'Refund']));
  assert.equal(value.name, 'Shop');
  assert.equal(value.everyMinutes, 120);
  assert.deepEqual(value.nodes.map((node) => node.id), ['order', 'order-2', 'refund', 'payments', 'https-api-example-com', 'note']);
  assert.deepEqual(value.nodes[1], { id: 'order-2', kind: 'test', ref: 't-Order', name: 'Order', values: { a: 1 }, waitMs: 2000, needs: 'any' });
  assert.deepEqual(value.links, [{ from: 'order', to: 'refund', when: 'passed' }, { from: 'order', to: 'order-2', when: 'failed' }]);
  const text = short(value, () => 'pay');
  assert.deepEqual(text.nodes[0], { test: 'Order', at: '40, 80' });
  assert.deepEqual(text.nodes[1], { test: 'Order', id: 'order-2', values: { a: 1 }, wait: '2s', needs: 'any' });
  assert.deepEqual(normalize(text, find(['Order', 'Refund'])).value, value);

  const wrong = (input) => normalize({ name: 'W', ...input }, find(['A', 'B', 'C'])).problems;
  assert.deepEqual(wrong({ nodes: [{ test: 'X' }] }), { 'nodes.0.test': 'There is no test called "X"' });
  assert.deepEqual(Object.keys(wrong({ nodes: [{}, { endpoint: 'nope' }, { place: '' }] })), ['nodes.0', 'nodes.1.endpoint', 'nodes.2.place']);
  assert.match(wrong({ nodes: ['A', 'B', 'C'], links: [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }, { from: 'C', to: 'A' }] }).links, /A → B → C → A/);
  assert.match(wrong({ nodes: ['A'], links: [{ from: 'A', to: 'A' }] }).links, /A → A/);
  assert.match(wrong({ nodes: ['A', { note: 'x' }], links: [{ from: 'a', to: 'note' }] })['links.0.to'], /Only tests/);
  assert.ok(wrong({ nodes: [{ test: 'A', id: 'x' }, { test: 'B', id: 'x' }] })['nodes.1.id']);
  assert.equal(placeOf('{{ baseUrl }}/a'), '{{baseUrl}}');
  assert.equal(placeOf('ws://localhost:3000/live'), 'http://localhost:3000');
});

test('the order goes down the canvas and never before what leads there', () => {
  const card = (id, x, y, more = {}) => ({ id, kind: 'test', x, y, name: id, ...more });
  const nodes = [card('d', 0, 0), card('b', 300, 100), card('a', 0, 100), card('c', 0, 50), { id: 'n', kind: 'note', x: 0, y: 0 }];
  const links = [{ from: 'a', to: 'd', when: 'passed' }, { from: 'b', to: 'd', when: 'always' }];
  assert.deepEqual(inOrder(nodes, links).map((node) => node.id), ['c', 'a', 'b', 'd']);
  assert.deepEqual(after('a', [...links, { from: 'd', to: 'c' }]), ['a', 'd', 'c']);
  const says = (when, done, more) => verdict(card('x', 0, 0, more), when.map(([from, name]) => ({ from, to: 'x', when: name })), new Map(Object.entries(done)), (id) => id).go;
  assert.equal(says([], {}), true);
  assert.equal(says([['a', 'passed']], { a: 'passed' }), true);
  assert.equal(says([['a', 'passed']], { a: 'failed' }), false);
  assert.equal(says([['a', 'always']], { a: 'failed' }), true);
  assert.equal(says([['a', 'passed']], { a: 'not_run' }), false);
  // Two that must both pass; two branches that meet again; either of two.
  assert.equal(says([['a', 'passed'], ['b', 'passed']], { a: 'passed', b: 'failed' }), false);
  assert.equal(says([['a', 'always'], ['b', 'always']], { a: 'passed', b: 'not_run' }), true);
  assert.equal(says([['a', 'failed'], ['b', 'failed']], { a: 'passed', b: 'failed' }, { needs: 'any' }), true);
});

test('cards are laid out without covering each other', () => {
  const step = (id) => ({ id });
  const content = { A: { steps: Array.from({ length: 5 }, (_, i) => step(`a${i}`)) }, B: { steps: Array.from({ length: 40 }, (_, i) => step(`b${i}`)) }, C: { steps: [] }, E: { routes: [{ id: 'main' }, { id: 'r2' }] }, F: { routes: [] } };
  const of = (node) => content[node.id];
  const nodes = ['A', 'B', 'C'].map((id) => ({ id, kind: 'test' })).concat(['E', 'F'].map((id) => ({ id, kind: 'endpoint' })), [{ id: 'P', kind: 'place' }, { id: 'N', kind: 'note' }]);
  const links = [{ from: 'A', to: 'B' }, { from: 'A', to: 'C' }];
  const edges = [{ from: 'A', row: 'a1', to: 'P' }, { from: 'B', row: 'b30', to: 'E', toRow: 'r2' }];
  const apart = (list) => { for (const a of list) for (const b of list) if (a !== b) assert.ok(a.x + widthOf(a) <= b.x || b.x + widthOf(b) <= a.x || a.y + heightOf(a, of(a)) <= b.y || b.y + heightOf(b, of(b)) <= a.y, `${a.id} covers ${b.id}`); };
  const at = arrange(nodes, links, edges, of);
  const all = nodes.map((node) => ({ ...node, ...at.get(node.id) }));
  apart(all);
  const by = Object.fromEntries(all.map((node) => [node.id, node]));
  assert.ok(by.B.y > by.A.y && by.C.y === by.B.y && by.C.x > by.B.x, 'both come after A, side by side');
  assert.ok(by.P.x > by.C.x + SIZE.test && by.E.x > by.P.x);
  // Long lists are cut, and what is not shown is pointed to from the last line.
  assert.deepEqual([linesOf(by.B, content.B).shown.length, linesOf(by.B, content.B).left], [SIZE.rows, 40 - SIZE.rows]);
  assert.equal(lineAt(by.B, content.B, 'b30'), SIZE.head + SIZE.rows * SIZE.row + SIZE.row / 2);
  assert.equal(lineAt({ ...by.B, open: false }, content.B, 'b30'), SIZE.head / 2);
  // New ones find a free place; the others stay.
  const more = placeNew([...all, { id: 'G', kind: 'test' }, { id: 'H', kind: 'endpoint' }, { id: 'M', kind: 'note' }], [...links, { from: 'A', to: 'G' }], [...edges, { from: 'A', row: 'a1', to: 'H' }], of);
  apart(more);
  assert.deepEqual(more.slice(0, all.length), all);
  assert.ok(boundsOf(more, of).w > boundsOf(all, of).w - 1);
});

test('a workflow runs in order, takes its branches and hands on what was saved', async (t) => {
  const app = await boot(t);
  const { url, calls } = await shop(t);
  await ok(app, 'POST', '/test-environments', { name: 'Local', variables: [{ name: 'baseUrl', value: url }, { name: 'password', value: 'hunter-22', secret: true }] });
  const make = (name, steps, more = {}) => ok(app, 'POST', '/tests', { name, steps, ...more });
  await make('Sign in', [{ request: 'POST {{baseUrl}}/login', body: { password: '{{password}}' }, save: { token: 'body.id' } }]);
  await make('Order', [{ request: 'POST {{baseUrl}}/orders/{{size}}', checks: [{ status: 201 }], save: { orderId: 'body.url' } }], { variables: { size: 'none' }, data: [{ size: 's' }, { size: 'm' }] });
  await make('Refund', [{ request: 'POST {{baseUrl}}/refund?of={{orderId}}&for={{reason}}&t={{token}}', checks: [{ status: 201 }] }], { variables: { orderId: 'unknown', reason: 'none', token: 'none' } });
  await make('Broken', [{ request: 'GET {{baseUrl}}/broken' }]);
  await make('Report', [{ request: 'POST {{baseUrl}}/report' }]);
  await make('Never', [{ request: 'POST {{baseUrl}}/never' }]);
  const flow = await ok(app, 'POST', '/workflows', {
    name: 'Shop', nodes: ['Sign in', 'Order', { test: 'Refund', values: { reason: 'late {{orderId}}' } }, 'Broken', 'Report', 'Never', { test: 'Report', id: 'end' }],
    links: [{ from: 'Sign in', to: 'Order' }, { from: 'Order', to: 'Refund' }, { from: 'Refund', to: 'Broken' }, { from: 'Broken', to: 'Report', when: 'failed' }, { from: 'Broken', to: 'Never' }, { from: 'Never', to: 'end', when: 'always' }, { from: 'Report', to: 'end', when: 'always' }],
  });
  assert.deepEqual(flow.order, ['sign-in', 'order', 'refund', 'broken', 'report', 'never', 'end']);
  const done = await run(app, { workflowId: flow.id });
  assert.equal(done.status, 'failed');
  assert.equal(done.label, 'Shop');
  assert.deepEqual(outcome(done), { 'sign-in': 'passed', order: 'passed', refund: 'passed', broken: 'failed', report: 'passed', never: 'not_run', end: 'passed' });
  assert.equal(done.results.find((item) => item.nodeId === 'never').message, 'Only when “Broken” passes; it failed');
  // The last row of its data, the value of the card, the cookie of the first test.
  assert.equal(decodeURIComponent(calls[3]), 'POST /refund?of=/orders/m&for=late /orders/m&t=o-1 session=abc');
  const [outline] = (await ok(app, 'GET', `/test-runs/${done.id}?steps=1`)).results;
  assert.deepEqual(outline.steps.map((step) => [step.id, step.status]), [[flow.tests[flow.nodes[0].ref].steps[0].id, 'passed']]);

  // One card, or a part. What was not run before it is not handed on.
  const part = await run(app, { workflow: 'shop', nodeIds: ['refund', 'broken'] });
  assert.deepEqual(outcome(part), { refund: 'passed', broken: 'failed' });
  assert.match(decodeURIComponent(calls.at(-2)), /of=unknown&for=late unknown/);
  const given = await run(app, { workflowId: flow.id, nodeIds: ['refund'], variables: { orderId: 'mine' } });
  assert.equal(given.status, 'passed');
  assert.match(calls.at(-1), /of=mine/);

  assert.deepEqual((await ok(app, 'GET', `/test-runs?workflow=${flow.id}`)).map((item) => item.id), [given.id, part.id, done.id]);
  assert.equal((await ok(app, 'GET', '/workflows'))[0].last.id, given.id);
  assert.equal((await api(app, 'POST', '/test-runs', { workflowId: flow.id, nodeIds: ['nope'] })).status, 400);
  assert.equal((await api(app, 'POST', '/test-runs', { nodeIds: ['refund'] })).status, 400);
  assert.equal((await api(app, 'POST', '/test-runs', { workflow: 'nope' })).status, 404);

  // A test that is gone is said, not skipped in silence.
  await ok(app, 'DELETE', `/tests/${flow.nodes[1].ref}`);
  const without = await ok(app, 'GET', `/workflows/${flow.id}`);
  assert.equal(without.nodes[1].missing, true);
  const refused = await api(app, 'POST', '/test-runs', { workflowId: flow.id });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /“Order” is no longer there/);
  // It can still be changed around the missing card, and saved without it.
  await ok(app, 'PATCH', `/workflows/${flow.id}`, { nodes: without.nodes.map((node) => ({ ...node, x: node.x + 8 })), links: without.links });
  const fixed = await ok(app, 'PATCH', `/workflows/${flow.id}`, { nodes: without.nodes.filter((node) => !node.missing) });
  assert.equal(fixed.links.length, flow.links.length - 2);
});

test('branches that do not wait for each other run at the same time, when the workflow says so', async (t) => {
  const app = await boot(t);
  const make = (name, steps, more = {}) => ok(app, 'POST', '/tests', { name, steps, ...more });
  await make('Start', [{ set: { by: 'start' } }]);
  await make('Slow', [{ wait: 400 }, { set: { by: 'slow', slow: '{{by}}' } }]);
  await make('Fast', [{ wait: 100 }, { set: { by: 'fast' } }], { data: [{ n: 1 }, { n: 2 }] });
  await make('Broken', [{ check: { 'variable.by': 'nobody' } }]);
  await make('End', [{ check: [{ 'variable.by': '{{wanted}}' }, { 'variable.slow': 'slow' }] }]);
  const flow = await ok(app, 'POST', '/workflows', { name: 'Fork', parallel: true, nodes: ['Start', 'Slow', 'Fast', 'Broken', { test: 'End', values: { wanted: 'fast' } }, { test: 'End', id: 'after' }], links: [{ from: 'Start', to: 'Slow' }, { from: 'Start', to: 'Fast' }, { from: 'Start', to: 'Broken' }, { from: 'Slow', to: 'End' }, { from: 'Fast', to: 'End' }, { from: 'Broken', to: 'after' }] });
  assert.equal(flow.parallel, true);
  const done = await run(app, { workflowId: flow.id });
  assert.deepEqual(outcome(done), { start: 'passed', slow: 'passed', fast: 'passed', broken: 'failed', end: 'passed', after: 'not_run' }, JSON.stringify(done.results.map((item) => item.message)));
  const whole = async (item) => Promise.all((await ok(app, 'GET', `/test-runs/${item.id}`)).results.map((result) => ok(app, 'GET', `/test-results/${result.id}`)));
  const results = await whole(done);
  const began = (id) => results.filter((item) => item.nodeId === id).map((item) => item.steps[0].startedAt);
  // Side by side, but the rows of one card stay in order, and nothing begins too early.
  assert.ok(began('fast')[0] - began('slow')[0] < 100, JSON.stringify([began('fast'), began('slow')]));
  assert.ok(began('fast')[1] - began('fast')[0] >= 90);
  assert.ok(began('end')[0] - began('slow')[0] >= 380);
  // The first failure keeps the rest from starting, as in any other run.
  const early = await run(app, { workflowId: flow.id, bail: true });
  assert.equal(outcome(early).end, 'not_run');
  const alone = await ok(app, 'PATCH', `/workflows/${flow.id}`, { parallel: false });
  assert.equal(alone.parallel, false);
  const queued = await whole(await run(app, { workflowId: flow.id }));
  const start = (id) => queued.find((item) => item.nodeId === id).steps[0].startedAt;
  assert.ok(Math.abs(start('fast') - start('slow')) >= 190);
});

test('the canvas knows what calls what, and completes itself', async (t) => {
  const app = await boot(t);
  await ok(app, 'POST', '/test-environments', { name: 'Local', variables: [{ name: 'baseUrl', value: 'http://localhost:3999' }] });
  const mock = await ok(app, 'POST', '/endpoints', { type: 'mock', name: 'Payments', slug: 'pay', path: '/charges', method: 'POST', scenarios: [{ name: 'Fine', status: 201 }, { name: 'Refused', status: 402 }] });
  const route = await ok(app, 'POST', `/endpoints/${mock.id}/routes`, { methods: ['GET'], path: '/charges/:id', scenarios: [{ name: 'One' }] });
  const hook = await ok(app, 'POST', '/endpoints', { type: 'inspector', name: 'Hook', slug: 'hook', forwardTarget: 'http://localhost:3999/hooks' });
  await ok(app, 'POST', `/scenarios/${mock.scenarios[0].id}/events`, { name: 'paid', request: { url: `http://localhost:${app.ctx.ingestPort}/hook` } });
  const inner = await ok(app, 'POST', '/tests', { name: 'Inner', steps: [{ request: 'GET {{sidegate}}/pay/charges/{{id}}' }], variables: { id: '7' } });
  const made = await ok(app, 'POST', '/tests', { name: 'Buy', steps: [
    { request: 'POST {{baseUrl}}/checkout' }, { request: 'GET http://localhost:3999/orders' }, { expect: 'pay', method: 'POST', path: '/charges' }, { mock: 'pay', respond: 'Refused' },
    { group: [{ event: 'stripe payment_intent.succeeded', to: 'hook' }] }, { test: 'Inner' }, { request: 'GET {{sidegate}}/gone' }, { wait: '1ms' },
  ] });
  const flow = await ok(app, 'POST', '/workflows', { name: 'All', testIds: [made.id] });
  assert.deepEqual(flow.nodes.map((node) => [node.kind, node.ref]), [['test', made.id], ['place', '{{baseUrl}}'], ['endpoint', mock.id], ['endpoint', hook.id]]);
  assert.deepEqual(flow.places.baseurl.addresses, ['http://localhost:3999']);
  const step = Object.fromEntries(flow.tests[made.id].steps.map((item, i) => [item.id, i]));
  const lines = flow.edges.map((edge) => `${edge.from}${edge.row in step ? `:${step[edge.row]}` : ''} ${edge.how} ${edge.to}${edge.toRow ? `:${edge.toRow === route.id ? 'route' : edge.toRow}` : ''}`);
  assert.deepEqual(lines, ['buy:0 call baseurl', 'buy:1 call baseurl', 'buy:2 expect payments:main', 'buy:3 steer payments:main', 'buy:5 event hook', 'baseurl app payments:main', 'payments callback hook', 'hook forward baseurl']);
  assert.deepEqual(flow.absent, {});

  // A card for the test that is used, and then for what that one uses.
  const wider = await ok(app, 'PATCH', `/workflows/${flow.id}`, { nodes: [...flow.nodes, { test: 'Inner' }], links: [{ from: 'Inner', to: 'Buy' }] });
  assert.ok(wider.edges.some((edge) => edge.how === 'use' && edge.to === 'inner'));
  assert.ok(wider.edges.some((edge) => edge.from === 'inner' && edge.to === 'payments' && edge.toRow === route.id));
  const bare = await ok(app, 'POST', '/workflows', { name: 'Bare', nodes: ['Inner'] });
  assert.deepEqual(bare.absent.inner, [{ kind: 'endpoint', ref: mock.id, name: 'Payments' }]);
  const complete = await ok(app, 'PATCH', `/workflows/${bare.id}`, { show: ['inner'], baseVersion: bare.version });
  assert.deepEqual(complete.nodes.map((node) => node.kind), ['test', 'endpoint', 'endpoint', 'place']);
  assert.deepEqual(complete.nodes[0], bare.nodes[0], 'what was there stays where it is');
  assert.equal((await api(app, 'PATCH', `/workflows/${bare.id}`, { name: 'x', baseVersion: bare.version })).status, 409);
  assert.equal((await api(app, 'POST', '/workflows', { name: 'bare' })).status, 409);
  const everything = await ok(app, 'POST', '/workflows', { name: 'Everything', everything: true });
  assert.equal(everything.nodes.length, 5);

  const links = await ok(app, 'GET', '/connections');
  assert.deepEqual(links.endpoints.find((ep) => ep.id === mock.id).usedBy.map((item) => item.name).sort(), ['Buy', 'Inner']);
  assert.deepEqual(links.tests.find((item) => item.id === inner.id).usedBy, [{ id: made.id, name: 'Buy' }]);
  assert.deepEqual(links.endpoints.find((ep) => ep.id === hook.id).workflows.map((item) => item.name), ['All', 'Bare', 'Everything']);

  const copy = await ok(app, 'POST', `/workflows/${flow.id}/duplicate`);
  assert.equal(copy.name, 'All copy');
  await ok(app, 'DELETE', `/workflows/${copy.id}`);
  assert.equal((await api(app, 'GET', `/workflows/${copy.id}`)).status, 404);
  assert.ok(await ok(app, 'GET', `/tests/${made.id}`), 'its tests stay');
});

test('a workflow keeps its own schedule', async (t) => {
  const app = await boot(t);
  await ok(app, 'POST', '/tests', { name: 'A', steps: [{ wait: '1ms' }] });
  const gone = await ok(app, 'POST', '/tests', { name: 'Gone', steps: [] });
  const flow = await ok(app, 'POST', '/workflows', { name: 'Every hour', every: undefined, everyMinutes: 60, nodes: ['A'] });
  const bad = await ok(app, 'POST', '/workflows', { name: 'Bad', everyMinutes: 60, nodes: ['Gone'] });
  await ok(app, 'DELETE', `/tests/${gone.id}`);
  assert.ok(flow.nextRunAt > Date.now() + 59 * 60_000);
  const { error } = console;
  const said = [];
  console.error = (text) => said.push(text);
  try { app.ctx.tests.tick(Date.now() + 61 * 60_000); } finally { console.error = error; }
  assert.match(said[0], /"Bad" could not run/);
  const [first] = await ok(app, 'GET', `/test-runs?workflow=${flow.id}`);
  assert.equal(first.trigger, 'schedule');
  assert.equal((await app.ctx.tests.wait(first.id)).status, 'passed');
  assert.equal((await ok(app, 'GET', `/test-runs?workflow=${bad.id}`)).length, 0);
  assert.ok((await ok(app, 'GET', `/workflows/${bad.id}`)).nextRunAt > flow.nextRunAt, 'it is tried again later');
});

const FILE = `sidegate: 1
endpoints:
  - { slug: pay, type: mock, name: Payments, routes: [{ methods: [POST], path: /charges, scenarios: [{ name: Fine, status: 201 }] }] }
tests:
  - { name: First, steps: [{ request: "POST {{sidegate}}/pay/charges", save: { a: status } }] }
  - { name: Second, variables: { a: 0 }, steps: [{ check: [{ "variable.a": 201 }] }] }
workflows:
  - name: Both
    nodes:
      - First
      - { test: Second, values: { token: "\${WF_TOKEN}" } }
      - { endpoint: pay }
    links: [{ from: First, to: Second }]
`;
test('workflows live in the file and run on the command line', async (t) => {
  const app = await boot(t);
  const apply = (text, more = {}) => ok(app, 'POST', '/config/apply', { text, ...more });
  const plan = await ok(app, 'POST', '/config/diff', { text: FILE });
  assert.deepEqual(plan.create.map((item) => item.slug), ['pay', 'test "First"', 'test "Second"', 'workflow "Both"']);
  assert.deepEqual(plan.problems, []);
  const done = await apply(FILE, { variables: { WF_TOKEN: 'tok-12345' } });
  assert.deepEqual(done.problems, []);
  const [{ id }] = await ok(app, 'GET', '/workflows');
  const flow = await ok(app, 'GET', `/workflows/${id}`);
  assert.equal(flow.nodes[1].values.token, 'tok-12345');
  assert.ok(flow.nodes.every((node) => Number.isFinite(node.x)));
  assert.equal((await run(app, { workflowId: id })).status, 'passed');
  // Again, without the credential: nothing changes, and it is still there.
  assert.deepEqual((await apply(FILE)).update, []);
  const text = await (await fetch(`${app.adminUrl}/__sd/api/config`)).text();
  assert.match(text, /workflows:/);
  assert.doesNotMatch(text, /tok-12345/);
  const back = await ok(app, 'POST', '/config/diff', { text });
  assert.deepEqual([back.create, back.update, back.problems], [[], [], []]);
  assert.equal((await ok(app, 'GET', `/workflows/${id}`)).nodes[1].values.token, 'tok-12345');
  // A mistake is told, and nothing is deleted because of it.
  const wrong = await apply('sidegate: 1\nworkflows:\n  - { name: New, nodes: [Nope] }\n', { prune: true });
  assert.match(wrong.problems[0].error, /There is no test called "Nope"/);
  assert.equal((await ok(app, 'GET', '/workflows')).length, 1);
  const pruned = await apply('sidegate: 1\nworkflows:\n  - { name: New, nodes: [First] }\n', { prune: true });
  assert.deepEqual(pruned.remove.map((item) => item.slug), ['workflow "Both"']);
  assert.deepEqual((await ok(app, 'GET', '/workflows')).map((item) => item.name), ['New']);

  const dir = mkdtempSync(join(tmpdir(), 'sd-flow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'sidegate.yaml'), FILE.replace('to: Second }', 'to: Second, when: failed }'));
  const cli = (...args) => new Promise((resolve) => { execFile(process.execPath, [BIN, 'test', '--file', 'sidegate.yaml', ...args], { cwd: dir, env: { ...process.env, SIDEGATE_HOME: dir, SIDEGATE_INGEST_PORT: '0' } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr })); });
  const [good, mixed, unknown] = await Promise.all([cli('--workflow', 'both'), cli('--workflow', 'Both', '--tag', 'x'), cli('--workflow', 'Nope')]);
  assert.equal(good.code, 0, good.stderr);
  assert.match(good.stdout, /✓ First[\s\S]*· Second: not run \(Only when “First” fails; it passed\)[\s\S]*1 passed, 0 failed, 1 not run/);
  assert.equal(mixed.code, 2);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /no workflow called "Nope"/);
});

test('the example runs as it is, and takes the other way once its mock refuses', async (t) => {
  const app = await boot(t);
  const flow = await ok(app, 'POST', '/workflows/example', {});
  const names = (list) => list.map((item) => `${item.name}: ${item.status}`);
  const first = await ok(app, 'POST', '/test-runs', { workflowId: flow.id, wait: true });
  assert.deepEqual(names(first.results), ['Place an order: passed', 'The payment is announced: passed', 'Refund the order: passed', 'Report the failure: not_run']);
  const shop = Object.values(flow.endpoints).find((item) => item.routes.some((route) => route.responses.length > 1));
  await ok(app, 'POST', `/scenarios/${shop.routes.find((route) => route.responses.length > 1).responses[1].id}/activate`);
  const second = await ok(app, 'POST', '/test-runs', { workflowId: flow.id, wait: true });
  assert.deepEqual(names(second.results).slice(2), ['Refund the order: failed', 'Report the failure: passed']);
  // The list has a picture of the canvas, with the size of each card.
  const [item] = await ok(app, 'GET', '/workflows');
  assert.deepEqual([item.tests, item.endpoints, item.last.id], [4, 2, second.id]);
  assert.equal(item.picture.boxes.length, flow.nodes.length);
  assert.ok(item.picture.boxes.every((box) => box.w > 0 && box.h > 0));
  assert.equal(item.picture.links.filter(([, , kind]) => kind === 'then').length, 3);
  // And a second one beside it has names and addresses of its own.
  const other = await ok(app, 'POST', '/workflows/example', {});
  assert.notEqual(other.name, flow.name);
});

test('changes made in two places at once are both kept', () => {
  const card = (id, more) => ({ id, kind: 'test', ref: id, x: 0, y: 0, ...more });
  const base = { name: 'A', description: '', nodes: [card('a'), card('b'), card('c')], links: [{ from: 'a', to: 'b', when: 'passed' }] };
  const mine = { ...base, name: 'Mine', nodes: [card('a', { x: 8 }), card('b'), card('own')], links: [{ from: 'a', to: 'b', when: 'failed' }, { from: 'b', to: 'own', when: 'passed' }] };
  const theirs = { ...base, description: 'Theirs', nodes: [card('a', { values: { n: 1 } }), card('b'), card('c', { x: 80 }), card('new')], links: [...base.links, { from: 'b', to: 'new', when: 'passed' }] };
  const both = combine(base, mine, theirs);
  assert.deepEqual([both.name, both.description], ['Mine', 'Theirs']);
  assert.deepEqual(both.nodes.map((node) => node.id), ['a', 'b', 'new', 'own'], 'one was taken away here, one added on each side');
  assert.deepEqual(both.nodes[0], card('a', { x: 8, values: { n: 1 } }), 'two fields of one card');
  assert.deepEqual(both.links.map((link) => `${link.from} ${link.to} ${link.when}`), ['a b failed', 'b new passed', 'b own passed']);
  assert.equal(combine(base, base, theirs), theirs);
  // Taken away there, and not touched here.
  assert.deepEqual(combine(base, { ...base, name: 'x' }, { ...base, nodes: [card('a')], links: [] }).nodes.map((node) => node.id), ['a']);
  // Only together these two would go in a circle.
  assert.deepEqual(combine({ ...base, links: [] }, { ...base, links: [{ from: 'b', to: 'a', when: 'passed' }] }, base).links, base.links);
});
