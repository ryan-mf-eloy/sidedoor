// UI logic that needs no browser: addresses, drafts, forms, diagnosis, texts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { buildHash, parseHash } from '../public/core/router.js';
import { parseFrame } from '../public/core/live.js';
import * as drafts from '../public/core/drafts.js';
import { plural, t } from '../public/core/i18n.js';
import { discard, edit, form, isDirty, keepMine, state, submit } from '../public/core/store.js';
import { asCode, diagnose, pipeline } from '../public/features/traffic.js';
import { PRESETS } from '../public/features/endpoint.js';
import { PROVIDERS, slugify } from '../public/features/lists.js';
import { explainFunnelError } from '../public/features/system.js';
import { HMAC_PRESETS } from '../src/lib/hmac.js';

import { parseTree, pathOf } from '../public/core/json-tree.js';
import { layout, visibleLines } from '../public/core/window.js';

globalThis.requestAnimationFrame ||= (run) => setTimeout(run, 0);

test('addresses survive building and parsing, and old ones still work', () => {
  for (const [name, params, query] of [
    ['dashboard', {}, {}], ['new', { kind: 'mock' }, {}], ['agents', { tab: 'approvals' }, {}], ['settings', {}, {}],
    ['endpoint', { id: 'ep 1/ü', tab: 'traffic' }, { search: 'a&b=c', status: '5xx' }], ['request', { id: 'ep1', request: 'r1' }, { tab: 'headers' }], ['compare', { id: 'ep1', a: 'x', b: 'y' }, {}],
  ]) assert.deepEqual(parseHash(buildHash(name, params, query, 'ws 1')), { name, params, query, workspace: 'ws 1' });
  assert.deepEqual(parseHash(''), { name: 'dashboard', params: {}, query: {}, workspace: null });
  assert.equal(parseHash('#/endpoints/ep1').params.tab, '');
  assert.equal(parseHash('#/endpoints/ep1/requests').params.tab, 'requests');
  assert.equal(parseHash('#/nowhere/at/all').name, 'not-found');
  assert.equal(parseHash('#/endpoints/%E0%A4%A').name, 'endpoint');
  assert.deepEqual(parseHash('#/inspector?ep=e1').params, { id: 'e1', tab: 'traffic' });
  assert.deepEqual(parseHash('#/settings?ep=e1&tab=hmac'), { name: 'endpoint', params: { id: 'e1', tab: 'settings' }, query: { section: 'hmac' }, workspace: null });
  assert.deepEqual(parseHash('#/agents/approvals/ap-1').params, { tab: 'approvals', item: 'ap-1' });
  assert.deepEqual(parseHash('#/request?ep=e1&req=r1&tab=body').params, { id: 'e1', request: 'r1' });
});

test('event frames are parsed with their id', () => {
  assert.deepEqual(parseFrame('id: 7:42\nevent: change\ndata: {"a":1}'), { id: '7:42', type: 'change', data: '{"a":1}' });
  assert.deepEqual(parseFrame(': ping'), { id: '', type: 'message', data: '' });
});

test('realtime scripts and fixtures round-trip through their forms', () => {
  const script = { name: 'S', enabled: true, connectActions: [{ type: 'send', delayMs: 5, payload: { a: [1] } }, { type: 'send', delayMs: 0, payload: 'plain' }, { type: 'emit', delayMs: 0, payload: {}, event: 'x' }, { type: 'ack', delayMs: 0, payload: { ok: true } }, { type: 'close', delayMs: 0, code: 4001, reason: 'bye' }, { type: 'terminate', delayMs: 9 }] };
  assert.deepEqual(drafts.scriptForApi(drafts.scriptDraft(script)), script);
  for (const match of [{ kind: 'message', event: '', text: 'hi', payload: null }, { kind: 'message', event: '', text: '', payload: { a: 1 } }]) assert.deepEqual(drafts.stepForApi(drafts.stepDraft({ match, actions: [] }), 'websocket').match, match);
  assert.equal(drafts.stepForApi(drafts.stepDraft({ match: { kind: 'event', event: 'join' } }), 'socketio').match.event, 'join');
  const fixture = { name: 'F', operationName: 'Q', documentHash: '', operationType: 'query', variablesMatch: { id: 1 }, response: { data: { a: null } }, subscriptionEvents: [], delayMs: 3, enabled: false };
  assert.deepEqual(drafts.fixtureForApi(drafts.fixtureDraft(fixture)), fixture);
  assert.throws(() => drafts.fixtureForApi({ ...drafts.fixtureDraft(fixture), responseText: '{' }), (error) => !!error.fields.response);
});

test('how a response behaves round-trips, and defaults stay out', () => {
  assert.equal(drafts.behaviorForApi(drafts.behaviorDraft(null)), null);
  const behavior = { delayMax: 9, times: 2, weight: 0, fault: 'reset', raw: true, stream: [{ data: { a: 1 }, delayMs: 5 }], actions: [{ op: 'set', key: 'a', value: '12' }, { op: 'set', key: 'b', value: 12 }, { op: 'add', key: 'c' }, { op: 'merge', key: 'd', value: { x: '{{uuid}}' } }, { op: 'delete', key: 'e' }] };
  assert.deepEqual(drafts.behaviorForApi(drafts.behaviorDraft(behavior)), behavior);
  assert.throws(() => drafts.behaviorForApi({ ...drafts.behaviorDraft(behavior), streamText: '[' }), (error) => !!error.fields['behavior.stream']);
});

test('headers are edited as lines', () => {
  assert.deepEqual(drafts.headersFromText('A: 1\n\n X-Url : http://x:80/\n'), { A: '1', 'X-Url': 'http://x:80/' });
  assert.throws(() => drafts.headersFromText('nonsense'), (error) => !!error.fields.headers);
  assert.equal(drafts.numeric('12'), 12);
  assert.equal(drafts.numeric(''), '');
});

test('a form keeps what the user typed when the server version changes', async () => {
  let entry = form('k', { name: 'a' });
  edit(entry, (value) => { value.name = 'mine'; });
  entry = form('k', { name: 'theirs' });
  assert.equal(entry.value.name, 'mine');
  assert.ok(entry.theirs);
  keepMine(entry);
  assert.ok(isDirty(entry));
  entry = form('k', { name: 'later' });
  discard(entry);
  assert.deepEqual(entry.value, { name: 'later' });
  assert.equal(form('k', { name: 'newest' }).value.name, 'newest', 'an untouched form follows the server');
  // Typing while a save is under way stays unsaved, and a failure loses nothing.
  edit(entry, (value) => { value.name = 'one'; });
  await submit(entry, async () => { edit(entry, (value) => { value.name = 'two'; }); });
  assert.equal(entry.value.name, 'two');
  assert.ok(isDirty(entry));
  assert.equal(await submit(entry, async () => { throw Object.assign(new Error('no'), { fields: { name: 'Required' } }); }), false);
  assert.deepEqual([entry.errors.name, entry.value.name, isDirty(entry)], ['Required', 'two', true]);
  delete state.forms.k;
});

test('a refused request says why and where it stopped', () => {
  const endpoint = { id: 'e', config: { auth: { enabled: true }, hmac: { enabled: true }, rate: { enabled: true } } };
  const refused = { outcome: 'unauthorized', signature: 'invalid', note: 'timestamp-out-of-tolerance' };
  assert.match(diagnose(refused, endpoint).text, /older than/);
  assert.deepEqual(pipeline(refused, endpoint).map((step) => step.state), ['ok', 'bad', 'skipped']);
  assert.equal(diagnose({ outcome: 'captured', signature: 'valid' }, endpoint), null);
  assert.match(diagnose({ outcome: 'forward_failed', forwardedTo: 'http://x', note: 'forward error: ECONNREFUSED' }, endpoint).text, /ECONNREFUSED/);
});

test('copying as code keeps the body and leaves secrets out', () => {
  const request = { method: 'POST', path: '/x', rawQuery: '?a=1', rawHeaders: [['Host', 'h'], ['X-Hub-Signature-256', 'sha256=abc'], ['X-Name', 'it\'s']], body: '{"a":"it\'s $HOME"}' };
  const curl = asCode(request, 'curl', 'http://h/x');
  assert.match(curl, /'http:\/\/h\/x\?a=1'/);
  assert.ok(curl.includes(`'{"a":"it'\\''s $HOME"}'`));
  for (const format of ['curl', 'fetch', 'python', 'httpie']) {
    const text = asCode(request, format, 'http://h/x');
    assert.doesNotMatch(text, /sha256=abc|Host/);
    assert.match(text, /X-Name/);
  }
});

test('names become the same address as on the server', () => {
  assert.equal(slugify('Pagar.me Produção'), 'pagar-me-producao');
});

test('Tailscale errors become something the user can act on', () => {
  assert.equal(explainFunnelError('spawn tailscale ENOENT').step, 'install');
  assert.equal(explainFunnelError('Tailscale is stopped.').command, 'tailscale up');
  assert.equal(explainFunnelError(''), null);
  assert.match(explainFunnelError('Cloudflare Tunnel is not installed: the command cloudflared was not found').title, /^Cloudflare Tunnel is not installed/);
  assert.match(explainFunnelError('ngrok stopped (code 1) authtoken missing').command, /authtoken/);
});

test('provider presets match the ones the server verifies with', () => {
  assert.deepEqual(PROVIDERS.map(([id]) => id).sort(), Object.keys(HMAC_PRESETS).sort());
  for (const [id, { algo, header, encoding }] of Object.entries(HMAC_PRESETS)) assert.deepEqual(PRESETS[id], [algo, header, encoding], id);
});

test('the program speaks one language', () => {
  const root = new URL('../', import.meta.url);
  const files = ['public', 'src', 'bin', 'docs'].flatMap((dir) => readdirSync(new URL(dir, root), { recursive: true }).map((name) => `${dir}/${String(name).replaceAll('\\', '/')}`)).filter((name) => /\.(js|ts|html|css|yaml|sql|md)$/.test(name));
  // Names of people, places and companies, and what tests accents.
  const allowed = new Set(['Fábio', 'João', 'São', 'Efí', 'ção', 'Produção']);
  const found = [];
  for (const file of ['README.md', ...files]) for (const [word] of readFileSync(new URL(file, root), 'utf8').matchAll(/[A-Za-z]*[À-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ]*/g)) if (!allowed.has(word)) found.push(`${file}: ${word}`);
  assert.deepEqual(found, []);
});

test('texts take values, and numbers agree with their words', () => {
  assert.equal(t('Delete {name}? {missing}', { name: 'Hook' }), 'Delete Hook? {missing}');
  assert.deepEqual([plural(1, '{n} request', '{n} requests'), plural(1200, '{n} request', '{n} requests')], ['1 request', '1,200 requests']);
});

test('a JSON tree keeps tokens as written and refuses what is not JSON', () => {
  const show = (node) => (node.items ? `${node.kind}${node.items.map((item) => (item.key === null ? '' : `${item.key}:`) + show(item.node)).join(',')}${node.kind === '{' ? '}' : ']'}` : node.text);
  for (const text of ['{"a":1.10,"a":[],"b":{"c":[1,{"d":null}]},"e":"\\u00e9\\""}', '[[],{},[{}],-0.5e+10,true]', '"x"', '12345678901234567890']) assert.equal(show(parseTree(text)), text);
  assert.equal(show(parseTree(' { "a" : [ 1 , 2 ] } \n')), '{"a":[1,2]}');
  for (const text of ['', '{', '[1,]', '{"a"}', '{a:1}', '[1 2]', '01', '1 1', '{"a":1,}', '"\n"', 'nul', '[}']) assert.equal(parseTree(text), null, text);
  const started = performance.now();
  assert.ok(parseTree('['.repeat(200_000) + ']'.repeat(200_000)));
  assert.equal(parseTree(`"${'\\\\'.repeat(200_000)}`), null);
  assert.ok(performance.now() - started < 1500);
  assert.equal(pathOf(['"data"', '"items"', 0, '"odd key"']), 'data.items[0]["odd key"]');
});

test('only the rows on screen are drawn, whatever the length of the list', () => {
  const day = 86_400_000;
  const base = new Date(2026, 0, 10, 12).getTime();
  const items = Array.from({ length: 5000 }, (_, i) => ({ id: i, receivedAt: base - Math.floor(i / 1000) * day }));
  const all = layout(items, { row: 36, header: 30 });
  assert.equal(all.lines.filter((line) => line.day).length, 5);
  assert.equal(all.height, 5000 * 36 + 5 * 30);
  for (const top of [0, 50_000, all.height - 900, all.height + 500]) {
    const { shown, before, after } = visibleLines(all, top, 900);
    assert.ok(shown.length < 60);
    assert.equal(before + shown.reduce((sum, line) => sum + line.height, 0) + after, all.height);
  }
  assert.deepEqual(visibleLines(layout([], { row: 36, header: 30 }), 0, 900), { shown: [], before: 0, after: 0 });
});


test('a test survives the editor: what is loaded and saved unchanged stays the same', async () => {
  const { copyOf, pathsOf, resultsById, rowsFromCsv, stepTitle, testDraft, testForApi, valueOf, variablesBefore, freshStep, STEP_TYPES } = await import('../public/core/test-drafts.js');
  const { normalize } = await import('../src/tests/definition.js');
  const { value: stored } = normalize({
    name: 'All', suite: 'S', tags: ['a'], variables: { n: 1, text: '007', list: [1, { a: 2 }] }, data: [{ name: 'x', big: '12345678901234567890' }], timeout: '5s', retries: 1, every: '1h',
    steps: [
      { request: 'POST http://x.test/a', name: 'Send', body: { a: { b: 1 } }, headers: { X: '1' }, query: { q: 'v' }, auth: { type: 'bearer', token: '{{t}}' }, timeout: '5s', times: 3, concurrency: 2, checks: [{ status: 201 }, { 'body.id': { exists: true } }, { body: { matches: { a: 1 } } }, { 'body.z': '007' }], save: { id: 'body.id', code: { from: 'text', match: 'x(.)' } }, retry: { within: '2s', every: '100ms' }, continueOnFailure: true, delay: '10ms' },
      { request: 'POST http://x.test/q', graphql: { query: '{ a }', variables: { v: 1 } } }, { event: 'stripe charge.refunded', to: 'events', secret: 's', duplicates: 2, sign: false }, { event: 'custom', to: 'events', body: { a: 1 } },
      { expect: 'p', method: 'POST', where: { 'body.id': 1 }, exactly: 0, within: '1s', onlyNew: true }, { expect: 'p', atLeast: 2, atMost: 4 }, { expect: 'p' }, { mock: 'p', route: 'POST /c', respond: 'D' }, { mock: 'p', fail: 2 }, { mock: 'p', remember: { a: 1 } }, { mock: 'p', reset: true },
      { wait: '3s' }, { set: { b: 2 } }, { check: { 'variable.b': 2 } }, { websocket: 'c', messages: [{ send: { a: 1 } }, { expect: 'hi', within: '1s' }] }, { test: 'Log in', values: { user: 'x' } }, { group: [{ wait: 1 }, { group: [{ wait: 2 }], times: 2 }], each: 'a, b', as: 'n', parallel: true, when: { 'variable.a': { not_empty: true } } },
    ],
    cleanup: [{ request: 'DELETE http://x.test/a' }],
  });
  const again = normalize(testForApi(testDraft(stored)));
  assert.equal(again.problems, null);
  // The same in the words of a file: defaults that are only written out do not count.
  const { shortTest } = await import('../src/tests/definition.js');
  assert.deepEqual(shortTest(again.value), shortTest(stored));
  assert.deepEqual(testDraft(again.value), testDraft(stored));
  for (const type of Object.keys(STEP_TYPES)) assert.ok(stepTitle(freshStep(type)), type);
  assert.deepEqual(['201', '007', 'true', '1.50', '-3', '[1]', '{{a}}', '12345678901234567890', ''].map(valueOf), [201, '007', true, '1.50', -3, [1], '{{a}}', '12345678901234567890', '']);

  const draft = testDraft(stored);
  const group = draft.steps.at(-1);
  assert.notEqual(copyOf(group).steps[0].id, group.steps[0].id);
  const names = variablesBefore(draft, group.steps[0].id, [{ name: 'key', secret: true }]).map((item) => item.name);
  for (const name of ['sidegate', 'key', 'n', 'big', 'id', 'code', 'b', 'n', 'index']) assert.ok(names.includes(name), name);
  assert.ok(!variablesBefore(draft, draft.steps[0].id).some((item) => item.name === 'code'), 'not known yet');

  assert.deepEqual(rowsFromCsv('name,amount,note\n"a, b",10,"say ""hi"""\r\nc,007,\n'), [{ name: 'a, b', amount: 10, note: 'say "hi"' }, { name: 'c', amount: '007', note: '' }]);
  assert.deepEqual(rowsFromCsv('a\tb c\n1\t2'), [{ a: 1, b_c: 2 }]);
  assert.equal(rowsFromCsv('[{"a":1}]'), null);
  assert.deepEqual(pathsOf('{"a":{"b":[{"c":1}]},"odd key":1}'), ['a', 'a.b', 'a.b[0]', 'a.b[0].c', '["odd key"]']);
  const found = resultsById({ steps: [{ id: 'g', status: 'failed', children: [{ type: 'round', children: [{ id: 's', status: 'failed', message: 'first' }] }, { type: 'round', children: [{ id: 's', status: 'passed' }] }] }], cleanup: [] });
  assert.equal(found.get('s').message, 'first');
  assert.throws(() => testForApi({ ...draft, dataText: '{"a":1}' }), (error) => !!error.fields.data);
});

test('steps are put after, beside and into each other, and no empty lane is left', async () => {
  const { clashes, moveTo, nudge, placeStep, putStep, relane, removeStep, sendTo, ungroup, unlane } = await import('../public/core/step-tree.js');
  const { findStep, freshStep, testDraft, testForApi, walkSteps } = await import('../public/core/test-drafts.js');
  const { normalize, shortTest } = await import('../src/tests/definition.js');
  const make = (steps) => testDraft(normalize({ name: 'x', steps }).value);
  const w = (name) => ({ name, wait: 1 });
  const id = (draft, name) => [...walkSteps(draft)].find(({ step }) => step.name === name).step.id;
  // a letter for each step, (a b) for lanes, [a b] for steps in order within one, {a b} for a loop
  const draw = (steps) => steps.map((step) => (step.type !== 'group' ? step.name : step.parallel ? `(${draw(step.steps)})` : step.repeat === 'once' ? `[${draw(step.steps)}]` : `{${draw(step.steps)}}`)).join(' ');
  const draft = make([w('a'), w('b'), w('c'), w('d')]);
  const does = (expected, work) => { const said = work(); assert.equal(draw(draft.steps), expected); assert.equal(normalize(testForApi(draft)).problems, null); return said; };
  does('(a b) c d', () => placeStep(draft, id(draft, 'b'), id(draft, 'a'), 'right'));
  does('(c a b) d', () => placeStep(draft, id(draft, 'c'), id(draft, 'a'), 'left'));
  does('(c a [b d])', () => placeStep(draft, id(draft, 'd'), id(draft, 'b'), 'after'));
  assert.deepEqual(shortTest(normalize(testForApi(draft)).value).steps[0].together.map((lane) => (Array.isArray(lane) ? lane.map((step) => step.name) : lane.name)), ['c', 'a', ['b', 'd']]);
  // With the keyboard: along the lanes, out above and below, and in beside the one above.
  does('(c [b d] a)', () => nudge(draft, id(draft, 'd'), 'left'));
  assert.equal(does('(c [b d] a)', () => nudge(draft, id(draft, 'a'), 'right')), false);
  does('(c [d b] a)', () => nudge(draft, id(draft, 'd'), 'up'));
  does('d (c b a)', () => nudge(draft, id(draft, 'd'), 'up'));
  does('(c b a) d', () => nudge(draft, id(draft, 'd'), 'down'));
  does('(c b a d)', () => nudge(draft, id(draft, 'd'), 'right'));
  does('(c b a) d', () => nudge(draft, id(draft, 'd'), 'down'));
  assert.equal(does('(c b a) d', () => nudge(draft, id(draft, 'd'), 'down')), false);
  does('(c b) d', () => removeStep(draft, id(draft, 'a')));
  does('b d', () => removeStep(draft, id(draft, 'c')));

  // A loop keeps its steps, whatever their number; nothing goes into itself.
  const loop = freshStep('group');
  does('b {} d', () => putStep(draft, loop, id(draft, 'b'), 'after'));
  does('{b} d', () => sendTo(draft, id(draft, 'b'), 'steps.1.steps'));
  assert.equal(does('{b} d', () => sendTo(draft, loop.id, 'steps.0.steps')), false);
  assert.equal(does('{b} d', () => placeStep(draft, loop.id, id(draft, 'b'), 'before')), false);
  does('({b} d)', () => placeStep(draft, id(draft, 'd'), loop.id, 'right'));
  does('{b} d', () => ungroup(draft, findStep(draft, loop.id) && draft.steps[0].id));
  does('b d', () => ungroup(draft, loop.id));
  // Two that run together from the start, and one that has a name of its own stays.
  const both = freshStep('together');
  does('b (GET GET) d'.replaceAll('GET', ''), () => putStep(draft, both, id(draft, 'b'), 'after'));
  both.name = 'Race';
  does('b () d', () => { removeStep(draft, both.steps[0].id); removeStep(draft, both.steps[0].id); });

  // A block with a rule of its own stays whole beside another step, and keeps the rule
  // when it is down to one lane for a moment. One without is taken apart.
  const rules = make([w('a'), { together: [w('b'), w('c')], passes: 1, stagger: 40 }, { together: [w('d'), w('e')] }]);
  const shows = (expected, work) => { const said = work(); assert.equal(draw(rules.steps), expected); assert.equal(normalize(testForApi(rules)).problems, null); return said; };
  const own = rules.steps[1];
  shows('(a (b c)) (d e)', () => placeStep(rules, own.id, id(rules, 'a'), 'right'));
  shows('a (b c) (d e)', () => placeStep(rules, own.id, rules.steps[0].id, 'after'));
  own.passes = 'any';
  shows('a (c) (d e) b', () => sendTo(rules, id(rules, 'b'), 'steps'));
  shows('a (b c) (d e)', () => placeStep(rules, id(rules, 'b'), id(rules, 'c'), 'left'));
  assert.deepEqual([own.passes, own.staggerMs], ['any', 40]);
  shows('(a d e) (b c)', () => { placeStep(rules, rules.steps[2].id, id(rules, 'a'), 'right'); });

  // Removed, the next card is looked at, never a lane that has none.
  const next = make([{ together: [w('b'), w('x'), [w('c'), w('d')]] }, { name: 'L', group: [w('f')], times: 2 }]);
  const nameOf = (one) => findStep(next, one).step.name;
  assert.equal(nameOf(removeStep(next, id(next, 'x'))), 'c');
  assert.equal(nameOf(removeStep(next, id(next, 'b'))), 'c');
  assert.equal(draw(next.steps), 'c d {f}');
  assert.equal(nameOf(removeStep(next, id(next, 'f'))), 'L');
  // One step goes into a loop on its way and out of it at the end; a loop goes past one.
  const way = make([w('a'), { name: 'L', group: [w('f')], times: 2 }, w('z')]);
  const goes = (expected, name, key) => { nudge(way, id(way, name), key); assert.equal(draw(way.steps), expected); };
  goes('{a f} z', 'a', 'down'); goes('{f a} z', 'a', 'down'); goes('{f} a z', 'a', 'down'); goes('{f a} z', 'a', 'up'); goes('z {f a}', 'L', 'down'); goes('{z f a}', 'z', 'down');

  // To any place that takes a new step; what it is part of is no such place.
  const move = make([w('a'), w('b'), { name: 'L', group: [w('f')], times: 2 }]);
  const moves = (expected, name, put, done = true) => { assert.equal(moveTo(move, id(move, name), put), done); assert.equal(draw(move.steps), expected); };
  moves('b {f a}', 'a', (f, step) => putStep(f, step, id(f, 'f'), 'after'));
  moves('(f b) {a}', 'f', (f, step) => putStep(f, step, id(f, 'b'), 'left'));
  moves('b {a} f', 'f', (f, step) => f.steps.push(step));
  moves('b {a} f', 'L', (f, step) => putStep(f, step, id(f, 'a'), 'after'), false);
  moves('b {a} f', 'b', (f, step) => putStep(f, step, id(f, 'b'), 'right'));

  // Other ways to run a block can be looked at without losing its lanes.
  const look = make([{ together: [w('a'), [w('b'), w('c')], w('d')] }]);
  const [group] = look.steps;
  unlane(group);
  assert.equal(draw(group.steps), 'a b c d');
  relane(group);
  assert.equal(draw(group.steps), 'a [b c] d');
  assert.equal('lanes' in group, false);

  // Nothing to go through, or a single round, is no loop.
  const loops = make([{ group: [w('a')], times: 3, parallel: true }]);
  loops.steps[0].times = 1;
  assert.throws(() => testForApi(loops), (error) => /At least 2/.test(error.fields['steps.0.times']));
  Object.assign(loops.steps[0], { repeat: 'each', each: ' ' });
  assert.throws(() => testForApi(loops), (error) => /go through/.test(error.fields['steps.0.each']));
  assert.match(normalize({ name: 'x', steps: [{ group: [w('a')], each: '' }] }).problems['steps.0.each'], /Give a list/);

  // What another one saves at the same time may not be there yet.
  const race = make([{ request: 'GET http://x.test/', save: { known: 'body.a' } }, { together: [{ name: 'saves', request: 'GET http://x.test/', save: { id: 'body.id', known: 'body.b' } }, [{ name: 'uses', request: 'GET http://x.test/{{id}}/{{known}}' }, { name: 'own', set: { n: 1 } }, { name: 'fine', wait: 1, when: { 'variable.n': 1 } }]] }, { name: 'later', request: 'GET http://x.test/{{id}}' }]);
  assert.deepEqual([...clashes(race)].map(([step, { name, by }]) => [findStep(race, step).step.name, name, by.name]), [['uses', 'id', 'saves']]);
  assert.equal(clashes(race, ['id']).size, 0);
  const looks = make([{ together: [{ name: 'saves', request: 'GET http://x.test/', save: { id: 'body.id' } }, { name: 'checks', check: [{ 'variable.id': 1 }] }, { name: 'only if', wait: 1, when: { 'variable.id': 1 } }] }]);
  assert.deepEqual([...clashes(looks).keys()].map((one) => findStep(looks, one).step.name), ['checks', 'only if']);
});
