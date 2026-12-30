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

async function open(t, hash = '', { width = 1440, height = 900, ...context } = {}) {
  const session = await browser.newContext({ locale: 'en-US', viewport: { width, height }, ...context });
  const page = await session.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => { if (!request.url().startsWith(app.adminUrl) && /^http/.test(request.url())) errors.push(`outside request: ${request.url()}`); });
  t.after(async () => { await session.close(); assert.deepEqual(errors, []); });
  await page.goto(`${app.adminUrl}/${hash}`);
  await page.waitForSelector('#main');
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
const requestsOf = async (ep) => (await api(app, 'GET', `/endpoints/${ep.id}/requests/page`)).json.items;
const row = (page, text) => page.locator('#feed [role=option]').filter({ hasText: text });

test('new mock forms accept continuous typing and create the mock', options, async (t) => {
  for (const protocol of ['WebSocket', 'Socket.IO', 'GraphQL']) {
    const page = await open(t, '#/new/mock');
    await page.getByRole('radio', { name: protocol }).click();
    await types(page, page.getByLabel('Name'), `Events ${protocol}`);
    const slug = `s-${protocol.toLowerCase().replace(/\W/g, '')}`;
    await page.getByLabel('Address').fill('');
    await types(page, page.getByLabel('Address'), slug);
    await page.getByLabel('Name').press('Enter');
    await page.getByRole('heading', { name: `Events ${protocol}` }).waitFor();
    assert.match(page.url(), /\/endpoints\/.+\/overview/);
  }
});

test('a rejected form names the field and focuses it', options, async (t) => {
  const page = await open(t, '#/new/webhook');
  await page.getByRole('button', { name: 'Create webhook' }).click();
  await page.locator('[role=alert]').first().waitFor();
  await page.waitForFunction(() => document.activeElement.id === 'f-name');
  await page.getByLabel('Name').fill('Now named');
  assert.equal(await page.locator('main [role=alert]').count(), 0);
});

test('forward target saves once, whole and validated', options, async (t) => {
  const ep = await webhook('fwd');
  const page = await open(t, `#/endpoints/${ep.id}/behavior`);
  const field = page.getByLabel('Forward to');
  const patches = [];
  page.on('request', (request) => { if (request.method() === 'PATCH') patches.push(request.postData()); });
  await underTraffic('fwd', async () => {
    await types(page, field, 'localhost/hook');
    await page.waitForTimeout(150);
    assert.deepEqual(patches, [], 'nothing is saved while typing');
  });
  await field.press('Enter');
  await page.getByText('Enter a full URL').first().waitFor();
  assert.equal(await field.inputValue(), 'localhost/hook');
  await field.fill('http://127.0.0.1:9/hook');
  await field.press('Enter');
  await page.getByText(/^Saved at/).waitFor();
  assert.equal(patches.length, 2);
  assert.equal((await api(app, 'GET', `/endpoints/${ep.id}`)).json.forwardTarget, 'http://127.0.0.1:9/hook');
  await page.reload();
  assert.equal(await field.inputValue(), 'http://127.0.0.1:9/hook');
});

test('feed search keeps the field focused under traffic and lives in the address', options, async (t) => {
  const ep = await webhook('search');
  await send('search', { type: 'needle.found' });
  const page = await open(t, `#/endpoints/${ep.id}`);
  const field = page.getByLabel('Search requests');
  await underTraffic('search', async () => {
    await field.click();
    await page.keyboard.type('needle', { delay: 120 });
    assert.equal(await field.inputValue(), 'needle');
  });
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length === 1);
  assert.match(await page.locator('#feed').innerText(), /needle\.found/);
  assert.match(page.url(), /search=needle/);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length === 1);
  await page.getByLabel('Search requests').fill('zzz');
  await page.getByText('No request matches these filters').waitFor();
});

test('typing survives live requests in dialogs, responses and settings', options, async (t) => {
  const hook = await webhook('typing');
  const mock = await create({ type: 'mock', name: 'Typing mock', slug: 'typing-mock', method: 'POST', path: '/', body: '{}', status: 200 });
  const feed = await open(t, `#/endpoints/${hook.id}`);
  await feed.getByRole('button', { name: /^More actions for/ }).click();
  await feed.getByRole('menuitem', { name: 'Edit name and address' }).click();
  const name = feed.getByRole('dialog').getByLabel('Name');
  await name.fill('');
  await underTraffic('typing', () => types(feed, name, 'Renamed while busy'));
  await feed.keyboard.press('Escape');
  await feed.getByText('Discard your changes?').waitFor();

  const responses = await open(t, `#/endpoints/${mock.id}/behavior`);
  const editor = responses.locator('sd-json-editor textarea').first();
  await editor.fill('');
  await underTraffic('typing-mock', () => types(responses, editor, '{"slow":true,"n":1.50}'));

  await api(app, 'PATCH', `/endpoints/${hook.id}`, { auth: { ...hook.config.auth, enabled: true, method: 'bearer', token: 'initial' } });
  const settings = await open(t, `#/endpoints/${hook.id}/settings`);
  const secret = settings.getByLabel('Token');
  assert.match(await secret.inputValue(), /^•+$/);
  await settings.getByRole('button', { name: 'Show value' }).first().click();
  await settings.waitForFunction(() => document.getElementById('auth.token').value === 'initial');
  await secret.fill('');
  await underTraffic('typing', () => types(settings, secret, 'token-1234567890'));
  await secret.press('Enter');
  await settings.getByText(/^Saved at/).waitFor();
  assert.equal((await api(app, 'GET', `/endpoints/${hook.id}/secrets`)).json.auth.token, 'token-1234567890');
});

test('script drafts survive live traffic and saving one card keeps the others', options, async (t) => {
  const ws = await create({ type: 'mock', protocol: 'websocket', name: 'Chat', slug: 'chat' });
  const script = (await api(app, 'POST', `/endpoints/${ws.id}/realtime-scripts`, { name: 'Greeting', connectActions: [] })).json;
  await api(app, 'POST', `/realtime-scripts/${script.id}/steps`, { match: { kind: 'message', text: 'hi' }, actions: [] });
  const page = await open(t, `#/endpoints/${ws.id}/behavior`);
  const name = page.getByLabel('Name of the conversation');
  await name.fill('');
  const connect = async () => {
    const socket = new WebSocket(`${app.ingestUrl.replace('http', 'ws')}/chat`);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    socket.close();
  };
  const typing = types(page, name, 'My unsaved script name');
  for (let i = 0; i < 6; i++) await connect();
  await typing;
  const expected = page.getByLabel('Expected message');
  await expected.fill('hello there');
  await name.press('Enter');
  await page.getByText(/^Saved at/).waitFor();
  assert.equal(await expected.inputValue(), 'hello there');
  assert.equal((await api(app, 'GET', `/endpoints/${ws.id}/realtime-scripts`)).json[0].name, 'My unsaved script name');
  // Leaving with an unsaved card asks first.
  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.getByText('Leave without saving?').waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await expected.inputValue(), 'hello there');
});

test('a change made elsewhere never overwrites a draft', options, async (t) => {
  const ep = await create({ type: 'mock', name: 'Shared', slug: 'shared', method: 'GET', path: '/a', status: 200, body: '{}' });
  const page = await open(t, `#/endpoints/${ep.id}/behavior`);
  const path = page.locator('#ad-path');
  await path.fill('/mine');
  await api(app, 'PATCH', `/endpoints/${ep.id}`, { path: '/theirs' });
  await page.getByRole('button', { name: 'Load the new version' }).waitFor();
  assert.equal(await path.inputValue(), '/mine');
  await page.getByRole('button', { name: 'Load the new version' }).click();
  await page.waitForFunction(() => document.getElementById('ad-path').value === '/theirs');
  await api(app, 'PATCH', `/endpoints/${ep.id}`, { path: '/again', name: 'Renamed outside' });
  await page.getByRole('heading', { name: 'Renamed outside' }).waitFor();
  assert.equal(await path.inputValue(), '/again');
});

test('going back always lands on the feed of the same endpoint', options, async (t) => {
  const first = await webhook('back-one');
  const second = await webhook('back-two');
  await send('back-one', { type: 'only.one' });
  await send('back-two', { type: 'only.two' });
  const page = await open(t, `#/endpoints/${first.id}`);
  await row(page, 'only.one').waitFor();
  const [{ id }] = await requestsOf(second);
  // The address used by earlier versions.
  await page.evaluate((hash) => { location.hash = hash; }, `#/request?ep=${second.id}&req=${id}&tab=body`);
  await page.getByRole('link', { name: 'Back to traffic' }).click();
  await row(page, 'only.two').waitFor();
  assert.equal(await row(page, 'only.one').count(), 0);

  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.locator('main').getByText('only.one').first().click();
  await page.getByRole('link', { name: 'Back to dashboard' }).click();
  await page.waitForFunction(() => location.hash.endsWith('/dashboard'));
});

test('payloads and mock bodies are shown and saved exactly as written', options, async (t) => {
  const ep = await webhook('exact');
  const body = '{"id":1234567890123456789,"amount":10.00,"a":1,"a":2,"10":"x","2":"{{now}}"}';
  await send('exact', body);
  const page = await open(t, `#/endpoints/${ep.id}`);
  assert.equal((await page.locator('.preview pre').innerText()).replace(/\s/g, ''), body);

  const mock = await create({ type: 'mock', name: 'Exact', slug: 'exact-mock', method: 'POST', path: '/', body, status: 200 });
  const config = await open(t, `#/endpoints/${mock.id}/behavior`);
  await config.locator('#sc-status').fill('201');
  await config.locator('#sc-status').press('Enter');
  await config.getByText(/^Saved at/).waitFor();
  const [scenario] = (await api(app, 'GET', `/endpoints/${mock.id}`)).json.scenarios;
  assert.equal(scenario.body, body);
  assert.equal(scenario.status, 201);
});

test('hostile payloads neither blank nor freeze the screen', options, async (t) => {
  const payloads = {
    nested: '['.repeat(5000) + ']'.repeat(5000),
    template: `{"a":"{{${' '.repeat(20_000)}"}`,
    xml: `<a${' '.repeat(20_000)}`,
    tags: '<a "'.repeat(5000),
    html: '<img src=x onerror="document.title=1"><script>window.pwned=1</script>',
    large: `[${'{"k":"value"},'.repeat(40_000)}1]`,
  };
  await Promise.all(Object.entries(payloads).map(async ([slug, body]) => {
    const ep = await webhook(`bad-${slug}`);
    await send(`bad-${slug}`, body, { 'content-type': 'text/plain' });
    const started = performance.now();
    const page = await open(t, `#/endpoints/${ep.id}`);
    await page.locator('.preview pre').waitFor();
    assert.ok(performance.now() - started < 8000, `${slug} took ${Math.round(performance.now() - started)} ms`);
    // A live event on the same screen has to stay cheap as well.
    await send(`bad-${slug}`, { type: 'after' });
    await row(page, 'after').waitFor({ timeout: 5000 });
    assert.equal(await page.evaluate(() => window.pwned), undefined);
  }));
});

test('a broken record shows an error card, not a blank page', options, async (t) => {
  const ep = await webhook('broken');
  const page = await open(t);
  await page.route(`**/__sd/api/v1/endpoints/${ep.id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), urls: null } });
  });
  await page.evaluate((hash) => { location.hash = hash; }, `#/endpoints/${ep.id}`);
  await page.getByText('This screen could not be displayed').waitFor();
  await page.getByRole('link', { name: 'Go to dashboard' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
});

test('missing endpoints say so, and links switch to the right workspace', options, async (t) => {
  const other = (await api(app, 'POST', '/workspaces', { name: 'Elsewhere', activate: false })).json;
  const ep = await create({ type: 'inspector', name: 'Far away', slug: 'far', workspaceId: other.id });
  const page = await open(t, '#/endpoints/ep-does-not-exist');
  await page.getByText('This endpoint no longer exists').waitFor();
  await page.evaluate((hash) => { location.hash = hash; }, `#/endpoints/${ep.id}`);
  await page.getByText('Switched to the workspace Elsewhere.').waitFor();
  assert.ok(page.url().includes(`/w/${other.id}/`));
  await page.goto(`${app.adminUrl}/#/w/${other.id}/webhooks`);
  await page.reload();
  await page.getByRole('link', { name: 'Far away' }).waitFor();
});

test('the whole path from creating to comparing works with the keyboard alone', options, async (t) => {
  const page = await open(t);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('new webhook');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.id === 'f-name');
  await page.keyboard.type('Keyboard only');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Keyboard only' }).waitFor();
  for (const type of ['first', 'second', 'third']) await send('keyboard-only', { type });
  await page.keyboard.press('Control+k');
  await page.keyboard.type('keyboard only');
  await page.keyboard.press('Enter');
  await row(page, 'third').waitFor();
  await page.waitForFunction(() => document.querySelector('#feed [aria-selected=true]'));
  await page.keyboard.press('x');
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('#feed [aria-selected=true]').innerText.includes('second'));
  await page.keyboard.press('x');
  await page.keyboard.press('k');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'third', level: 1 }).waitFor();
  // Dialogs close with Escape and give the focus back.
  const menu = page.getByRole('button', { name: 'More actions', exact: true });
  await menu.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.getByText('Delete this request?').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog') && document.activeElement.getAttribute('aria-label') === 'More actions');
  await page.keyboard.press('?');
  await page.getByRole('dialog', { name: 'Shortcuts' }).waitFor();
});

test('small deletions can be undone, large ones are counted and confirmed', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'Undo', slug: 'undo', method: 'GET', path: '/', scenarios: [{ name: 'One' }, { name: 'Two' }] });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  await page.getByRole('button', { name: 'Two', exact: false }).first().click();
  await page.getByRole('button', { name: 'Delete response' }).click();
  await page.getByText('Response “Two” deleted').waitFor();
  assert.equal(await page.locator('.list-row', { hasText: 'Two' }).count(), 0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.locator('.list-row', { hasText: 'Two' }).waitFor();
  assert.equal((await api(app, 'GET', `/endpoints/${mock.id}`)).json.scenarios.length, 2);

  const hook = await webhook('clear');
  for (let i = 0; i < 3; i++) await send('clear', { type: 'x' });
  const feed = await open(t, `#/endpoints/${hook.id}`);
  await feed.getByRole('button', { name: /^More actions for/ }).click();
  await feed.getByRole('menuitem', { name: 'Clear history…' }).click();
  await feed.getByRole('button', { name: 'Delete 3 requests' }).click();
  await feed.getByText('Waiting for the first request').waitFor();
  assert.equal((await requestsOf(hook)).length, 0);
});

test('a burst of 500 requests keeps the page quick and the list bounded', options, async (t) => {
  const ep = await webhook('burst');
  await send('burst', { type: 'before' });
  const page = await open(t, `#/endpoints/${ep.id}`);
  await row(page, 'before').waitFor();
  await page.evaluate(() => { window.worst = 0; new PerformanceObserver((list) => { for (const entry of list.getEntries()) window.worst = Math.max(window.worst, entry.duration); }).observe({ entryTypes: ['longtask'] }); });
  for (let i = 0; i < 10; i++) await Promise.all(Array.from({ length: 50 }, (_, n) => send('burst', { type: 'burst', n: i * 50 + n })));
  await page.getByText(/of 501$/).waitFor({ timeout: 15_000 });
  const rows = await page.locator('#feed [role=option]').count();
  assert.ok(rows <= 300, `${rows} rows`);
  assert.ok(await page.evaluate(() => window.worst) < 1500, 'the page never freezes');
  // While paused, or scrolled down, nothing moves; the news are counted.
  await page.getByRole('button', { name: 'Pause' }).click();
  await send('burst', { type: 'while.paused' });
  await page.getByRole('button', { name: '1 new request' }).waitFor();
  assert.equal(await row(page, 'while.paused').count(), 0);
  await page.getByRole('button', { name: '1 new request' }).click();
  await row(page, 'while.paused').waitFor();
  await page.getByRole('button', { name: 'Load older requests' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length === 100);
});

test('losing the server is shown, and what was missed arrives afterwards', options, async (t) => {
  // An app of its own: this test stops it.
  const own = await bootTestApp();
  t.after(() => own.close().catch(() => {}));
  const ep = (await api(own, 'POST', '/endpoints', { type: 'inspector', name: 'Offline', slug: 'offline', forwardTarget: 'http://127.0.0.1:9/' })).json;
  const session = await browser.newContext({ locale: 'en-US' });
  t.after(() => session.close());
  const page = await session.newPage();
  // Requests go through a switch, so that the connection can be cut.
  let down = false;
  const { createServer, request } = await import('node:http');
  const sockets = new Set();
  const front = createServer((req, res) => {
    const target = new URL(own.adminUrl);
    const up = request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: { ...req.headers, host: target.host, ...(req.headers.origin ? { origin: own.adminUrl } : {}) } }, (answer) => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
    up.on('error', () => res.destroy());
    res.on('close', () => up.destroy());
    req.pipe(up);
  });
  front.on('connection', (socket) => { if (down) socket.destroy(); else { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); } });
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  t.after(() => { front.close(); for (const socket of sockets) socket.destroy(); });
  await page.goto(`http://127.0.0.1:${front.address().port}/#/endpoints/${ep.id}/behavior`);
  await page.getByLabel('Forward to').waitFor();
  down = true;
  for (const socket of sockets) socket.destroy();
  await page.getByText('No connection to Sidedoor. Trying again').waitFor();
  await page.getByLabel('Forward to').fill('http://127.0.0.1:9/typed-offline');
  await page.getByLabel('Forward to').press('Enter');
  await page.getByText(/Not saved\./).waitFor();
  assert.equal(await page.getByLabel('Forward to').inputValue(), 'http://127.0.0.1:9/typed-offline');
  await fetch(`${own.ingestUrl}/offline`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"missed.event"}' });
  down = false;
  await page.getByText('No connection to Sidedoor. Trying again').waitFor({ state: 'detached', timeout: 10_000 });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText(/^Saved at/).waitFor();
  await page.getByRole('link', { name: 'Traffic', exact: true }).click();
  await row(page, 'missed.event').waitFor();
});

test('tabs share one event stream', options, async (t) => {
  const ep = await webhook('tabs');
  const first = await open(t, `#/endpoints/${ep.id}`);
  const streams = [];
  const others = await Promise.all(Array.from({ length: 7 }, () => first.context().newPage()));
  for (const page of others) page.on('request', (request) => { if (request.url().endsWith('/events')) streams.push(request.url()); });
  await Promise.all(others.map(async (page) => { await page.goto(`${app.adminUrl}/#/endpoints/${ep.id}`); await page.waitForSelector('#feed'); }));
  await send('tabs', { type: 'to.everyone' });
  await Promise.all([first, ...others].map((page) => row(page, 'to.everyone').waitFor()));
  assert.deepEqual(streams, []);
  // Another tab takes over when the one reading the stream closes.
  await first.close();
  await others[0].waitForTimeout(300);
  await send('tabs', { type: 'after.leader' });
  await Promise.all(others.map((page) => row(page, 'after.leader').waitFor()));
  assert.equal(streams.length, 1);
});

test('an admin token is asked for once and used everywhere', options, async (t) => {
  const own = await bootTestApp({ adminToken: 'let-me-in-please' });
  t.after(() => own.close());
  const session = await browser.newContext({ locale: 'en-US' });
  t.after(() => session.close());
  const page = await session.newPage();
  await page.goto(own.adminUrl);
  await page.getByLabel('Admin token').fill('wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByText('This token was not accepted.').waitFor();
  await page.getByLabel('Admin token').fill('let-me-in-please');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.topbar .dot.success'));
  await page.reload();
  await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
});

test('publishing lists what is unprotected before it happens', options, async (t) => {
  await webhook('unprotected');
  const page = await open(t, '#/public-access');
  await page.getByRole('button', { name: 'Turn on…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Hook unprotected').waitFor();
  assert.equal(app.store.getFunnel().active || 0, 0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(app.store.getFunnel().active || 0, 0);
});

test('an agent can be connected, decided on and stopped', options, async (t) => {
  const page = await open(t, '#/agents/connect');
  await page.getByRole('button', { name: 'Another MCP client' }).click();
  await page.getByRole('radio', { name: /^Read only/ }).click();
  await page.getByLabel('Name').fill('Test agent');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText(/^sdmcp_/).waitFor();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('heading', { name: 'Test agent' }).waitFor();
  const [agent] = (await api(app, 'GET', '/agents')).json.agents.filter((item) => item.name === 'Test agent');
  assert.equal(agent.preset, 'read');
  // Another program asks to be let in while the page is open.
  await api(app, 'POST', '/pairing', { name: 'Newcomer', client: 'cursor' });
  await page.waitForFunction(() => /^\(\d+\)/.test(document.title));
  const card = page.locator('section', { has: page.getByRole('heading', { name: 'Newcomer' }) });
  await card.getByRole('button', { name: 'The code matches, accept' }).click();
  await card.getByText('Active', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Stop agents' }).click();
  await page.getByText('Agents are stopped.').waitFor();
  assert.equal((await api(app, 'GET', '/agents')).json.stopped, true);
  await page.getByRole('button', { name: 'Let agents work again' }).click();
  await page.getByRole('button', { name: 'Stop agents' }).waitFor();
});

const field = (page, label) => page.getByLabel(label, { exact: true });

test('a mock grows routes, conditions, failures and memory in the browser', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'Many routes', slug: 'many', method: 'GET', path: '/', body: '{"total":{{state.total | default 0}}}' });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  await page.getByRole('button', { name: 'Add route' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'POST', exact: true }).click();
  await field(dialog, 'Path').fill('/');
  await dialog.getByRole('button', { name: 'Add route' }).click();
  await dialog.getByText(/already answered|Already in use/).first().waitFor();
  await field(dialog, 'Path').fill('/orders/:id');
  await dialog.getByRole('button', { name: 'Add route' }).click();
  await page.getByRole('heading', { name: 'GET, POST /orders/:id' }).waitFor();
  assert.match(page.url(), /route=rt-/);
  // A value to remember and a failure.
  await page.getByText('Failures, streaming and memory').click();
  await page.getByRole('button', { name: 'Add value' }).click();
  await page.locator('#ac-0-key').fill('total');
  await page.locator('#ac-0-value').fill('7');
  await page.locator('#sc-status').fill('201');
  await page.locator('#sc-status').press('Enter');
  await page.getByText(/^Saved at/).first().waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/many/orders/1`)).status, 201);
  assert.deepEqual(await (await fetch(`${app.ingestUrl}/many`)).json(), { total: 7 });
  await page.getByRole('button', { name: 'Remembered values' }).click();
  await page.waitForFunction(() => /"total": 7/.test((document.querySelector('dialog textarea') || {}).value));
  await page.keyboard.press('Escape');
  // A second response, chosen by two conditions.
  await page.getByRole('button', { name: 'Add response' }).click();
  await page.getByRole('heading', { name: 'Response 2' }).waitFor();
  await page.locator('#sc-status').fill('404');
  await page.locator('#sc-status').press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.list-row .mono')].some((el) => el.textContent === '404'));
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByRole('button', { name: 'Add condition' }).click();
  const rule = page.locator('form', { has: page.getByRole('heading', { name: 'Rule 1' }) });
  await rule.getByRole('combobox', { name: 'What to look at' }).first().selectOption('params');
  await rule.getByLabel('Name').nth(0).fill('id');
  await rule.getByLabel('Value').nth(0).fill('9');
  await rule.getByLabel('Name').nth(1).fill('x-lost');
  await rule.getByRole('combobox', { name: 'Comparison' }).nth(1).selectOption('exists');
  await rule.getByRole('switch').click();
  await rule.getByRole('button', { name: 'Save changes' }).click();
  await rule.getByText(/^Saved at/).waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/many/orders/9`)).status, 201);
  assert.equal((await fetch(`${app.ingestUrl}/many/orders/9`, { headers: { 'x-lost': '1' } })).status, 404);
  await page.getByRole('button', { name: 'More for this mock' }).click();
  await page.getByRole('menuitem', { name: 'Make the next call fail' }).click();
  await page.getByText('The next call fails').waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/many`)).status, 500);
  // The first route keeps its own settings.
  await page.locator('.route-list button').first().click();
  await page.getByRole('heading', { name: 'GET /', exact: true }).waitFor();
  await field(page, 'Path').fill('/start');
  await field(page, 'Path').press('Enter');
  await page.getByRole('heading', { name: 'GET /start' }).waitFor();
  await page.locator('.route-list button').nth(1).click();
  await page.getByRole('button', { name: 'Delete route' }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.route-list button').length === 2);
});

test('an API description becomes a mock, and packs are one click away', options, async (t) => {
  const page = await open(t, '#/new/mock');
  await page.getByRole('link', { name: 'From a description' }).click();
  await field(page, 'Paste OpenAPI, Postman, HAR or a curl command').fill('{"a":1}');
  await page.getByRole('button', { name: 'Read', exact: true }).click();
  await page.locator('[role=alert]').first().waitFor();
  const spec = JSON.stringify({ openapi: '3.0.0', info: { title: 'Library' }, paths: { '/books': { get: { responses: { 200: { description: 'ok' } } }, post: { responses: { 201: { description: 'made' } } } }, '/books/{id}': { get: { responses: { 200: { description: 'ok' } } } } } });
  await page.locator('input[type=file]').setInputFiles({ name: 'library.json', mimeType: 'application/json', buffer: Buffer.from(spec) });
  await page.getByText('OpenAPI: 3 routes').waitFor();
  assert.equal(await field(page, 'Name').inputValue(), 'Library');
  await page.getByRole('checkbox', { name: /POST/ }).uncheck();
  await page.getByRole('button', { name: 'Create mock' }).click();
  await page.getByRole('heading', { name: '2 routes' }).waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/library/books/1`)).status, 200);
  assert.equal((await fetch(`${app.ingestUrl}/library/books`, { method: 'POST' })).status, 405);

  await page.goto(`${app.adminUrl}/#/new/pack`);
  await page.getByRole('button', { name: 'Add Unreliable API' }).click();
  await page.getByRole('heading', { name: 'Unreliable API', level: 1 }).waitFor();
  await page.goto(`${app.adminUrl}/#/new/pack`);
  await page.getByRole('button', { name: 'Add Unreliable API' }).click();
  await page.getByText(/Already in use: flaky/).waitFor();
});

test('events are sent as the provider would, once or as on a bad day', options, async (t) => {
  const hook = await create({ type: 'inspector', name: 'Shop hook', slug: 'shop-hook', validate: true, provider: 'stripe', hmacSecret: 'whsec_test' });
  const page = await open(t, `#/endpoints/${hook.id}`);
  await page.getByRole('button', { name: 'Send an event' }).click();
  const dialog = page.getByRole('dialog');
  await page.waitForFunction(() => document.getElementById('se-provider') && document.getElementById('se-provider').value === 'stripe');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await dialog.getByText('Valid signature').waitFor();
  await dialog.getByText('Many, as on a bad day').click();
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await dialog.getByText(/5 of 5 events were accepted/).waitFor();
  await dialog.getByText('Every wrong signature was refused').waitFor();
  await dialog.getByText('One event', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Open the request' }).click();
  await page.getByRole('heading', { name: 'payment_intent.succeeded', level: 1 }).waitFor();
});

test('a webhook answers as chosen and checks what it receives', options, async (t) => {
  const hook = await webhook('answers');
  const page = await open(t, `#/endpoints/${hook.id}/behavior`);
  await page.getByRole('switch', { name: 'Choose the answer' }).click();
  await page.locator('#an-status').fill('202');
  await page.locator('#an-handshake').selectOption('meta');
  await page.locator('#an-token').fill('tk');
  await page.locator('#an-token').press('Enter');
  await page.getByText(/^Saved at/).first().waitFor();
  assert.equal((await send('answers', { id: 'x' })).status, 202);
  assert.equal(await (await fetch(`${app.ingestUrl}/answers?hub.mode=subscribe&hub.challenge=42&hub.verify_token=tk`)).text(), '42');
  await page.getByRole('switch', { name: 'Check the body against a schema' }).click();
  await page.getByRole('switch', { name: 'Refuse what does not fit' }).click();
  await page.locator('.savebar button:enabled').first().click();
  await page.waitForFunction(() => [...document.querySelectorAll('.savebar')].length === 2 && ![...document.querySelectorAll('.savebar button')].some((el) => !el.disabled));
  assert.equal((await send('answers', { id: 5 })).status, 422);
  await page.getByRole('link', { name: 'Traffic', exact: true }).click();
  await page.getByText('Refused: the body does not fit the schema').waitFor();
});

test('a real API is recorded into routes', options, async (t) => {
  const { createServer } = await import('node:http');
  const real = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ url: req.url })); });
  await new Promise((resolve) => real.listen(0, '127.0.0.1', resolve));
  t.after(() => { real.closeAllConnections(); real.close(); });
  const mock = await create({ type: 'mock', name: 'Recorder', slug: 'recorder', method: 'GET', path: '/', body: '{}' });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  await field(page, 'Address of the real API').fill(`http://127.0.0.1:${real.address().port}`);
  await page.locator('#rec-mode').selectOption('record');
  await page.locator('#rec-target').press('Enter');
  await page.getByText(/^Saved at/).waitFor();
  assert.deepEqual(await (await fetch(`${app.ingestUrl}/recorder/users`)).json(), { url: '/users' });
  await page.locator('.route-list').getByText('/users').waitFor();
});

test('search reaches request bodies, notes are kept and searches are saved', options, async (t) => {
  const hook = await webhook('notes');
  await send('notes', { type: 'odd.one', order: 'ORD-77812' });
  await send('notes', { type: 'other' });
  const page = await open(t);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('ORD-77812');
  await page.getByRole('option', { name: /odd\.one/ }).click();
  await page.getByRole('heading', { name: 'odd.one', level: 1 }).waitFor();
  await field(page, 'Your note').fill('Refund that arrived twice');
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByText(/^Saved at/).waitFor();
  await page.getByRole('link', { name: 'Back to traffic' }).click();
  await page.locator('.preview').getByText('Refund that arrived twice').waitFor();
  await field(page, 'Search requests').fill('odd');
  await page.getByRole('button', { name: 'Saved searches' }).click();
  await page.getByRole('menuitem', { name: 'Save this search…' }).click();
  await page.locator('#ss-name').fill('The odd ones');
  await page.locator('#ss-name').press('Enter');
  await page.getByRole('button', { name: 'The odd ones' }).waitFor();
  await field(page, 'Search requests').fill('');
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length === 2);
  await page.getByRole('button', { name: 'Saved searches' }).click();
  await page.getByRole('menuitemradio', { name: 'The odd ones' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length === 1);
  assert.equal((await requestsOf(hook)).length, 2);
});

test('a workspace is exported, compared and applied, with its secrets asked for', options, async (t) => {
  const other = (await api(app, 'POST', '/workspaces', { name: 'From file', activate: false })).json;
  const page = await open(t, `#/w/${other.id}/settings`);
  await page.getByText('Apply a file').click();
  const text = field(page, 'Content of sidedoor.yaml');
  await text.fill('nonsense: 1');
  await page.getByRole('button', { name: 'Compare' }).click();
  await page.getByText(/must start with/).waitFor();
  await text.fill('sidedoor: 1\nendpoints:\n  - { slug: filed, name: Filed, type: inspector, auth: { method: bearer, token: "${FILED_TOKEN}" } }\n  - { slug: wrong, type: mock, routes: [{ methods: [GET], path: /, scenarios: [{ name: a, status: 99999 }] }] }\n');
  await page.getByLabel('FILED_TOKEN').fill('from-the-form');
  await page.getByRole('button', { name: 'Compare' }).click();
  await page.getByText('filed, wrong').waitFor();
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByText('Some endpoints were not changed').waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/filed`, { method: 'POST', headers: { authorization: 'Bearer from-the-form' } })).status, 200);
  assert.equal((await fetch(`${app.ingestUrl}/filed`, { method: 'POST' })).status, 401);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  assert.equal(file.suggestedFilename(), 'sidedoor.yaml');
});

test('another tunnel can be chosen, and its problems are explained', { ...options, skip: options.skip || process.platform === 'win32' }, async (t) => {
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'sd-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const working = join(dir, 'cloudflared');
  const broken = join(dir, 'ngrok');
  writeFileSync(working, `#!${process.execPath}\nconsole.error('INF https://e2e-test.trycloudflare.com');setInterval(()=>{},1000);`);
  writeFileSync(broken, '#!/bin/sh\necho "authtoken missing"\nexit 1\n');
  for (const file of [working, broken]) chmodSync(file, 0o755);
  const own = await bootTestApp({ tunnelBinaries: { cloudflare: working, ngrok: broken } });
  t.after(() => own.close());
  await api(own, 'POST', '/endpoints', { type: 'inspector', name: 'Open hook', slug: 'open-hook' });
  const session = await browser.newContext({ locale: 'en-US' });
  t.after(() => session.close());
  const page = await session.newPage();
  await page.goto(`${own.adminUrl}/#/public-access`);
  const publish = async (name) => { await page.getByRole('radio', { name }).click(); await page.getByRole('button', { name: 'Turn on…' }).click(); await page.getByRole('button', { name: /^Publish 1/ }).click(); };
  await publish(/^ngrok/);
  await page.locator('.note.danger').getByText('ngrok needs your account').waitFor();
  await publish(/^Cloudflare/);
  await page.getByText('https://e2e-test.trycloudflare.com').first().waitFor();
  await page.getByRole('button', { name: 'Turn off' }).click();
  await page.getByRole('heading', { name: 'Off' }).waitFor();
});

test('an agent is installed in a client, asks, and is answered on the screen', options, async (t) => {
  const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  // Never the configuration of the person running these tests.
  const home = mkdtempSync(join(tmpdir(), 'sd-home-'));
  const before = { SIDEDOOR_CLIENT_HOME: process.env.SIDEDOOR_CLIENT_HOME, SIDEDOOR_HOME: process.env.SIDEDOOR_HOME };
  Object.assign(process.env, { SIDEDOOR_CLIENT_HOME: home, SIDEDOOR_HOME: home });
  t.after(() => { for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value; rmSync(home, { recursive: true, force: true }); });
  mkdirSync(join(home, '.cursor'));
  const page = await open(t, '#/agents/connect');
  // Every client shows its own logo, whole, on white in both themes.
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0));
    const logos = await page.locator('.choice .logo').evaluateAll((tiles) => tiles.map((tile) => [tile.firstChild.getAttribute('src'), tile.firstChild.alt, getComputedStyle(tile).backgroundColor]));
    const { clients } = (await api(app, 'GET', '/agents/options')).json;
    assert.deepEqual(logos.map(([src]) => src).sort(), clients.map((client) => client.logo).sort());
    assert.ok(logos.every(([, alt, color]) => alt === '' && color === 'rgb(255, 255, 255)'));
  }
  await page.getByRole('button', { name: /^Cursor/ }).click();
  await page.getByRole('radio', { name: /^Always ask/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('This file will be changed').waitFor();
  assert.equal(existsSync(join(home, '.cursor', 'mcp.json')), false, 'nothing is written before the person agrees');
  await page.getByRole('button', { name: 'Install', exact: true }).click();
  await page.getByText('Installed in Cursor').waitFor();
  assert.ok(JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers.sidedoor);

  const { json: { agent } } = await api(app, 'POST', '/agents', { name: 'Asker', client: 'generic', preset: 'ask' });
  const ask = (n) => app.ctx.agents.requestApproval(agent, 'delete_endpoint', { n }, { title: 'Delete Orders', summary: 'Delete Orders <b>and</b> 12 requests', effects: ['Cannot be undone', `note: Use one of: <i>x</i> ${'long '.repeat(400)}end`], destination: null });
  const first = ask(1);
  const second = ask(2);
  // The address an agent shows opens exactly this request.
  await page.evaluate((hash) => { location.hash = hash; }, `#/agents/approvals/${first.id}`);
  await page.getByText('Asker wants to').first().waitFor();
  assert.equal(await page.locator('main b, main i').count(), 0);
  assert.match(await page.locator('main section ul').first().innerText(), /note: Use one of: <i>x<\/i> [^]*end$/);
  await page.getByRole('button', { name: 'Allow this time' }).last().click();
  await page.waitForFunction(() => document.querySelectorAll('main h2').length === 1);
  await page.getByRole('button', { name: 'Refuse' }).click();
  await page.getByText('Nothing is waiting for you').waitFor();
  assert.deepEqual([first, second].map((item) => app.ctx.agents.getApproval(item.id).status).sort(), ['approved', 'denied']);
  await page.evaluate((id) => { location.hash = `#/agents/approvals/${id}`; }, first.id);
  await page.getByText('already decided or has expired').waitFor();
});

test('clearing ended sessions leaves connected clients alone', options, async (t) => {
  const ws = await create({ type: 'mock', protocol: 'websocket', name: 'Clients', slug: 'clients' });
  const connect = async () => { const socket = new WebSocket(`${app.ingestUrl.replace('http', 'ws')}/clients`); await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; }); return socket; };
  const [stays, leaves] = [await connect(), await connect()];
  t.after(() => stays.close());
  leaves.close();
  const page = await open(t, `#/endpoints/${ws.id}/traffic`);
  await page.getByRole('button', { name: 'Clear ended…' }).click();
  await page.getByRole('button', { name: 'Clear 1' }).click();
  await page.waitForFunction(() => document.querySelectorAll('main .list-row').length === 1);
  assert.equal(stays.readyState, WebSocket.OPEN);
  await page.getByRole('button', { name: 'Disconnect all and clear…' }).click();
  await page.getByRole('button', { name: 'Disconnect and clear' }).click();
  await page.getByText('Waiting for the first connection').waitFor();
  await page.waitForTimeout(100);
  assert.notEqual(stays.readyState, WebSocket.OPEN);
});

test('GraphQL calls over HTTP are listed and read as operations', options, async (t) => {
  const graph = await create({ type: 'mock', protocol: 'graphql', name: 'Calls', slug: 'calls', sdl: 'type Query { user(id: ID): String }' });
  await fetch(`${app.ingestUrl}/calls`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query One($id: ID){user(id:$id)}', operationName: 'One', variables: { id: '7' } }) });
  const page = await open(t, `#/endpoints/${graph.id}/traffic`);
  await page.locator('.preview').getByRole('heading', { name: 'One' }).waitFor();
  assert.match(await page.locator('.preview').innerText(), /user[^]*"id": "7"[^]*No fixture matches/);
});

// Every screen, for the checks of layout, names and contrast.
async function everyScreen() {
  const hook = await create({ type: 'inspector', name: 'Screens hook', slug: `screens-${Math.random().toString(36).slice(2, 8)}`, validate: true, provider: 'stripe', hmacSecret: 'x' });
  const mock = await create({ type: 'mock', name: 'Screens mock', slug: `${hook.slug}-mock`, method: 'POST', path: '/v1/a', status: 200, body: '{"id":"{{randomUuid}}","n":1,"b":null,"t":true}' });
  const graph = await create({ type: 'mock', protocol: 'graphql', name: 'Screens graph', slug: `${hook.slug}-graph`, sdl: 'type Query { ok: Boolean }' });
  const chat = await create({ type: 'mock', protocol: 'websocket', name: 'Screens chat', slug: `${hook.slug}-chat` });
  await api(app, 'POST', `/endpoints/${chat.id}/realtime-scripts`, { name: 'S', connectActions: [{ type: 'send', payload: { a: 1 } }] });
  await api(app, 'POST', `/endpoints/${mock.id}/routes`, { methods: ['GET', 'POST', 'DELETE'], path: '/v1/customers/:customer/orders/:order', mode: 'sequence', scenarios: [{ name: 'Slow and broken', status: 503, behavior: { fault: 'close', times: 2, delayMax: 20, stream: [{ data: 'x' }], actions: [{ op: 'set', key: 'a', value: '1' }] } }, { name: 'Fine', status: 200, body: '{}' }] });
  const [route] = (await api(app, 'GET', `/endpoints/${mock.id}`)).json.routes;
  await api(app, 'POST', `/endpoints/${mock.id}/match-rules`, { routeId: route.id, when: 'params', key: 'order', op: 'equals', value: '1', then: route.scenarios[1].id, conditions: { items: [{ when: 'header', key: 'x-a', op: 'exists' }] } });
  for (let i = 0; i < 2; i++) await send(hook.slug, { type: 'a.b', i });
  const [a, b] = await requestsOf(hook);
  const at = (ep, rest) => `#/endpoints/${ep.id}/${rest}`;
  return ['', '#/webhooks', '#/mocks', '#/new/webhook', '#/new/mock', '#/new/import', '#/new/pack', '#/public-access', '#/agents', '#/agents/connect', '#/agents/approvals', '#/settings', at(hook, 'traffic'), at(hook, 'overview'), at(hook, 'behavior'), at(hook, 'settings'), at(hook, `requests/${a.id}`), at(hook, `compare/${a.id}/${b.id}`), at(mock, 'overview'), at(mock, 'behavior'), at(mock, `behavior?route=${route.id}`), at(mock, 'deliveries'), at(graph, 'behavior'), at(chat, 'behavior'), at(chat, 'settings')];
}
async function visit(page, hash) {
  await page.goto(`${app.adminUrl}/${hash}`);
  await page.waitForTimeout(150);
  await page.waitForFunction(() => document.querySelector('#main h1') && !document.querySelector('#main .empty[role=status]'));
}

test('every control has a name and every text enough contrast, in both themes', options, async (t) => {
  const screens = await everyScreen();
  await Promise.all(['dark', 'light'].map(async (colorScheme) => {
    const page = await open(t, '', { colorScheme });
    for (const hash of screens) {
      await visit(page, hash);
      const problems = await page.evaluate(() => {
        const found = [];
        const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgba = (css) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = css; canvas.fillRect(0, 0, 1, 1); const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
        const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
        const light = ([r, g, b]) => { const [x, y, z] = [r, g, b].map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * x + 0.7152 * y + 0.0722 * z; };
        const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
        const background = (el) => { const layers = []; for (let node = el; node; node = node.parentElement) { const color = rgba(getComputedStyle(node).backgroundColor); layers.push(color); if (color[3] === 1) break; } return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255]); };
        const describe = (el) => `${el.tagName}.${el.className} "${(el.textContent || '').trim().slice(0, 40)}"`;
        for (const el of document.querySelectorAll('body *')) {
          if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('svg, :disabled, option, .sr-only')) continue;
          const text = [...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim());
          if (text) {
            const style = getComputedStyle(el);
            const under = background(el);
            const color = rgba(style.color);
            // The editor paints its text in a layer behind a transparent field.
            if (color[3] > 0) { const got = ratio(over(color, under), under); const large = parseFloat(style.fontSize) >= 24; if (got < (large ? 3 : 4.5)) found.push(`contrast ${got.toFixed(2)} ${describe(el)}`); }
            if (parseFloat(style.fontSize) < 11) found.push(`too small ${describe(el)}`);
          }
          if (el.matches('button, a[href], [role=button], [role=switch], [role=option]') && !(el.getAttribute('aria-label') || el.textContent.trim() || (el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))))) found.push(`no name ${el.outerHTML.slice(0, 120)}`);
          if (el.matches('input:not([type=hidden]), select, textarea') && !(el.getAttribute('aria-label') || (el.labels && el.labels.length))) found.push(`no label ${el.outerHTML.slice(0, 160)}`);
        }
        const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
        for (const id of new Set(ids.filter((value, i) => ids.indexOf(value) !== i))) found.push(`repeated id ${id}`);
        return found;
      });
      assert.deepEqual(problems, [], `${colorScheme} ${hash}`);
    }
  }));
});

test('nothing overflows from 390 to 1280 pixels, in Portuguese', options, async (t) => {
  const screens = await everyScreen();
  await Promise.all([[390, 844], [768, 1024], [1280, 800]].map(async ([width, height]) => {
    const page = await open(t, '', { width, height, locale: 'pt-BR' });
    for (const hash of screens) {
      await visit(page, hash);
      const wide = await page.evaluate(() => {
        const main = document.getElementById('main');
        return [document.documentElement.scrollWidth - innerWidth, main.scrollWidth - main.clientWidth];
      });
      assert.deepEqual(wide, [0, 0], `${width}px ${hash}`);
    }
  }));
  const phone = await open(t, screens[12], { width: 390, height: 844, locale: 'pt-BR' });
  await row(phone, 'a.b').first().click();
  await phone.getByRole('button', { name: 'Voltar à lista' }).click();
  await row(phone, 'a.b').first().waitFor();
  await phone.getByRole('navigation', { name: 'Principal' }).last().getByRole('button', { name: 'Mais' }).click();
  await phone.getByRole('dialog').getByRole('link', { name: 'Configurações' }).click();
  await phone.getByRole('heading', { name: 'Configurações' }).waitFor();
  await phone.getByRole('button', { name: 'English' }).click();
  await phone.getByRole('heading', { name: 'Settings' }).waitFor();
});
