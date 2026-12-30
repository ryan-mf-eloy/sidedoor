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
// The page is drawn a moment after a change.
async function becomes(read, expected) {
  let last;
  for (let i = 0; i < 40; i++) { last = await read(); if (last === expected) return; await new Promise((r) => setTimeout(r, 25)); }
  assert.equal(last, expected);
}
// Opens a list and takes the option with this value or text.
async function pick(control, option) {
  await control.click();
  const list = control.page().getByRole('listbox').last();
  await list.locator(`[data-value="${option}"]`).or(list.getByRole('option', { name: option, exact: true })).first().click();
}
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
  await page.waitForFunction(() => !document.querySelector('main [role=alert]'));
});

test('forward target saves once, whole and validated', options, async (t) => {
  const ep = await webhook('fwd');
  const page = await open(t, `#/endpoints/${ep.id}/behavior`);
  const field = page.getByLabel('Forward to');
  const patches = [];
  page.on('request', (request) => { if (request.method() === 'PATCH') patches.push(request.postData()); });
  await underTraffic('fwd', async () => {
    await types(page, field, 'not an address');
    await page.waitForTimeout(150);
    assert.deepEqual(patches, [], 'nothing is saved while typing');
  });
  await field.press('Enter');
  await page.getByText('Enter a full URL').first().waitFor();
  assert.equal(await field.inputValue(), 'not an address');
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
  const page = await open(t, `#/endpoints/${ep.id}/behavior?part=route`);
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
  // The path leads up in the endpoint of the request, "Back" to where one was.
  const crumb = (name) => page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name, exact: true });
  await crumb('Traffic').click();
  await row(page, 'only.two').waitFor();
  assert.equal(await row(page, 'only.one').count(), 0);
  await page.getByRole('link', { name: `Back to only.two` }).click();
  await page.getByRole('heading', { name: 'only.two', level: 1 }).waitFor();
  await page.getByRole('link', { name: `Back to ${first.name}` }).click();
  await row(page, 'only.one').waitFor();

  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.locator('main').getByText('only.one').first().click();
  await page.getByRole('link', { name: 'Back to Dashboard' }).click();
  await page.waitForFunction(() => location.hash.endsWith('/dashboard'));
});

test('the way back is where one came from, as it was left', options, async (t) => {
  const ep = await webhook('trail');
  const other = await webhook('trail-other');
  for (let i = 1; i <= 60; i++) await send('trail', { type: i % 2 ? 'odd' : 'even', id: `no-${i}` });
  // Opened directly there is nothing to go back to but the level above.
  const page = await open(t, `#/endpoints/${ep.id}/traffic?status=2xx`);
  const back = page.locator('.back-link');
  const here = page.getByRole('navigation', { name: 'You are here' });
  assert.match(await back.getAttribute('href'), /webhooks$/);
  await page.waitForFunction(() => document.getElementById('feed').scrollHeight > 1500);
  await page.locator('#feed').evaluate((el) => { el.scrollTop = 700; });
  await page.waitForTimeout(100);
  await page.locator('.feed-row').nth(12).dblclick();
  await here.getByText(/odd|even/).waitFor();
  assert.deepEqual((await here.getByRole('listitem').allInnerTexts()).map((text) => text.replace(/[/\s]+/g, ' ').trim()).slice(0, 3), ['Webhooks', ep.name, 'Traffic']);
  assert.match(await page.title(), new RegExp(`(odd|even) · Traffic · Sidegate`));

  // Tabs are the same place: one step back leaves the request, not a tab of it.
  await page.getByRole('tab', { name: /^Headers/ }).click();
  await back.click();
  await page.locator('#feed').waitFor();
  assert.match(page.url(), /status=2xx/);
  await becomes(async () => Math.round(await page.locator('#feed').evaluate((el) => el.scrollTop) / 100), 7);
  // The buttons of the browser agree with it.
  await page.goForward();
  await page.getByRole('tab', { name: /^Headers/, selected: true }).waitFor();
  await page.goBack();
  await page.locator('#feed').waitFor();

  // Another endpoint from the same place, and the settings of it.
  await here.getByRole('button', { name: 'Another webhook' }).click();
  await page.getByRole('menuitemradio', { name: other.name }).click();
  await page.getByRole('heading', { name: other.name }).waitFor();
  assert.match(page.url(), /traffic$/);
  await page.getByRole('navigation', { name: `Sections of ${other.name}` }).getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: `Back to ${ep.name}` }).click();
  await page.getByRole('heading', { name: ep.name }).waitFor();

  // The way is still known after the page was loaded again.
  await page.reload();
  await back.waitFor();
  await page.getByRole('link', { name: 'Settings' }).first().click();
  await page.reload();
  await page.getByRole('link', { name: /^Back to Hook trail/ }).waitFor();

  // Unsaved changes are asked about, and staying leaves the way as it was.
  await page.getByRole('link', { name: /^Back to Hook trail/ }).click();
  await page.getByRole('navigation', { name: `Sections of ${ep.name}` }).getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('switch', { name: /^Limit the rate/ }).click();
  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.getByRole('dialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Cancel' }).click();
  assert.match(page.url(), /settings$/);
  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.getByRole('dialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Leave' }).click();
  await page.waitForFunction(() => location.hash.endsWith('/dashboard'));
  await page.getByRole('link', { name: `Back to ${ep.name}` }).waitFor();
});

test('every code, JSON and text area scrolls or wraps, as was chosen', options, async (t) => {
  const long = 'word '.repeat(80).trim();
  const ep = await webhook('wrapped');
  const mock = await create({ type: 'mock', name: 'Wrapped mock', slug: 'wrapped-mock', method: 'GET', path: '/', body: JSON.stringify({ long, list: Array.from({ length: 60 }, (_, i) => i) }, null, 2) });
  await send('wrapped', { type: 'first', long, list: Array.from({ length: 60 }, (_, i) => i) });
  await send('wrapped', { type: 'second', long: `${long} more`, list: [] });
  const [second, first] = await requestsOf(ep);
  const page = await open(t, `#/endpoints/${ep.id}/requests/${first.id}`);
  const wrap = page.getByRole('button', { name: 'Wrap', exact: true }).first();
  // What is wider than its frame can be reached by scrolling inside it, never by moving the page.
  const areas = () => page.evaluate(() => [...document.querySelectorAll('.code, .tree, .diff, .editor, .long-text textarea')].filter((el) => el.checkVisibility()).map((el) => {
    el.scrollLeft = 50;
    const { overflowX, overflowY } = getComputedStyle(el);
    const out = { name: el.className || el.tagName, wide: el.scrollWidth > el.clientWidth + 1, moved: el.scrollLeft > 0, fits: el.scrollHeight <= el.clientHeight + 1 || ['auto', 'scroll'].includes(overflowY), x: ['auto', 'scroll'].includes(overflowX) };
    el.scrollLeft = 0;
    return out;
  }));
  const pageFits = () => page.evaluate(() => { const main = document.getElementById('main'); return main.scrollWidth <= main.clientWidth && document.documentElement.scrollWidth <= innerWidth; });
  const both = async (what) => {
    for (const wrapped of [true, false]) {
      await becomes(() => wrap.getAttribute('aria-pressed'), String(wrapped));
      const found = await areas();
      assert.ok(found.length, what);
      for (const area of found) assert.ok(area.fits && area.x, `${what}: ${JSON.stringify(area)}`);
      assert.ok(wrapped ? found.every((area) => !area.wide) : found.some((area) => area.wide && area.moved), `${what} ${wrapped ? 'wrapped' : 'in one line'}: ${JSON.stringify(found)}`);
      assert.ok(await pageFits(), `${what}: the page moves sideways`);
      await wrap.click();
      assert.deepEqual([...new Set(await page.locator('.wrap-toggle').evaluateAll((all) => all.map((el) => el.getAttribute('aria-pressed'))))], [String(!wrapped)]);
    }
  };
  await both('formatted');
  await page.getByRole('button', { name: 'Tree', exact: true }).click();
  await both('tree');
  await page.getByRole('button', { name: 'Raw', exact: true }).click();
  await both('raw');
  await page.getByRole('button', { name: 'Formatted', exact: true }).click();
  const height = () => page.locator('.reader .code').first().evaluate((el) => el.scrollHeight - el.clientHeight);
  await becomes(async () => await height() > 100, true);
  await page.getByRole('button', { name: 'Full height' }).click();
  await becomes(height, 0);
  await visit(page, `#/endpoints/${ep.id}/compare/${first.id}/${second.id}`);
  await both('compare');
  await visit(page, `#/endpoints/${mock.id}/behavior`);
  await page.locator('sd-json-editor').first().waitFor();
  await both('editor');
  await visit(page, '#/tests');
  await page.getByRole('button', { name: /^Import/ }).first().click();
  await field(page, 'Paste it here').fill(`curl https://api.example.com/${'x'.repeat(400)}`);
  assert.ok(await page.locator('dialog .wrap-toggle').isVisible());
  // The choice is kept, and there before anything is drawn.
  await page.locator('dialog .wrap-toggle').click();
  await page.reload();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.wrap), 'off');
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
    await page.locator('.preview pre, .preview .tree').first().waitFor();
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
  await page.getByRole('link', { name: 'Far away', exact: true }).waitFor();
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
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.activeElement.getAttribute('aria-label') === 'More actions');
  await page.keyboard.press('?');
  await page.getByRole('dialog', { name: 'Shortcuts' }).waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog') && document.activeElement.getAttribute('aria-label') === 'More actions');
  // A deleted request can be brought back.
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await tabTo(page, 'Undo');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length > 0 || document.querySelector('main h1'));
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
  await page.getByText('501 requests', { exact: true }).waitFor({ timeout: 15_000 });
  const rows = await page.locator('#feed [role=option]').count();
  assert.ok(rows < 80, `${rows} rows in the page`);
  assert.ok(await page.evaluate(() => window.worst) < 1500, 'the page never freezes');
  // While paused, or scrolled down, nothing moves; the news are counted.
  await page.getByRole('button', { name: 'Pause' }).click();
  await send('burst', { type: 'while.paused' });
  await page.getByRole('button', { name: '1 new request' }).waitFor();
  assert.equal(await row(page, 'while.paused').count(), 0);
  await page.getByRole('button', { name: '1 new request' }).click();
  await row(page, 'while.paused').waitFor();
  // The keyboard reaches the oldest one, wherever it is, without drawing all of them.
  await page.locator('#feed').focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => { const row = document.querySelector('#feed [aria-selected=true]'); return row && Number(row.getAttribute('aria-posinset')) >= 50; });
  for (let i = 0; i < 12; i++) { await page.keyboard.press('End'); await page.waitForTimeout(60); }
  await page.waitForFunction(() => document.querySelector('#feed [aria-selected=true]')?.innerText.includes('before'));
  assert.ok(await page.locator('#feed [role=option]').count() < 80);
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
  await page.getByText('No connection to Sidegate. Trying again').waitFor();
  await page.getByLabel('Forward to').fill('http://127.0.0.1:9/typed-offline');
  await page.getByLabel('Forward to').press('Enter');
  await page.getByText(/Not saved\./).waitFor();
  assert.equal(await page.getByLabel('Forward to').inputValue(), 'http://127.0.0.1:9/typed-offline');
  await fetch(`${own.ingestUrl}/offline`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"type":"missed.event"}' });
  down = false;
  await page.getByText('No connection to Sidegate. Trying again').waitFor({ state: 'detached', timeout: 10_000 });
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
  await card.getByText('Waiting for its first call').waitFor();
  await page.getByRole('button', { name: 'Pause agents' }).click();
  await page.getByText('Agents are stopped.').waitFor();
  assert.equal((await api(app, 'GET', '/agents')).json.stopped, true);
  await page.getByRole('button', { name: 'Let agents work again' }).click();
  await page.getByRole('button', { name: 'Pause agents' }).waitFor();
});

const field = (page, label) => page.getByLabel(label, { exact: true });

test('a mock grows routes, conditions, failures and memory in the browser', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'Many routes', slug: 'many', method: 'GET', path: '/', body: '{"total":{{state.total | default 0}}}' });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  await page.getByRole('button', { name: 'Add route' }).click();
  const dialog = page.getByRole('dialog');
  for (const verb of ['GET', 'POST']) await dialog.getByRole('button', { name: verb, exact: true }).click();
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
  await page.getByRole('tab', { name: /^Rules/ }).click();
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByRole('button', { name: 'Add condition' }).click();
  const rule = page.locator('form', { has: page.getByRole('heading', { name: 'Rule 1' }) });
  await pick(rule.getByRole('combobox', { name: 'What to look at' }).first(), 'params');
  await rule.getByLabel('Name').nth(0).fill('id');
  await rule.getByLabel('Value').nth(0).fill('9');
  await rule.getByLabel('Name').nth(1).fill('x-lost');
  await pick(rule.getByRole('combobox', { name: 'Comparison' }).nth(1), 'exists');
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
  await page.getByRole('tab', { name: /^Address/ }).click();
  await field(page, 'Path').fill('/start');
  await field(page, 'Path').press('Enter');
  await page.getByRole('heading', { name: 'GET /start' }).waitFor();
  await page.locator('.route-list button').nth(1).click();
  await page.getByRole('button', { name: 'Delete route' }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.route-list button').length === 3); // with “Any other call”
});

test('an API description becomes a mock, and packs are one click away', options, async (t) => {
  const page = await open(t, '#/new/mock');
  await page.getByRole('link', { name: 'Import a file' }).click();
  await field(page, 'Paste OpenAPI, Postman, HAR or a curl command').fill('{"a":1}');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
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
  await page.waitForFunction(() => document.getElementById('se-provider')?.dataset.value === 'stripe');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await dialog.getByText('Valid signature').waitFor();
  await dialog.getByText('Test repeats and order').click();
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
  await pick(page.locator('#an-handshake'), 'meta');
  await page.locator('#an-token').fill('tk');
  await page.locator('#an-token').press('Enter');
  await page.getByText(/^Saved at/).first().waitFor();
  assert.equal((await send('answers', { id: 'x' })).status, 202);
  assert.equal(await (await fetch(`${app.ingestUrl}/answers?hub.mode=subscribe&hub.challenge=42&hub.verify_token=tk`)).text(), '42');
  await page.getByRole('switch', { name: 'Check the body against a schema' }).click();
  await page.getByRole('switch', { name: 'Refuse what does not fit' }).click();
  await page.locator('.savebar button:not([aria-disabled])').first().click();
  await page.waitForFunction(() => [...document.querySelectorAll('.savebar')].length === 2 && ![...document.querySelectorAll('.savebar button')].some((el) => !el.disabled && !el.ariaDisabled));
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
  await page.getByRole('button', { name: 'Any other call 404' }).click();
  await field(page, 'Address of the real API').fill(`http://127.0.0.1:${real.address().port}`);
  await pick(page.locator('#rec-mode'), 'record');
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
  await page.getByRole('button', { name: 'Add a note' }).click();
  await field(page, 'Your note').fill('Refund that arrived twice');
  await page.getByRole('button', { name: 'Save note' }).click();
  await page.getByText(/^Saved at/).waitFor();
  await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Traffic' }).click();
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
  const text = field(page, 'Content of sidegate.yaml');
  await text.fill('nonsense: 1');
  await page.getByRole('button', { name: 'Compare' }).click();
  await page.getByText(/must start with/).waitFor();
  await text.fill('sidegate: 1\nendpoints:\n  - { slug: filed, name: Filed, type: inspector, auth: { method: bearer, token: "${FILED_TOKEN}" } }\n  - { slug: wrong, type: mock, routes: [{ methods: [GET], path: /, scenarios: [{ name: a, status: 99999 }] }] }\n');
  await page.getByRole('button', { name: 'Compare' }).click();
  await page.getByText('filed, wrong').waitFor();
  await page.getByLabel('FILED_TOKEN').fill('from-the-form');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByText('Some endpoints were not changed').waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/filed`, { method: 'POST', headers: { authorization: 'Bearer from-the-form' } })).status, 200);
  assert.equal((await fetch(`${app.ingestUrl}/filed`, { method: 'POST' })).status, 401);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  assert.equal(file.suggestedFilename(), 'sidegate.yaml');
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
  const before = { SIDEGATE_CLIENT_HOME: process.env.SIDEGATE_CLIENT_HOME, SIDEGATE_HOME: process.env.SIDEGATE_HOME };
  Object.assign(process.env, { SIDEGATE_CLIENT_HOME: home, SIDEGATE_HOME: home });
  t.after(() => { for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value; rmSync(home, { recursive: true, force: true }); });
  mkdirSync(join(home, '.cursor'));
  const page = await open(t, '#/agents/connect');
  // Every client shows its own logo without a tile behind it. Those of a single
  // colour follow the text, so that they are visible in both themes.
  for (const colorScheme of ['dark', 'light']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0));
    const logos = await page.locator('.choice .logo').evaluateAll((marks) => marks.map((mark) => {
      const style = getComputedStyle(mark);
      return mark.tagName === 'IMG' ? { src: mark.getAttribute('src'), plain: mark.alt === '' && style.backgroundColor === 'rgba(0, 0, 0, 0)' }
        : { src: new URL(/url\("?([^")]+)/.exec(style.maskImage)[1]).pathname, plain: style.backgroundColor === getComputedStyle(mark.parentElement).color };
    }));
    const { clients } = (await api(app, 'GET', '/agents/options')).json;
    assert.deepEqual(logos.map(({ src }) => src).sort(), clients.map((client) => client.logo).sort());
    assert.ok(logos.every(({ plain }) => plain), JSON.stringify(logos));
  }
  await page.getByRole('button', { name: /^Cursor/ }).click();
  await page.getByRole('radio', { name: /^Ask before changes/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByText('This file will be changed').waitFor();
  assert.equal(existsSync(join(home, '.cursor', 'mcp.json')), false, 'nothing is written before the person agrees');
  await page.getByRole('button', { name: 'Install', exact: true }).click();
  await page.getByText('Installed in Cursor').waitFor();
  assert.ok(JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers.sidegate);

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

test('several requests are selected, compared or deleted together', options, async (t) => {
  const hook = await webhook('several');
  for (let i = 0; i < 6; i++) await send('several', { type: `n.${i}` });
  const page = await open(t, `#/endpoints/${hook.id}`);
  await row(page, 'n.5').waitFor();
  await row(page, 'n.5').locator('.tick').click();
  await page.getByText('1 selected').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Compare' }).isDisabled(), true);
  await row(page, 'n.2').locator('.tick').click({ modifiers: ['Shift'] });
  await page.getByText('4 selected').waitFor();
  await page.getByRole('button', { name: 'Delete…' }).click();
  await page.getByRole('dialog').getByText('Delete 4 requests?').waitFor();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('4 requests deleted').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length === 2);
  assert.deepEqual((await requestsOf(hook)).map((item) => item.event), ['n.1', 'n.0']);
});

test('a large body opens as a tree that keeps every token', options, async (t) => {
  const hook = await webhook('tree');
  await send('tree', `{"id":12345678901234567890,"id":1.10,"list":[${Array.from({ length: 9000 }, (_, i) => `{"n":${i}}`).join(',')}],"last":{"odd key":"x"}}`);
  const page = await open(t, `#/endpoints/${hook.id}`);
  const tree = page.locator('.preview .tree');
  await tree.waitFor();
  const text = await tree.innerText();
  assert.match(text, /12345678901234567890/);
  assert.match(text, /1\.10/);
  await tree.getByRole('button', { name: 'Unfold "list"' }).click();
  await tree.getByRole('button', { name: /^Show more \(8,900 left\)/ }).click();
  await tree.getByRole('button', { name: /^Show more \(8,400 left\)/ }).waitFor();
  await tree.getByRole('button', { name: '"odd key"' }).click();
  await page.getByText('Copied: last["odd key"]').waitFor();
});

test('open endpoints are protected in one go, with tokens that work', options, async (t) => {
  // An app of its own: it changes every endpoint.
  const own = await bootTestApp();
  t.after(() => own.close());
  for (const slug of ['a', 'b']) await api(own, 'POST', '/endpoints', { type: 'inspector', name: `Hook ${slug}`, slug });
  const session = await browser.newContext({ locale: 'en-US' });
  t.after(() => session.close());
  const page = await session.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${own.adminUrl}/#/public-access`);
  await page.getByRole('button', { name: 'Require authentication on all' }).click();
  await page.getByRole('button', { name: 'Require tokens' }).click();
  await page.getByRole('dialog', { name: 'The new tokens' }).waitFor();
  const tokens = await page.locator('dialog .list-row code').allInnerTexts();
  assert.equal(new Set(tokens).size, 2);
  assert.ok(tokens.every((token) => /^[\w-]{32}$/.test(token)));
  const names = await page.locator('dialog .list-row .strong').allInnerTexts();
  const call = (slug, token) => fetch(`${own.ingestUrl}/${slug}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' }).then((res) => res.status);
  for (const [i, name] of names.entries()) assert.equal(await call(name.at(-1), tokens[i]), 200);
  assert.equal(await call('a', 'guess'), 401);
});

test('the Tailscale checklist says what is missing', options, async (t) => {
  const page = await open(t);
  await page.route('**/__sd/api/v1/funnel', async (route) => { const response = await route.fetch(); await route.fulfill({ response, json: { ...(await response.json()), setup: { installed: true, connected: false, https: null, funnel: null } } }); });
  await page.evaluate(() => { location.hash = '#/public-access'; });
  await page.getByRole('heading', { name: 'Before turning it on' }).waitFor();
  await page.getByText('tailscale up', { exact: true }).waitFor();
  assert.equal(await page.getByText('tailscale funnel status').count(), 0, 'one step at a time');
});

test('GraphQL calls and subscriptions are in one list', options, async (t) => {
  const graph = await create({ type: 'mock', protocol: 'graphql', name: 'Both', slug: 'both', sdl: 'type Query { a: Int } type Subscription { b: Int }' });
  await api(app, 'POST', `/endpoints/${graph.id}/graphql/fixtures`, { name: 'Forty two', operationType: 'query', response: { data: { a: 42 } } });
  await fetch(`${app.ingestUrl}/both`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"query":"{a}"}' });
  const socket = new WebSocket(`${app.ingestUrl.replace('http', 'ws')}/both`, 'graphql-transport-ws');
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  t.after(() => socket.close());
  socket.send('{"type":"connection_init"}');
  const page = await open(t, `#/endpoints/${graph.id}/traffic`);
  await page.waitForFunction(() => document.querySelectorAll('#feed [role=option]').length === 2);
  await page.locator('#feed').focus();
  await page.keyboard.press('Home');
  await page.locator('.preview').getByText('connection_init').first().waitFor();
  await page.keyboard.press('ArrowDown');
  await page.locator('.preview').getByText('Answered by the example “Forty two”').waitFor();
});

test('an empty app can be filled with sample data', options, async (t) => {
  const own = await bootTestApp();
  t.after(() => own.close());
  own.config.ingestPort = own.ingestServer.address().port;
  const session = await browser.newContext({ locale: 'en-US' });
  t.after(() => session.close());
  const page = await session.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(own.adminUrl);
  await page.getByRole('button', { name: 'Load sample data' }).click();
  await page.getByText('Sample data added.').waitFor();
  const all = (await api(own, 'GET', '/activity?limit=20')).json;
  assert.ok(all.length >= 1);
  await page.getByRole('heading', { name: 'Look around in the sample' }).waitFor();
  await page.getByRole('link', { name: /^Run a test/ }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('Passed', { exact: true }).first().waitFor();
  await page.goto(own.adminUrl);
  await page.getByRole('button', { name: 'Remove sample data' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('heading', { name: 'Receive webhooks' }).waitFor();
  assert.deepEqual([(await api(own, 'GET', '/endpoints')).json.length, (await api(own, 'GET', '/tests')).json.tests.length], [0, 0]);
  assert.ok(all.every((item) => item.status < 400 || item.outcome === 'forward_failed'), JSON.stringify(all.map((item) => [item.path, item.status])));
});

// Only keys from here on: Tab to where the focus has to be, then act.
async function tabTo(page, name) {
  for (let i = 0; i < 90; i++) {
    const at = await page.evaluate(() => { const el = document.activeElement; if (el === document.body) return ''; return (el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].textContent) || el.textContent || '').trim(); });
    if (typeof name === 'string' ? at === name : name.test(at)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail(`Tab never reached ${name}`);
}
test('what confused first-time users stays fixed', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'First use', slug: 'first-use', method: 'GET', path: '/orders/:id', body: '{"id": {{params.id}}}' });
  await api(app, 'POST', `/endpoints/${mock.id}/routes`, { methods: ['POST'], path: '/orders', name: 'New order', scenarios: [{ name: 'Made', status: 201, body: '{"v":"{{request.body.valor}}"}' }] });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  // Calling follows the route that is open, with something to send.
  await page.locator('.route-list button').nth(1).click();
  await page.locator('#part-panel').waitFor();
  await page.getByRole('button', { name: 'Call it' }).last().click();
  assert.equal(await page.locator('#se-path').inputValue(), '/orders');
  assert.match(await page.locator('dialog textarea').first().inputValue(), /"valor": 10/);
  await pick(page.locator('#se-route'), 'GET /orders/:id');
  await page.waitForFunction(() => document.querySelector('#se-path').value === '/orders/123');
  await page.getByRole('dialog').getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('dialog').getByText('Answered').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await (await fetch(`${app.ingestUrl}/first-use/orders/7`)).text(), '{"id": 7}');
  // An old answer is not shown as the answer to the next call.
  await page.getByRole('button', { name: 'Call it' }).first().click();
  await page.locator('#se-path').waitFor();
  assert.equal(await page.getByRole('dialog').getByText('Answered').count(), 0);
  await page.keyboard.press('Escape');
  // A new rule works once saved, with a response made on the spot.
  await page.locator('#part-rules').click();
  await page.getByRole('button', { name: 'Add rule' }).click();
  const rule = page.locator('form', { has: page.getByRole('heading', { name: 'Rule 1' }) });
  await rule.getByLabel('Name').fill('valor');
  await pick(rule.getByRole('combobox', { name: 'Comparison' }), '>');
  await rule.getByLabel('Value').fill('1000');
  await pick(rule.getByLabel('Answer with'), '+');
  await page.waitForFunction(() => [...document.querySelectorAll('[id$="-then"]')].some((el) => el.textContent === 'Error'));
  await rule.getByRole('button', { name: 'Save changes' }).click();
  await rule.getByText(/^Saved at/).waitFor();
  const order = (valor) => fetch(`${app.ingestUrl}/first-use/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ valor }) }).then((r) => r.status);
  assert.deepEqual([await order(1000), await order(1001)], [201, 422]);
  // A search never leaves another request open beside its results.
  const hook = await webhook('beside');
  await send('beside', { type: 'one', customer: 'cus_1' });
  await send('beside', { type: 'two', customer: 'cus_2' });
  await page.evaluate((id) => { location.hash = `#/endpoints/${id}/traffic`; }, hook.id);
  await row(page, 'two').click();
  await page.locator('.preview h2', { hasText: 'two' }).waitFor();
  await page.locator('#feed-search').fill('cus_1');
  await page.locator('.preview h2', { hasText: 'one' }).waitFor();
});

test('a call from here says what became of it, and what stands in its way', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'Told', slug: 'told-ui', method: 'POST', path: '/pay', body: '{"id":"p_1"}' });
  await webhook('told-hook');
  await api(app, 'POST', `/scenarios/${mock.scenarios[0].id}/events`, { name: 'paid', request: { method: 'POST', url: `${app.ingestUrl}/told-hook`, payload: '{"type":"paid"}' } });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  const dialog = page.getByRole('dialog');
  await page.locator('#sc-status').fill('202');
  await page.getByRole('button', { name: 'Call it' }).first().click();
  await dialog.getByText('This mock has changes that are not saved.').waitFor();
  await dialog.getByRole('button', { name: 'Save and send' }).click();
  await dialog.getByText(/^Then sent to .*told-hook, which answered 200\.$/).waitFor();
  assert.equal(await dialog.getByText('202', { exact: true }).count(), 1);
  await dialog.getByRole('link', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Send again' }).click();
  await becomesRuns(mock.id, 2);
  // A webhook that checks signatures without a secret says so before and after.
  const bare = await create({ type: 'inspector', name: 'Bare', slug: 'bare-ui', validate: true, provider: 'stripe' });
  await page.evaluate((id) => { location.hash = `#/endpoints/${id}/overview`; }, bare.id);
  await page.getByText('Everything is refused').waitFor();
  await page.getByRole('button', { name: 'Send an event' }).first().click();
  await dialog.getByText('This will be refused').waitFor();
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await dialog.getByText('Refused: there is no signing secret').waitFor();
  await dialog.getByRole('link', { name: 'Add the secret' }).click();
  await page.waitForFunction(() => /\/settings/.test(location.hash) && !document.querySelector('dialog[open]'));
});
async function becomesRuns(id, count) {
  for (let i = 0; i < 80; i++) { if ((await api(app, 'GET', `/endpoints/${id}/event-runs`)).json.length === count) return; await new Promise((r) => { setTimeout(r, 25); }); }
  assert.fail(`never ${count} runs`);
}
test('a callback can be signed the way a webhook here expects it', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'Signs', slug: 'signs-ui', method: 'POST', path: '/pay', body: '{"id":"p_1"}' });
  await create({ type: 'inspector', name: 'Picky', slug: 'picky-ui', validate: true, provider: 'stripe', hmacSecret: 'whsec_picky' });
  const page = await open(t, `#/endpoints/${mock.id}/behavior?part=callbacks`);
  const dialog = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Add callback' }).click();
  await dialog.getByLabel('Name').fill('paid');
  await dialog.getByRole('button', { name: 'Choose a webhook' }).click();
  await page.getByRole('menuitem', { name: 'Picky' }).click();
  await dialog.getByText('Picky checks signatures').waitFor();
  await dialog.getByRole('button', { name: 'Sign it as it expects' }).click();
  await dialog.getByText('Picky checks signatures').waitFor({ state: 'detached' });
  await dialog.getByRole('button', { name: 'Add callback' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Call it' }).first().click();
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await dialog.getByText(/^Then sent to .*picky-ui, which answered 200\.$/).waitFor();
});

test('a menu covers the card it belongs to, and pages start at the same edge', options, async (t) => {
  const hook = await webhook('covered');
  const page = await open(t, '#/webhooks');
  await page.locator('.endpoint-card', { hasText: '/covered' }).getByRole('button', { name: /^More actions/ }).click();
  const item = page.getByRole('menuitem', { name: 'Edit name and address' });
  assert.ok(await item.evaluate((el) => { const box = el.getBoundingClientRect(); return [0.2, 0.5, 0.9].every((x) => el.contains(document.elementFromPoint(box.left + box.width * x, box.top + box.height / 2))); }));
  await page.keyboard.press('Escape');
  const edges = [];
  for (const hash of ['#/', '#/webhooks', '#/new/mock', '#/settings', '#/agents', `#/endpoints/${hook.id}/traffic`, `#/endpoints/${hook.id}/settings`]) {
    await page.evaluate((to) => { location.hash = to; }, hash);
    await page.waitForTimeout(150);
    edges.push(Math.round((await page.locator('main h1').first().boundingBox()).x));
  }
  assert.equal(new Set(edges).size, 1, String(edges));
});

test('approving an agent works with the keyboard alone', options, async (t) => {
  const { json: { agent } } = await api(app, 'POST', '/agents', { name: 'Keys', client: 'zed', preset: 'ask' });
  const request = app.ctx.agents.requestApproval(agent, 'delete_endpoint', { n: 'keys' }, { title: 'Delete Orders', summary: 'x', effects: [], destination: null });
  const page = await open(t, `#/agents/approvals/${request.id}`);
  await page.getByText('Keys wants to').waitFor();
  await tabTo(page, 'Allow this time');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.body.innerText.includes('Keys wants to'));
  assert.equal(app.ctx.agents.getApproval(request.id).status, 'approved');
});
test('adding a route works with the keyboard alone', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'Route keys', slug: 'route-keys', method: 'GET', path: '/' });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  await page.getByRole('heading', { name: '1 route' }).waitFor();
  await tabTo(page, 'Add route');
  await page.keyboard.press('Enter');
  await tabTo(page, 'DELETE');
  await page.keyboard.press('Space');
  await tabTo(page, 'Path');
  await page.keyboard.press('Control+a');
  await page.keyboard.type('/typed/:id');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'DELETE /typed/:id' }).waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/route-keys/typed/1`, { method: 'DELETE' })).status, 200);
});
test('importing a document works with the keyboard alone', options, async (t) => {
  const page = await open(t, '#/new/import');
  await tabTo(page, 'Paste OpenAPI, Postman, HAR or a curl command');
  await page.keyboard.insertText('openapi: 3.0.0\ninfo: { title: Typed API }\npaths:\n  /one: { get: { responses: { 200: { description: ok } } } }\n  /two: { get: { responses: { 200: { description: ok } } } }\n');
  await tabTo(page, 'Continue');
  await page.keyboard.press('Enter');
  await page.getByText('OpenAPI: 2 routes').waitFor();
  await tabTo(page, /\/two/);
  await page.keyboard.press('Space');
  await tabTo(page, 'Create mock');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Typed API' }).waitFor();
  assert.equal((await fetch(`${app.ingestUrl}/typed-api/two`)).status, 404);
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
  // Tests: one of each kind of step, with a run that failed, and an environment.
  if (!(await api(app, 'GET', '/tests')).json.environments.length) await api(app, 'POST', '/test-environments', { name: 'Local', variables: [{ name: 'baseUrl', value: app.ingestUrl }, { name: 'key', value: 'secret-value', secret: true }] });
  const every = [
    { request: `POST {{baseUrl}}/${mock.slug}/v1/a`, body: { a: 1 }, headers: { 'X-A': '1' }, checks: [{ status: 201 }, { 'body.n': 1 }, { body: { matches: { n: 1 } } }], save: { id: 'body.id', code: { from: 'text', match: '(\\d)' } }, retry: '100ms', when: { 'variable.key': { exists: true } }, delay: 1, continueOnFailure: true },
    { event: 'stripe payment_intent.succeeded', to: hook.slug, duplicates: 1, continueOnFailure: true }, { expect: mock.slug, method: 'POST', where: [{ when: 'body', key: 'a', value: '1' }, { when: 'header', key: 'x', op: 'exists' }], within: '50ms', continueOnFailure: true },
    { mock: mock.slug, respond: 'Default', continueOnFailure: true }, { mock: mock.slug, remember: { a: 1 } }, { mock: mock.slug, fail: 1 }, { wait: 1 }, { set: { a: 1 } }, { check: { 'variable.a': 1 } }, { websocket: chat.slug, messages: [{ send: { a: 1 }, expect: { a: 1 }, within: '50ms' }], continueOnFailure: true }, { group: [{ wait: 1 }], each: [1, 2] },
  ];
  const suite = `Suite ${hook.slug}`;
  const long = (await api(app, 'POST', '/tests', { name: `Every kind of step ${hook.slug}`, suite, tags: ['smoke', 'a-longer-tag'], everyMinutes: 60, variables: { x: 1 }, data: [{ name: 'first', n: 1 }, { name: 'second', n: 2 }], steps: every, cleanup: [{ wait: 1 }] })).json;
  const short = (await api(app, 'POST', '/tests', { name: `Uses another ${hook.slug}`, suite, steps: [{ test: long.name }] })).json;
  const { json: runs } = await api(app, 'POST', '/test-runs', { testIds: [long.id, short.id], wait: true });
  const step = (n) => `#/tests/${long.id}?step=${long.steps[n].id}`;
  // A workflow with every kind of card, one of them folded and one that is gone.
  const lost = (await api(app, 'POST', '/tests', { name: `Lost ${hook.slug}`, steps: [{ wait: 1 }] })).json;
  const flow = (await api(app, 'POST', '/workflows', { name: `Flow ${hook.slug}`, description: 'What it is for', nodes: [{ id: 'long', kind: 'test', ref: long.id }, { id: 'short', kind: 'test', ref: short.id, open: false, values: { x: 2 } }, { id: 'lost', kind: 'test', ref: lost.id }, { id: 'mock', kind: 'endpoint', ref: mock.id }, { id: 'hook', kind: 'endpoint', ref: hook.id }, { id: 'app', kind: 'place', ref: '{{baseUrl}}' }, ...['yellow', 'green', 'blue', 'red', 'purple', 'grey'].map((color, i) => ({ id: `n${i}`, kind: 'note', color, text: `A note in ${color}`, x: 1200 + (i % 2) * 260, y: Math.floor(i / 2) * 140 }))], links: [{ from: 'long', to: 'short', when: 'failed' }, { from: 'short', to: 'lost', when: 'always' }] })).json;
  await api(app, 'POST', '/test-runs', { workflowId: flow.id, nodeIds: ['long', 'short'], wait: true });
  await api(app, 'DELETE', `/tests/${lost.id}`);
  const flows = ['#/workflows', ...['', '?card=long', `?card=long&step=${long.steps[0].id}`, '?card=lost', '?card=mock', `?card=mock&step=${route.id}`, '?card=hook', '?card=app', '?card=n1', '?card=long,mock,n1', '?link=long~short'].map((query) => `#/workflows/${flow.id}${query}`)];
  const testing = ['#/tests', '#/test-runs', '#/test-environments', ...every.map((_item, n) => step(n)), `#/tests/${long.id}/data`, `#/tests/${long.id}/settings`, `#/tests/${long.id}/runs`, `#/tests/${short.id}`, `#/test-runs/${runs.id}`];
  const at = (ep, rest) => `#/endpoints/${ep.id}/${rest}`;
  return [...flows, '', '#/help', '#/webhooks', '#/mocks', '#/new/webhook', '#/new/mock', '#/new/import', '#/new/pack', '#/public-access', '#/agents', '#/agents/connect', '#/agents/approvals', '#/settings', at(hook, 'traffic'), at(hook, 'overview'), at(hook, 'behavior'), at(hook, 'settings'), at(hook, `requests/${a.id}`), at(hook, `compare/${a.id}/${b.id}`), at(mock, 'overview'), at(mock, 'behavior'), at(mock, `behavior?route=${route.id}`), at(mock, 'deliveries'), at(graph, 'behavior'), at(chat, 'behavior'), at(chat, 'settings'), ...testing];
}
async function visit(page, hash) {
  await page.goto(`${app.adminUrl}/${hash}`);
  await page.waitForTimeout(70);
  await page.waitForFunction(() => document.querySelector('#main h1') && !document.querySelector('#main .empty[role=status]'));
}

const readingProblems = (page) => page.evaluate(() => {
  const found = [];
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (css) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = css; canvas.fillRect(0, 0, 1, 1); const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
  const light = ([r, g, b]) => { const [x, y, z] = [r, g, b].map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * x + 0.7152 * y + 0.0722 * z; };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const background = (el) => { const layers = []; for (let node = el; node; node = node.parentElement) { const color = rgba(getComputedStyle(node).backgroundColor); layers.push(color); if (color[3] === 1) break; } return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255]); };
  const describe = (el) => `${el.tagName}.${el.className} "${(el.textContent || '').trim().slice(0, 40)}"`;
  const modal = [...document.querySelectorAll('dialog[open]')].at(-1);
  for (const el of (modal || document.body).querySelectorAll('*')) {
    if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('svg, :disabled, [aria-disabled=true], option, .sr-only')) continue;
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
    // Every control is ours: what a browser brings looks different in each of them.
    if (el.matches('select, datalist, details, progress, meter, input:not([type=text], [type=password], [type=file])')) found.push(`native control ${el.outerHTML.slice(0, 120)}`);
    if (el.matches('input:not([type=hidden]), select, textarea') && !(el.getAttribute('aria-label') || (el.labels && el.labels.length))) found.push(`no label ${el.outerHTML.slice(0, 160)}`);
  }
  const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
  for (const id of new Set(ids.filter((value, i) => ids.indexOf(value) !== i))) found.push(`repeated id ${id}`);
  return found;
});

test('every control has a name and every text enough contrast, in both themes', options, async (t) => {
  const screens = await everyScreen();
  await Promise.all(['dark', 'light'].map(async (colorScheme) => {
    const page = await open(t, '', { colorScheme });
    for (const hash of screens) {
      await visit(page, hash);
      const problems = await readingProblems(page);
      assert.deepEqual(problems, [], `${colorScheme} ${hash}`);
    }
  }));
});

test('dialogs can be read and named as well, in both themes and on a phone', options, async (t) => {
  const screens = await everyScreen();
  const at = (part) => screens.find((hash) => hash.includes(part));
  const more = (page) => page.locator('.page-head').getByRole('button', { name: /^More actions for/ }).click();
  const dialogs = [
    [at('/traffic'), async (page) => { await more(page); await page.getByRole('menuitem', { name: 'Edit name and address' }).click(); }],
    [at('/traffic'), async (page) => { await more(page); await page.getByRole('menuitem', { name: 'Clear history…' }).click(); }],
    [at('/traffic'), async (page) => { await page.getByRole('button', { name: 'Send an event' }).click(); await page.locator('#se-provider').waitFor(); await page.getByText('Test repeats and order').click(); await page.locator('dialog .btn.primary').click(); await page.getByText('Every send, in order').click(); }],
    [at('behavior?route='), async (page) => { await page.getByRole('button', { name: 'Add route' }).click(); }],
    [at('behavior?route='), async (page) => { await page.getByRole('button', { name: 'Remembered values' }).click(); }],
    [at('behavior?route='), async (page) => { await page.getByRole('tab', { name: /^Callbacks/ }).click(); await page.getByRole('button', { name: 'Add callback' }).click(); await page.getByText('Signature, credentials, repeats and headers').click(); await page.getByRole('switch', { name: 'Send credentials' }).click(); await page.getByRole('switch', { name: 'Sign the body' }).click(); await page.getByText('Preview', { exact: true }).click(); }],
    ['#/public-access', async (page) => { await page.getByRole('button', { name: 'Turn on…' }).click(); }],
    ['', async (page) => { await page.keyboard.press('Control+k'); await page.keyboard.type('a.b'); await page.waitForTimeout(350); }],
    ['', async (page) => { await page.keyboard.press('?'); }],
  ];
  await Promise.all([['dark', 1440, 900], ['light', 1440, 900], ['dark', 390, 844]].map(async ([colorScheme, width, height]) => {
    const page = await open(t, '', { colorScheme, width, height });
    for (const [hash, show] of dialogs) {
      await page.goto('about:blank');
      await visit(page, hash);
      await show(page);
      await page.locator('dialog[open]').waitFor();
      await page.waitForTimeout(250);
      assert.deepEqual(await readingProblems(page), [], `${colorScheme} ${width} ${hash} ${show}`);
      const wide = await page.evaluate(() => { const box = [...document.querySelectorAll('dialog[open]')].at(-1); return box.scrollWidth - box.clientWidth; });
      assert.equal(wide, 0, `${width} ${show}`);
    }
  }));
});

test('whatever opens over the page is on top of it, whole and on screen', options, async (t) => {
  const screens = await everyScreen();
  await api(app, 'POST', '/projects', { name: 'Left edge' });
  await Promise.all([[390, 844], [1000, 700], [1400, 800]].map(async ([width, height]) => {
    const page = await open(t, '', { width, height });
    let opened = 0;
    for (const hash of screens) {
      await visit(page, hash);
      assert.equal(await page.locator('select, datalist, input[list]').count(), 0, `a control of the browser in ${hash}`);
      const controls = page.locator('[aria-haspopup]:visible');
      for (let i = 0; i < await controls.count(); i++) {
        const control = controls.nth(i);
        if (await control.evaluate((el) => el.tagName) === 'INPUT') { await control.focus(); await page.keyboard.press('ArrowDown'); }
        // On a canvas it may stand where the tools are, until it has the focus.
        else if (await control.evaluate((el) => !!el.dataset.handle)) { await control.focus(); await page.keyboard.press('Enter'); }
        // The “+” at the side of a step is there while the pointer is on its card.
        else { if (await control.evaluate((el) => el.classList.contains('step-beside'))) await control.locator('..').hover(); await control.click(); }
        const problem = await page.evaluate(() => {
          const popup = document.querySelector('.popup');
          if (!popup) return 'did not open';
          for (const animation of popup.getAnimations()) animation.finish();
          const { left, top, right, bottom } = popup.getBoundingClientRect();
          if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) return `off screen: ${[left, top, right, bottom]}`;
          const points = [[left + 8, top + 8], [right - 8, top + 8], [left + 8, bottom - 8], [right - 8, bottom - 8], [(left + right) / 2, (top + bottom) / 2]];
          return points.some(([x, y]) => !popup.contains(document.elementFromPoint(x, y))) ? 'covered' : null;
        });
        assert.equal(problem, null, `${width}px ${hash} ${await control.getAttribute('aria-label') || await control.getAttribute('id') || await control.textContent()}`);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.popup').count(), 0);
        opened++;
      }
    }
    assert.ok(opened > 30, `${opened} opened`);
  }));
});

test('lists and menus work with the keyboard, and only the top one closes', options, async (t) => {
  const mock = await create({ type: 'mock', name: 'Lists', slug: 'lists', method: 'GET', path: '/' });
  const page = await open(t, `#/endpoints/${mock.id}/behavior`);
  const focused = () => page.evaluate(() => [document.activeElement.getAttribute('aria-label'), document.activeElement.dataset.value]);
  const active = () => page.evaluate(() => { const el = document.getElementById(document.activeElement.getAttribute('aria-activedescendant')); return el && el.textContent.trim(); });

  // A menu: typing jumps, Escape gives the focus back.
  const tools = page.getByRole('button', { name: 'More for this mock' });
  await tools.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('m');
  assert.match(await page.evaluate(() => document.activeElement.textContent), /^M/);
  await page.keyboard.press('Escape');
  assert.equal((await focused())[0], 'More for this mock');

  await page.getByRole('button', { name: 'Call it' }).first().click();
  const verb = page.locator('#se-method');
  await verb.focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await active(), 'GET');
  // Nothing changes until it is picked, and the dialog stays.
  await page.keyboard.press('End');
  assert.equal(await active(), 'QUERY');
  await page.keyboard.press('Escape');
  assert.deepEqual([await page.locator('.popup').count(), await page.getByRole('dialog').count(), await verb.getAttribute('data-value')], [0, 1, 'GET']);
  // Typing opens it and finds: P, then again for the next one.
  await page.keyboard.press('p');
  assert.equal(await active(), 'POST');
  await page.keyboard.press('p');
  assert.equal(await active(), 'PUT');
  await page.keyboard.press('Enter');
  await becomes(() => verb.getAttribute('data-value'), 'PUT');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Tab');
  await becomes(() => verb.getAttribute('data-value'), 'POST');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'se-path');
  // A click elsewhere closes only the list, and does what it was meant for.
  await verb.click();
  await page.locator('#se-path').click();
  assert.deepEqual([await page.locator('.popup').count(), await page.getByRole('dialog').count()], [0, 1]);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog'));
});

test('a field with suggestions takes any text, and variables open at the caret', options, async (t) => {
  await api(app, 'POST', '/projects', { name: 'Billing' });
  await api(app, 'POST', '/projects', { name: 'Shipping' });
  const page = await open(t, '#/new/webhook');
  const project = field(page, 'Project');
  await project.fill('ship');
  assert.deepEqual(await page.getByRole('option').allTextContents(), ['Shipping']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await becomes(() => project.inputValue(), 'Shipping');
  await project.fill('Something new');
  assert.equal(await page.locator('.popup').count(), 0);
  await page.getByRole('button', { name: 'Show suggestions' }).click();
  await page.getByRole('option', { name: 'Billing' }).click();
  await becomes(() => project.inputValue(), 'Billing');

  await page.goto(`${app.adminUrl}/#/new/mock`);
  const body = page.locator('sd-json-editor textarea').first();
  await body.fill('');
  await types(page, body, '{"tenant":"{{request.headers.x-tenant-id');
  const list = page.getByRole('listbox', { name: 'Variables' });
  await list.waitFor();
  assert.match(await list.textContent(), /Complete your value.*request\.headers\.x-tenant-id.*Type after the final dot/s);
  const [caret, box] = await Promise.all([body.boundingBox(), list.boundingBox()]);
  assert.ok(box.x > caret.x + 100, 'it opens where the text is being typed');
  await page.keyboard.press('Enter');
  await becomes(() => body.inputValue(), '{"tenant":"{{request.headers.x-tenant-id}}');
  assert.equal(await list.count(), 0);
  // From the button, without having typed anything.
  await body.fill('');
  await page.getByRole('button', { name: 'Insert template variable' }).first().click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await list.count(), 0);
});

test('nothing overflows from 390 to 1280 pixels', options, async (t) => {
  const screens = await everyScreen();
  await Promise.all([[390, 844], [768, 1024], [1280, 800]].map(async ([width, height]) => {
    const page = await open(t, '', { width, height });
    for (const hash of screens) {
      await visit(page, hash);
      const wide = await page.evaluate(() => {
        const main = document.getElementById('main');
        return [document.documentElement.scrollWidth - innerWidth, main.scrollWidth - main.clientWidth];
      });
      assert.deepEqual(wide, [0, 0], `${width}px ${hash}`);
    }
  }));
  const phone = await open(t, screens.find((hash) => hash.endsWith('/traffic')), { width: 390, height: 844, locale: 'pt-BR' });
  await row(phone, 'a.b').first().click();
  await phone.getByRole('button', { name: 'Back to the list' }).click();
  await row(phone, 'a.b').first().waitFor();
  await phone.getByRole('navigation', { name: 'Main' }).last().getByRole('button', { name: 'More', exact: true }).click();
  await phone.getByRole('dialog').getByRole('link', { name: 'Settings' }).click();
  // Also in a browser set to another language.
  await phone.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
  assert.equal(await phone.evaluate(() => document.documentElement.lang), 'en');
});
