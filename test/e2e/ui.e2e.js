// Browser tests for behavior the fake DOM cannot show: focus, live updates and
// hostile payloads. Run with `node --test test/e2e/*.e2e.js`.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { api, bootTestApp } from '../helpers.js';

async function loadPlaywright() {
  try { return await import('playwright'); }
  catch {
    // A globally installed copy is only visible to CommonJS resolution.
    try { return createRequire(import.meta.url)('playwright'); } catch { return null; }
  }
}
const playwright = await loadPlaywright();
const options = { skip: playwright ? false : 'playwright is not installed', concurrency: true };

let app;
let browser;
before(async () => {
  if (!playwright) return;
  app = await bootTestApp();
  // `localBase` reports the configured port, which is 0 for ephemeral tests.
  app.config.ingestPort = app.ingestServer.address().port;
  browser = await (playwright.chromium || playwright.default.chromium).launch();
});
after(async () => {
  if (browser) await browser.close();
  if (app) await app.close();
});

const create = async (body) => {
  const result = await api(app, 'POST', '/endpoints', body);
  assert.equal(result.status < 300, true, JSON.stringify(result.json));
  return result.json;
};
const webhook = (slug) => create({ type: 'inspector', name: `Hook ${slug}`, slug });
const send = (slug, body, headers = { 'content-type': 'application/json' }) => fetch(`${app.ingestUrl}/${slug}`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

async function open(t, hash = '') {
  const page = await browser.newPage();
  // Third-party fonts must not decide how long these tests take.
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  await page.goto(`${app.adminUrl}/${hash}`);
  await page.waitForSelector('main');
  return page;
}
// Keeps traffic flowing to a slug for as long as `work` runs.
async function underTraffic(slug, work) {
  let running = true;
  const traffic = (async () => { while (running) { await send(slug, { type: 'tick' }); await new Promise((r) => setTimeout(r, 25)); } })();
  try { return await work(); } finally { running = false; await traffic; }
}
async function types(page, locator, value) {
  await locator.click();
  await page.keyboard.type(value, { delay: 12 });
  assert.equal(await locator.inputValue(), value);
}

test('new realtime mock forms accept continuous typing', options, async (t) => {
  for (const protocol of ['WebSocket', 'Socket.IO', 'GraphQL']) {
    const page = await open(t, '#/new-mock-protocol');
    await page.locator('main button', { hasText: protocol }).first().click();
    await types(page, page.getByPlaceholder(protocol === 'GraphQL' ? 'e.g. Orders graph' : 'e.g. Order events'), 'Order events stream');
    await types(page, page.getByPlaceholder('orders', { exact: true }), `s-${protocol.toLowerCase().replace(/\W/g, '')}`);
    assert.match(await page.locator('main').innerText(), /\/s-/);
  }
});

test('forward target saves once, whole and validated', options, async (t) => {
  const ep = await webhook('fwd');
  const page = await open(t, `#/settings?ep=${ep.id}&tab=rules`);
  const field = page.getByPlaceholder('http://localhost:3000/webhook');
  const patches = [];
  page.on('request', (request) => { if (request.method() === 'PATCH') patches.push(request.postData()); });
  await underTraffic('fwd', async () => {
    await types(page, field, 'localhost/hook');
    await page.waitForTimeout(150);
    assert.deepEqual(patches, [], 'nothing is saved while typing');
  });
  await field.press('Enter');
  await page.getByText('Enter a full URL').waitFor();
  assert.deepEqual(patches, []);
  await field.fill('http://127.0.0.1:9/hook');
  await field.press('Enter');
  await page.getByText('Saved', { exact: true }).waitFor();
  assert.equal(patches.length, 1);
  assert.equal((await api(app, 'GET', `/endpoints/${ep.id}`)).json.forwardTarget, 'http://127.0.0.1:9/hook');
  await page.reload();
  await page.waitForSelector('main');
  assert.equal(await field.inputValue(), 'http://127.0.0.1:9/hook');
});

test('feed search and method filters keep the field focused under traffic', options, async (t) => {
  const ep = await webhook('search');
  await send('search', { type: 'needle.found' });
  const page = await open(t, `#/inspector?ep=${ep.id}`);
  const field = page.getByPlaceholder(/Filter by header/);
  await underTraffic('search', async () => {
    await field.click();
    await page.keyboard.type('needle', { delay: 120 });
    assert.equal(await field.inputValue(), 'needle');
  });
  await page.waitForFunction(() => document.getElementById('feed-scroll').children.length === 1);
  assert.match(await page.locator('#feed-scroll').innerText(), /needle\.found/);
});

test('typing survives live requests in modals, scenarios and settings', options, async (t) => {
  const hook = await webhook('typing');
  const mock = await create({ type: 'mock', name: 'Typing mock', slug: 'typing-mock', method: 'POST', path: '/', body: '{}', status: 200 });
  const inspector = await open(t, `#/inspector?ep=${hook.id}`);
  await inspector.getByTitle('More actions').click();
  await inspector.getByText('Edit details').click();
  const name = inspector.getByPlaceholder('e.g. Stripe Webhooks');
  await name.fill('');
  await underTraffic('typing', () => types(inspector, name, 'Renamed while busy'));

  const scenarios = await open(t, `#/mock?ep=${mock.id}&tab=config`);
  await scenarios.getByText('Add scenario').click();
  const editor = scenarios.locator('sd-json-editor textarea').last();
  await editor.fill('');
  await underTraffic('typing-mock', () => types(scenarios, editor, '{"slow":true,"n":1.50}'));

  await api(app, 'PATCH', `/endpoints/${hook.id}`, { auth: { ...hook.config.auth, enabled: true, method: 'bearer', token: 'initial' } });
  const settings = await open(t, `#/settings?ep=${hook.id}&tab=auth`);
  const secret = settings.locator('main input').first();
  await secret.fill('');
  await underTraffic('typing', () => types(settings, secret, 'token-1234567890'));
  await settings.waitForTimeout(500);
  assert.equal((await api(app, 'GET', `/endpoints/${hook.id}/secrets`)).json.auth.token, 'token-1234567890');
});

test('script and schema drafts survive live realtime traffic', options, async (t) => {
  const ws = await create({ type: 'mock', protocol: 'websocket', name: 'Chat', slug: 'chat' });
  const script = (await api(app, 'POST', `/endpoints/${ws.id}/realtime-scripts`, { name: 'Greeting', connectActions: [] })).json;
  await api(app, 'POST', `/realtime-scripts/${script.id}/steps`, { match: { kind: 'message', text: 'hi' }, actions: [] });
  const page = await open(t, `#/realtime?ep=${ws.id}&tab=script`);
  const name = page.getByPlaceholder('Conversation name');
  await name.fill('');
  const connect = async () => {
    const socket = new WebSocket(`${app.ingestUrl.replace('http', 'ws')}/chat`);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    socket.close();
  };
  const typing = types(page, name, 'My unsaved script name');
  for (let i = 0; i < 6; i++) await connect();
  await typing;
  await page.waitForTimeout(300);
  assert.equal(await name.inputValue(), 'My unsaved script name');
  // Saving one card must not discard an edit in another one.
  const expected = page.locator('sd-json-editor textarea').first();
  await expected.fill('hello there');
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await page.getByText('Script saved').waitFor();
  assert.equal(await expected.inputValue(), 'hello there');
  assert.equal((await api(app, 'GET', `/endpoints/${ws.id}/realtime-scripts`)).json[0].name, 'My unsaved script name');
});

test('going back always lands on the feed of the same endpoint', options, async (t) => {
  const first = await webhook('back-one');
  const second = await webhook('back-two');
  await send('back-one', { type: 'only.one' });
  await send('back-two', { type: 'only.two' });
  const page = await open(t, `#/inspector?ep=${first.id}`);
  await page.getByText('only.one').first().waitFor();
  const request = (await api(app, 'GET', `/endpoints/${second.id}/requests`)).json;
  const id = (Array.isArray(request) ? request : request.items)[0].id;
  await page.evaluate((hash) => { location.hash = hash; }, `#/request?ep=${second.id}&req=${id}&tab=body`);
  await page.getByText('Back to live feed').click();
  await page.locator('#feed-scroll').getByText('only.two').waitFor();
  assert.equal(await page.locator('#feed-scroll').getByText('only.one').count(), 0);

  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.locator('main').getByText('only.one').first().click();
  await page.getByText('Back to dashboard').click();
  await page.waitForFunction(() => location.hash === '#/dashboard');
});

test('payloads and mock bodies are shown and saved exactly as written', options, async (t) => {
  const ep = await webhook('exact');
  const body = '{"id":1234567890123456789,"amount":10.00,"a":1,"a":2,"10":"x","2":"{{now}}"}';
  await send('exact', body);
  const page = await open(t, `#/inspector?ep=${ep.id}`);
  assert.equal((await page.locator('main pre').innerText()).replace(/\s/g, ''), body);

  const mock = await create({ type: 'mock', name: 'Exact', slug: 'exact-mock', method: 'POST', path: '/', body, status: 200 });
  const config = await open(t, `#/mock?ep=${mock.id}&tab=config`);
  await config.locator('main button:has(path[d^="M12 20h9"])').first().click();
  await config.locator('sd-json-editor textarea').first().click();
  await config.getByRole('button', { name: /^Save/ }).first().click();
  await config.waitForFunction(() => !document.querySelector('sd-json-editor'));
  assert.equal((await api(app, 'GET', `/endpoints/${mock.id}`)).json.scenarios[0].body, body);
});

test('hostile payloads neither blank nor freeze the screen', options, async (t) => {
  const payloads = {
    nested: '['.repeat(5000) + ']'.repeat(5000),
    template: `{"a":"{{${' '.repeat(20_000)}"}`,
    xml: `<a${' '.repeat(20_000)}`,
    tags: '<a "'.repeat(5000),
    large: `[${'{"k":"value"},'.repeat(40_000)}1]`,
  };
  await Promise.all(Object.entries(payloads).map(async ([slug, body]) => {
    const ep = await webhook(`bad-${slug}`);
    await send(`bad-${slug}`, body, { 'content-type': 'text/plain' });
    const started = performance.now();
    const page = await open(t, `#/inspector?ep=${ep.id}`);
    await page.locator('main pre').waitFor();
    assert.ok(performance.now() - started < 8000, `${slug} took ${Math.round(performance.now() - started)} ms`);
    // A live event on the same screen has to stay cheap as well.
    await send(`bad-${slug}`, { type: 'after' });
    await page.locator('#feed-scroll').getByText('after', { exact: true }).waitFor({ timeout: 5000 });
  }));
});

test('a broken record shows an error card, not a blank page', options, async (t) => {
  const ep = await webhook('broken');
  const page = await open(t);
  await page.route(`**/__sd/api/endpoints/${ep.id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), urls: null } });
  });
  await page.evaluate((hash) => { location.hash = hash; }, `#/inspector?ep=${ep.id}`);
  await page.getByText('This screen could not be displayed').waitFor();
  await page.getByText('Go to dashboard').click();
  await page.waitForFunction(() => location.hash === '#/dashboard');
});
