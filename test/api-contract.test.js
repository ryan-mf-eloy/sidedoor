// The admin API as a contract: described, validated, announced and safe to page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { bootTestApp, api, sseWaitFor } from './helpers.js';
import { ROUTES } from '../src/api/specs.js';
import { createApiRouter } from '../src/api/routes.js';
import { openDb } from '../src/db.js';
import { ensureAdminToken } from '../src/api/guard.js';

const boot = async (t, overrides) => { const app = await bootTestApp(overrides); t.after(() => app.close()); return app; };
const create = async (app, body) => { const { status, json } = await api(app, 'POST', '/endpoints', body); assert.equal(status, 200, JSON.stringify(json)); return json; };
const send = (app, slug, body = '{}') => fetch(`${app.ingestUrl}/${slug}`, { method: 'POST', body, headers: { 'content-type': 'application/json' } });

test('every route is described, and only existing routes are', () => {
  const routes = createApiRouter().routes.map((r) => `${r.method} ${r.pattern}`).sort();
  assert.deepEqual(routes, Object.keys(ROUTES).sort());
});

test('invalid input is a 400 that names the field, never a 500', async (t) => {
  const app = await boot(t);
  const mock = await create(app, { type: 'mock', name: 'M', path: '/x' });
  const other = await create(app, { type: 'mock', name: 'O', path: '/x' });
  const ws = (await api(app, 'POST', '/workspaces', { name: 'Other', activate: false })).json;
  const project = (await api(app, 'POST', '/projects', { name: 'P', workspaceId: ws.id })).json;
  const ep = `/endpoints/${mock.id}`;
  for (const [method, path, body, field] of [
    ['POST', '/endpoints', { type: 'mock', name: 'x', path: '/x', status: 99 }, 'status'],
    ['POST', '/endpoints', { type: 'mock', name: 'x', path: 'x' }, 'path'],
    ['POST', '/endpoints', { type: 'mock', name: 'x', path: '/x', body: '{bad' }, 'body'],
    ['POST', '/endpoints', { type: 'other', name: 'x' }, 'type'],
    ['POST', '/endpoints', { type: 'mock', name: { a: 1 }, path: '/x' }, 'name'],
    ['POST', '/endpoints', { type: 'mock', name: 'x', path: '/x', projectId: project.id }, 'projectId'],
    ['PATCH', ep, { mode: 'loop' }, 'mode'],
    ['PATCH', ep, { rate: { limit: '' } }, 'rate.limit'],
    ['PATCH', ep, { surprise: 1 }, 'surprise'],
    ['PATCH', ep, { rules: [{ op: 'regex', field: 'path', value: '(', action: 'drop' }] }, 'rules.0.value'],
    ['PATCH', ep, { projectId: project.id }, 'projectId'],
    ['POST', `${ep}/scenarios`, { name: 'x', status: 'abc' }, 'status'],
    ['POST', `${ep}/scenarios`, { name: 'x', delay: -5 }, 'delay'],
    ['POST', `${ep}/match-rules`, { when: 'header', key: '', op: 'equals', then: mock.scenarios[0].id }, 'key'],
    ['POST', `${ep}/match-rules`, { when: 'header', key: 'a', op: 'like', then: mock.scenarios[0].id }, 'op'],
    ['POST', `${ep}/match-rules`, { when: 'header', key: 'a', op: 'equals', then: other.scenarios[0].id }, 'then'],
    ['POST', '/projects', { name: 'x', workspaceId: 'nope' }, 'workspaceId'],
    ['POST', '/workspaces', [], 'body'],
  ]) {
    const res = await api(app, method, path, body);
    assert.equal(res.status, 400, `${method} ${path} ${JSON.stringify(body)} → ${JSON.stringify(res.json)}`);
    assert.equal(res.json.code, 'invalid');
    assert.ok(res.json.fields[field], `${field} in ${JSON.stringify(res.json)}`);
  }
  for (const path of ['/projects/x', '/scenarios/x', '/match-rules/x', '/requests/x', '/endpoints/x']) assert.equal((await api(app, 'DELETE', path)).status, 404, path);
  assert.equal((await api(app, 'GET', '/endpoints/%zz')).status, 400);
});

test('mocks can be created whole, with non-JSON bodies and templates', async (t) => {
  const app = await boot(t);
  const xml = await create(app, { type: 'mock', name: 'X', path: '/x', contentType: 'application/xml', body: '<a/>' });
  assert.equal(xml.scenarios[0].headers['Content-Type'], 'application/xml');
  const full = await create(app, { type: 'mock', name: 'F', path: '/x', mode: 'sequence', scenarios: [{ name: 'A', status: 201, body: { a: 1 } }, { name: 'B', body: '{"n": {{$body.n}}}' }] });
  assert.equal(full.scenarios.length, 2);
  assert.equal(full.scenarios[0].active, true);
  await api(app, 'DELETE', `/scenarios/${full.scenarios[0].id}`);
  assert.equal((await api(app, 'GET', `/endpoints/${full.id}`)).json.scenarios[0].active, true);
});

test('a refused change leaves the endpoint untouched', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'A', slug: 'a', hmac: { enabled: true, secret: 's' } });
  assert.equal((await api(app, 'PATCH', `/endpoints/${ep.id}`, { name: 'B', protocol: 'graphql', sdl: 'nope' })).status, 400);
  assert.equal((await api(app, 'PATCH', `/endpoints/${ep.id}`, { protocol: 'websocket' })).status, 409);
  const now = (await api(app, 'GET', `/endpoints/${ep.id}`)).json;
  assert.equal(now.name, 'A');
  assert.equal(now.protocol, 'http');
  assert.equal((await api(app, 'PATCH', `/endpoints/${ep.id}`, { hmac: { provider: 'github' } })).json.config.hmac.header, 'X-Hub-Signature-256');
});

test('changes are announced with their author, and missed events are replayed', async (t) => {
  const app = await boot(t);
  const change = await sseWaitFor(app, 'change', () => create(app, { type: 'inspector', name: 'A', slug: 'a' }));
  assert.equal(change.entity, 'endpoint');
  assert.equal(change.action, 'created');
  assert.equal(change.actor.kind, 'api');
  assert.ok(change.id && change.workspaceId);
  const read = async (lastEventId) => {
    const controller = new AbortController();
    const res = await fetch(`${app.adminUrl}/__sd/api/events`, { headers: { 'last-event-id': lastEventId }, signal: controller.signal });
    const { value } = await res.body.getReader().read();
    let text = new TextDecoder().decode(value);
    if (!text.includes('hello')) text += new TextDecoder().decode((await res.body?.getReader?.().read().catch(() => ({})))?.value);
    controller.abort();
    return text;
  };
  assert.match(await read('other:5'), /event: resync|retry/);
  assert.ok(app.events.history.length >= 1);
});

test('request pages are light, stable and survive clean-up', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'A', slug: 'a' });
  for (let i = 0; i < 5; i++) await send(app, 'a', JSON.stringify({ i, pad: 'x'.repeat(1000) }));
  const page = (query) => api(app, 'GET', `/endpoints/${ep.id}/requests/page?${query}`).then((r) => r.json);
  const first = await page('limit=2');
  assert.deepEqual(first.items.map((r) => r.seq), [5, 4]);
  assert.equal(first.total, 5);
  assert.equal(first.items[0].body, undefined);
  assert.equal(first.items[0].bodyPreview.length, 200);
  assert.deepEqual((await page(`limit=2&before=${first.nextCursor}`)).items.map((r) => r.seq), [3, 2]);
  assert.equal((await page('search=100%25')).total, 0);
  await api(app, 'DELETE', `/endpoints/${ep.id}/requests`);
  await send(app, 'a');
  assert.deepEqual((await page('after=5')).items.map((r) => r.seq), [6]);
});

test('retention removes old requests, keeps pinned ones and fixes counters', async (t) => {
  const app = await boot(t);
  const ep = await create(app, { type: 'inspector', name: 'A', slug: 'a', retention: { maxRequests: 2 } });
  for (let i = 0; i < 6; i++) await send(app, 'a');
  const all = (await api(app, 'GET', `/endpoints/${ep.id}/requests/page`)).json.items;
  await api(app, 'PATCH', `/requests/${all.at(-1).id}`, { pinned: true });
  while (app.store.purgeExpired());
  assert.deepEqual((await api(app, 'GET', `/endpoints/${ep.id}/requests/page`)).json.items.map((r) => r.seq), [6, 5, 1]);
  assert.equal((await api(app, 'GET', `/endpoints/${ep.id}`)).json.requestCount, 3);
  // The megabytes of one endpoint are its own: the newest that fit stay.
  const heavy = await create(app, { type: 'inspector', name: 'Heavy', slug: 'heavy', retention: { maxRequests: 0, maxMegabytes: 1 } });
  for (let i = 0; i < 4; i++) await fetch(`${app.ingestUrl}/heavy`, { method: 'POST', body: 'x'.repeat(400_000) });
  while (app.store.purgeExpired());
  assert.deepEqual((await api(app, 'GET', `/endpoints/${heavy.id}/requests/page`)).json.items.map((r) => r.seq), [4, 3]);
  await api(app, 'PATCH', '/storage/retention', { maxAgeDays: 1 });
  while (app.store.purgeExpired(Date.now() + 2 * 86400000));
  assert.equal((await api(app, 'GET', `/endpoints/${ep.id}/requests/page`)).json.total, 1);
  assert.ok((await api(app, 'GET', '/storage')).json.totalBytes > 0);
});

test('databases are private, backed up before an update, and never downgraded', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'a.db');
  openDb(file).close();
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  let raw = new DatabaseSync(file);
  raw.exec('PRAGMA user_version = 5');
  raw.close();
  openDb(file).close();
  assert.equal(readdirSync(dir).filter((name) => name.includes('.backup-v5-')).length, 1);
  raw = new DatabaseSync(file);
  raw.exec('PRAGMA user_version = 999');
  raw.close();
  assert.throws(() => openDb(file), /newer version/);
});

test('an admin listener reachable from outside asks for a token', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const open = { adminHost: '127.0.0.1', adminToken: '' };
  assert.equal(ensureAdminToken(open, dir), null);
  const exposed = { adminHost: '0.0.0.0', adminToken: '' };
  const file = ensureAdminToken(exposed, dir);
  assert.ok(existsSync(file) && exposed.adminToken.length > 20);
  const app = await boot(t, { adminToken: 'let-me-in' });
  const status = (headers) => fetch(`${app.adminUrl}/__sd/api/state`, { headers }).then((r) => r.status);
  assert.equal(await status({}), 401);
  assert.equal(await status({ authorization: 'Bearer nope' }), 401);
  assert.equal(await status({ authorization: 'Bearer let-me-in' }), 200);
  assert.equal((await fetch(`${app.adminUrl}/__sd/api/health`)).status, 200);
});

test('the API describes itself', async (t) => {
  const app = await boot(t);
  const doc = (await api(app, 'GET', '/v1/openapi.json')).json;
  assert.equal(doc.openapi, '3.1.0');
  assert.ok(doc.paths['/endpoints/{id}'].patch.requestBody);
  assert.equal((await api(app, 'GET', '/version')).json.version, doc.info.version);
});
