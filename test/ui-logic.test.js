// UI logic that needs no browser: addresses, drafts, forms, diagnosis, texts.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { buildHash, parseHash } from '../public/core/router.js';
import { parseFrame } from '../public/core/live.js';
import * as drafts from '../public/core/drafts.js';
import { setLanguage, t } from '../public/core/i18n.js';
import ptBR from '../public/core/locale-pt-BR.js';
import { discard, edit, form, isDirty, keepMine, state, submit } from '../public/core/store.js';
import { asCode, diagnose, pipeline } from '../public/features/traffic.js';
import { PRESETS } from '../public/features/endpoint.js';
import { PROVIDERS, slugify } from '../public/features/lists.js';
import { explainFunnelError } from '../public/features/system.js';
import { HMAC_PRESETS } from '../src/lib/hmac.js';

import { parseTree, pathOf } from '../public/core/json-tree.js';
import { layout, visibleLines } from '../public/core/window.js';
import { templateSuggestions } from '../src/lib/templateCatalog.js';

globalThis.requestAnimationFrame ||= (run) => setTimeout(run, 0);
setLanguage('en');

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

test('words in Portuguese agree with their number', (t_) => {
  setLanguage('pt-BR');
  t_.after(() => setLanguage('en'));
  assert.equal(t('Delete Hook and 1 captured request'), 'Excluir Hook e 1 requisição capturada');
  assert.equal(t('Delete Hook and 3 captured requests'), 'Excluir Hook e 3 requisições capturadas');
  assert.equal(t('Applied: {created} new, {updated} changed', { created: 1, updated: 2 }), 'Aplicado: 1 novo, 2 alterados');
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

test('every text of the interface has a Portuguese translation', () => {
  const root = new URL('../public/', import.meta.url);
  const files = ['main.js', 'sd-json-editor.js', ...['core', 'components', 'features'].flatMap((dir) => readdirSync(new URL(dir, root)).map((name) => `${dir}/${name}`))].filter((name) => !name.includes('locale-'));
  const text = String.raw`'((?:[^'\\]|\\.)*)'`;
  const used = new Set();
  for (const file of files) {
    const source = readFileSync(new URL(file, root), 'utf8');
    const add = (pattern, from = source) => { for (const [, ...found] of from.matchAll(new RegExp(pattern, 'g'))) for (const key of found) used.add(key.replace(/\\(.)/g, '$1')); };
    add(String.raw`\bt\(${text}`);
    add(String.raw`\bt\([^()']*\? ${text} : ${text}`);
    add(String.raw`plural\([^']*?${text}, ${text}`);
    for (const [table] of source.matchAll(/^const (?:REASONS|OUTCOMES|STATES|SESSION|AGENT_STATES|DECISIONS|SECRET_HINT|FAULTS) = \{[\s\S]*?\};/gm)) add(String.raw`: \[?${text}`, table);
  }
  assert.ok(used.size > 600);
  assert.deepEqual([...used].filter((key) => !Object.hasOwn(ptBR, key)), []);
  for (const [key, value] of Object.entries(ptBR)) assert.deepEqual((value.match(/\{\w+\}/g) || []).sort(), (key.match(/\{\w+\}/g) || []).sort(), key);
  setLanguage('pt-BR');
  assert.equal(t('Use a number from 0 to 60000'), 'Use um número de 0 a 60000');
  setLanguage('en');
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

test('template variables and approvals are explained in Portuguese too', () => {
  for (const context of ['event', 'mockResponse']) for (const item of templateSuggestions(context)) for (const text of [item.label, item.description, item.group, item.dynamicLabel, item.dynamicKind]) if (text) assert.ok(Object.hasOwn(ptBR, text), text);
  setLanguage('pt-BR');
  assert.equal(t('Turn off authentication and signature checks on Loja'), 'Desligar a autenticação e a verificação de assinaturas em Loja');
  assert.equal(t('Delete Orders and 12 captured requests'), 'Excluir Orders e 12 requisições capturadas');
  assert.equal(t('something nobody translated'), 'something nobody translated');
  setLanguage('en');
});
