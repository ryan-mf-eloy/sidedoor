// Writing and running tests in the browser, from an empty workspace to a report.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { api, bootTestApp } from '../helpers.js';

const playwright = await import('playwright').catch(() => { try { return createRequire(import.meta.url)('playwright'); } catch { return null; } });
const options = { skip: playwright ? false : 'playwright is not installed', concurrency: true };
let app;
let browser;
let shop;
let base;
before(async () => {
  if (!playwright) return;
  app = await bootTestApp();
  app.config.ingestPort = app.ingestServer.address().port;
  shop = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
    if (req.url === '/orders') return json(201, { order: { id: 'ord_7', total: JSON.parse(body || '{}').total ?? 0 }, items: [{ sku: 'A' }], key: req.headers['x-key'] || null });
    if (req.url === '/orders/ord_7') return json(200, { id: 'ord_7' });
    if (req.url === '/slow') { setTimeout(() => json(200, {}), 5000).unref(); return undefined; }
    return json(404, { error: 'not found' });
  });
  await new Promise((resolve) => { shop.listen(0, '127.0.0.1', resolve); });
  base = `http://localhost:${shop.address().port}`;
  browser = await (playwright.chromium || playwright.default.chromium).launch();
});
after(async () => { if (browser) await browser.close(); if (shop) { shop.close(); shop.closeAllConnections(); } if (app) await app.close(); });

const ok = async (method, path, body) => { const { status, json } = await api(app, method, path, body); assert.equal(status, 200, JSON.stringify(json)); return json; };
// Each test has a workspace to itself, so that they can run at the same time.
async function place(name) { const { id } = await ok('POST', '/workspaces', { name, activate: false }); return id; }
async function open(t, hash, { width = 1440, height = 900, ...context } = {}) {
  const session = await browser.newContext({ locale: 'en-US', viewport: { width, height }, acceptDownloads: true, ...context });
  const page = await session.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.stack));
  page.on('console', (message) => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  t.after(async () => { await session.close(); assert.deepEqual(errors, []); });
  await page.goto(`${app.adminUrl}/${hash}`);
  await page.waitForSelector('#main h1');
  return page;
}
async function becomes(read, expected) {
  let last;
  for (let i = 0; i < 80; i++) { last = await read(); if (JSON.stringify(last) === JSON.stringify(expected)) return; await new Promise((r) => { setTimeout(r, 25); }); }
  assert.deepEqual(last, expected);
}
async function pick(control, option) { await control.click(); await control.page().getByRole('listbox').last().getByRole('option', { name: option }).first().click(); }
const menuItem = (page, name, more = {}) => page.getByRole('menu').getByRole('menuitem', { name, ...more });
const steps = (page) => page.locator('.step-row');
// Carries one step to a part of another: x and y go from 0 to 1.
async function carry(page, from, to, x, y, { drop = true } = {}) {
  await from.scrollIntoViewIfNeeded();
  const start = await from.boundingBox();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2 + 9, start.y + start.height / 2, { steps: 2 });
  const end = await to.boundingBox();
  await page.mouse.move(end.x + end.width * x, end.y + end.height * y, { steps: 4 });
  if (drop) await page.mouse.up();
}
const signs = (page) => page.locator('.step-row .sign:last-child .sr-only').allTextContents();

test('a test is written, run, corrected and kept', options, async (t) => {
  const ws = await place('Writing');
  const page = await open(t, `#/w/${ws}/tests`);
  await page.getByRole('heading', { name: 'Check your app from end to end' }).waitFor();
  await page.getByRole('button', { name: 'Start with an empty test' }).click();
  await page.getByRole('heading', { name: 'New test', exact: true }).waitFor();

  // Its request, and a first run before anything is saved.
  await page.getByRole('link', { name: 'Variables and data' }).click();
  await page.getByLabel('Value 1').fill(base);
  await page.getByRole('navigation', { name: 'Parts of this test' }).getByRole('link', { name: 'Steps' }).click();
  await pick(page.getByLabel('Method'), 'POST');
  await page.getByLabel('Address').fill('{{baseUrl}}/orders');
  await page.getByRole('button', { name: 'JSON', exact: true }).click();
  await page.locator('sd-json-editor textarea').first().fill('{ "total": 4990 }');
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await page.getByText('Status should be 200, but got 201').first().waitFor();
  await page.getByText('Got 201', { exact: true }).waitFor();
  assert.deepEqual(await signs(page), ['Failed']);

  // The answer is there to take checks and values from.
  await page.getByLabel('Expected value').first().fill('201');
  await page.locator('.tree').getByRole('button', { name: '"total"', exact: true }).click();
  await menuItem(page, 'Check this value').click();
  await page.locator('.tree').getByRole('button', { name: '"id"', exact: true }).first().click();
  await menuItem(page, 'Save it in a variable').click();
  await becomes(() => page.getByLabel('Expected value').nth(1).inputValue(), '4990');
  await becomes(() => page.getByLabel('Variable 1', { exact: true }).inputValue(), 'orderId');

  // Another step, with the value that was just saved.
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await menuItem(page, 'Request').click();
  await page.getByLabel('Address').click();
  await page.getByLabel('Address').fill('{{baseUrl}}/orders/');
  await page.keyboard.type('{{ord');
  await page.getByRole('option', { name: /orderId/ }).click();
  await becomes(() => page.getByLabel('Address').inputValue(), '{{baseUrl}}/orders/{{orderId}}');
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await becomes(() => signs(page), ['Passed', 'Passed']);

  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved at').waitFor();
  const { tests: [stored] } = await ok('GET', `/tests?workspace=${ws}`);
  const full = await ok('GET', `/tests/${stored.id}`);
  assert.deepEqual(full.steps.map((step) => [step.method, step.url]), [['POST', '{{baseUrl}}/orders'], ['GET', '{{baseUrl}}/orders/{{orderId}}']]);
  assert.deepEqual(full.steps[0].checks.map(({ on, path, value }) => [on, path, value]), [['status', undefined, 201], ['body', 'order.total', 4990]]);
  assert.deepEqual(full.steps[0].save[0], { name: 'orderId', on: 'body', path: 'order.id' });

  // Mistakes are named where they are, and nothing is sent.
  await page.getByLabel('Address').fill('');
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await page.getByText('Not run.').first().waitFor();
  await page.locator('.step-row', { hasText: 'Fix' }).waitFor();
  assert.equal(await page.getByLabel('Address').getAttribute('aria-invalid'), 'true');
  await page.getByRole('button', { name: 'Discard' }).click();
  await becomes(() => page.getByLabel('Address').inputValue(), '{{baseUrl}}/orders/{{orderId}}');

  // Leaving with changes asks first.
  await page.getByLabel('Address').fill('/x');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Dashboard' }).click();
  await page.getByRole('dialog').getByText('Leave without saving?').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await becomes(() => page.getByLabel('Address').inputValue(), '/x');
});

test('steps are grouped, moved, copied, turned off and removed', options, async (t) => {
  const ws = await place('Steps');
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Many', steps: [{ name: 'One', wait: 1 }, { name: 'Two', wait: 1 }] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`);
  const names = () => steps(page).locator('.step-name').allTextContents();
  await becomes(names, ['One', 'Two']);
  await steps(page).nth(1).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await becomes(names, ['Two', 'One']);
  await becomes(() => page.evaluate(() => document.activeElement.querySelector('.step-name').textContent), 'Two');
  await page.keyboard.press('ArrowDown');
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Duplicate').click();
  await becomes(names, ['Two', 'One', 'One']);

  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await menuItem(page, 'Loop').click();
  await page.getByRole('button', { name: 'For each', exact: true }).click();
  await page.getByLabel('List').fill('red, green');
  await page.getByRole('button', { name: 'Add step inside' }).click();
  await menuItem(page, 'Set values').click();
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.getByLabel('Name 1').fill('last');
  await page.getByLabel('Value 1').fill('{{item}}');
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await menuItem(page, 'Check values').click();
  await page.getByLabel('Name or path').fill('last');
  await page.getByLabel('Expected value').fill('green');
  await becomes(names, ['Two', 'One', 'One', 'For each of red, green', 'Set last', 'Check values']);

  await steps(page).nth(1).click();
  await page.getByRole('switch', { name: 'This step is on' }).click();
  await steps(page).nth(2).click();
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Remove').click();
  await becomes(names, ['Two', 'One', 'For each of red, green', 'Set last', 'Check values']);
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await becomes(() => signs(page), ['Passed', 'Passed', 'Passed', 'Passed']);
  // Dragged to another place, and one put in between.
  await carry(page, steps(page).nth(1), steps(page).nth(0), 0.5, 0.1);
  await becomes(names, ['One', 'Two', 'For each of red, green', 'Set last', 'Check values']);
  await steps(page).nth(1).click();
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Add before…').click();
  await menuItem(page, 'Wait', { exact: true }).click();
  await becomes(names, ['One', 'Wait 1 s', 'Two', 'For each of red, green', 'Set last', 'Check values']);
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Run up to here').click();
  await becomes(() => signs(page), ['Passed']);
  await steps(page).nth(1).click();
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Remove').click();
  // The menu of the test shows it the way it is written in a file.
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved at').waitFor();
  await page.getByRole('button', { name: 'More for this test' }).click();
  await menuItem(page, 'See as text').click();
  await page.getByRole('dialog').getByText('each: red, green').waitFor();
});

test('steps run at the same time: put side by side, with a rule for who may win', options, async (t) => {
  const ws = await place('Together');
  const buy = (name) => ({ name, request: `POST ${base}/orders`, body: { total: 1 }, checks: [{ status: 201 }] });
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Race', steps: [buy('Ana'), buy('Bo'), { name: 'Pause', wait: 1 }] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`);
  // Each lane from left to right, with what is in it from top to bottom.
  const lanes = () => page.locator('.lane').evaluateAll((all) => all.map((lane) => [...lane.querySelectorAll('.step-name')].map((el) => el.textContent)));
  await steps(page).nth(2).waitFor();
  // Shown while it is carried, given up with Escape, done when it is let go.
  await carry(page, steps(page).nth(1), steps(page).nth(0), 0.92, 0.5, { drop: false });
  await page.locator('.carried[data-side=right]').waitFor();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await lanes(), []);
  await carry(page, steps(page).nth(1), steps(page).nth(0), 0.92, 0.5);
  await becomes(lanes, [['Ana'], ['Bo']]);
  await carry(page, steps(page).nth(3), page.locator('.lane').nth(1).locator('.step-row'), 0.5, 0.9);
  await becomes(lanes, [['Ana'], ['Bo', 'Pause']]);

  // Another lane from the head of the block; the keyboard moves between and along them.
  await page.getByRole('button', { name: 'Add another lane' }).click();
  await menuItem(page, 'Wait', { exact: true }).click();
  await becomes(lanes, [['Ana'], ['Bo', 'Pause'], ['Wait 1 s']]);
  await page.locator('.lane').nth(2).locator('.step-row').focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await becomes(lanes, [['Ana'], ['Wait 1 s'], ['Bo', 'Pause']]);
  await page.keyboard.press('Alt+ArrowDown');
  await becomes(lanes, [['Ana'], ['Bo', 'Pause']]);
  await becomes(() => page.evaluate(() => document.activeElement.querySelector('.step-name').textContent), 'Wait 1 s');

  // One of the two may win. Both do here, so it says that this is wrong.
  await page.locator('.fork .pill').click();
  await page.getByRole('group', { name: 'Must pass' }).getByRole('button', { name: 'Exactly' }).click();
  assert.equal(await page.getByLabel('How many must pass').inputValue(), '1');
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await page.locator('#step-panel').getByText('2 of 2 passed, but it should be exactly 1').waitFor();
  await becomes(() => page.locator('.waterfall-row').count(), 3);
  await page.getByRole('group', { name: 'Must pass' }).getByRole('button', { name: 'Any' }).click();
  await page.getByRole('group', { name: 'Ends when' }).getByRole('button', { name: 'One passes' }).waitFor();
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await becomes(async () => (await signs(page))[0], 'Passed');
  // A bar of the picture leads to its step.
  await page.locator('button.waterfall-row').first().click();
  await becomes(() => page.getByLabel('Name of the step').inputValue(), 'Ana');

  // Out again, also from the menu. With no rule left, one lane is no block.
  await page.locator('.fork .pill').click();
  await page.getByRole('group', { name: 'Must pass' }).getByRole('button', { name: 'All' }).click();
  await steps(page).nth(1).click();
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Move…').click();
  await page.getByText('Where should “Ana” go?').waitFor();
  await page.getByRole('button', { name: 'Put it here' }).first().click();
  await becomes(lanes, []);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved at').waitFor();
  assert.deepEqual((await ok('GET', `/tests/${made.id}`)).steps.map((step) => step.name || step.type), ['Ana', 'Bo', 'Pause', 'wait']);
});

test('steps go into loops and lanes, by hand, from the menu and with the keyboard', options, async (t) => {
  const ws = await place('Places');
  const w = (name) => ({ name, wait: 1 });
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Places', steps: [w('A'), { name: 'Loop', group: [w('F'), w('G')], times: 7 }, { name: 'Race', together: [w('X'), [w('C'), w('D')]], passes: 'any', until: 'first' }, w('Z')] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`, { height: 1500 });
  const row = (name) => page.locator('.step-row', { has: page.locator('.step-name', { hasText: new RegExp(`^${name}$`) }) });
  const names = () => page.locator('.step-name').allTextContents();
  const inLoop = () => page.locator('.loop-body .step-name').allTextContents();
  const lanes = () => page.locator('.lane').evaluateAll((all) => all.map((lane) => [...lane.querySelectorAll('.step-name')].map((el) => el.textContent)));
  const focused = () => page.evaluate(() => { const name = document.activeElement.querySelector('.step-name'); return name && name.textContent; });
  await row('Z').waitFor();
  // Below the head of a loop is inside it, and the line between two cards is a place too.
  await carry(page, row('A'), row('Loop'), 0.5, 0.8);
  await becomes(inLoop, ['A', 'F', 'G']);
  await carry(page, row('A'), page.locator('.step-list > .flow-steps > li > .gap').last(), 0.2, 0.5);
  await becomes(names, ['Loop', 'F', 'G', 'Race', 'X', 'C', 'D', 'A', 'Z']);
  // How often a loop runs is seen although it has a name.
  await row('Loop').locator('.facts').getByText('7×').waitFor();

  // From the menu: each place shows itself; Escape gives up.
  await row('Z').click();
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Move…').click();
  await page.getByText('Where should “Z” go?').waitFor();
  await page.keyboard.press('Escape');
  await becomes(() => page.locator('.goes-here').count(), 0);
  await becomes(focused, 'Z');
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Move…').click();
  await page.locator('.lane').nth(1).getByRole('button', { name: 'Put it here' }).last().click();
  await becomes(lanes, [['X'], ['C', 'D', 'Z']]);
  await becomes(focused, 'Z');
  // With the keyboard, into the loop on the way.
  await row('A').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Alt+ArrowUp');
  await becomes(inLoop, ['F', 'G', 'A']);
  await becomes(focused, 'A');

  // A block with a rule stays whole beside another step.
  await page.keyboard.press('Alt+ArrowDown');
  await becomes(names, ['Loop', 'F', 'G', 'A', 'Race', 'X', 'C', 'D', 'Z']);
  await carry(page, row('Race'), row('A'), 0.92, 0.5);
  await becomes(async () => (await lanes())[0], ['A']);
  await row('Race').locator('.facts').getByText('any').waitFor();
  // The other ways to run it can be looked at: its lanes are still there afterwards.
  await row('Race').click();
  const way = page.getByRole('group', { name: 'How its steps run' });
  const race = () => page.locator('.fork .fork .lane').evaluateAll((all) => all.map((lane) => [...lane.querySelectorAll('.step-name')].map((el) => el.textContent)));
  await becomes(race, [['X'], ['C', 'D', 'Z']]);
  await way.getByRole('button', { name: 'In order' }).click();
  await becomes(race, []);
  await way.getByRole('button', { name: 'At the same time' }).click();
  await becomes(race, [['X'], ['C', 'D', 'Z']]);
  // Removed: the next card is chosen and has the focus.
  await row('X').click();
  await page.getByRole('button', { name: 'More for this step' }).click();
  await menuItem(page, 'Remove').click();
  await becomes(() => page.getByLabel('Name of the step').inputValue(), 'C');
  await becomes(focused, 'C');

  // More than there are cannot pass, and a list with nothing in it is no loop.
  await row('Race').click();
  await page.getByRole('group', { name: 'Must pass' }).getByRole('button', { name: 'Exactly' }).click();
  await page.getByLabel('How many must pass').fill('5');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.locator('#step-panel').getByText('Only 1 run here').waitFor();
  await page.getByText('Race › Must pass').waitFor();
  await way.getByRole('button', { name: 'For each' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.locator('#step-panel').getByText('What should it go through?').waitFor();
});

test('a finger chooses a card, and a lane that may fail is no failure', options, async (t) => {
  const ws = await place('Fingers');
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Fingers', steps: [{ together: [{ name: 'Good', request: `POST ${base}/orders`, body: { total: 1 }, checks: [{ status: 201 }] }, { name: 'Bad', request: `POST ${base}/orders`, body: { total: 1 }, checks: [{ status: 409 }] }], passes: 1 }] });
  await ok('POST', '/test-runs', { workspaceId: ws, testIds: [made.id], wait: true });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`, { hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const card = page.locator('.step-row', { hasText: 'Bad' });
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  await page.touchscreen.tap(box.x + box.width - 9, box.y + box.height / 2);
  await becomes(() => page.getByLabel('Name of the step').inputValue(), 'Bad');
  assert.equal(await page.getByRole('menu').count(), 0);
  await page.locator('#outcome .badge', { hasText: 'Did not pass, which is allowed here' }).waitFor();
  assert.equal(await page.locator('#outcome .badge.danger').count(), 0);
});

test('a step that uses what another one saves at the same time is marked', options, async (t) => {
  const ws = await place('Clash');
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Clash', steps: [{ together: [{ name: 'Makes it', request: `POST ${base}/orders`, body: {}, save: { orderId: 'body.order.id' } }, { name: 'Reads it', request: `GET ${base}/orders/{{orderId}}` }] }] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`);
  const marks = page.locator('.step-row .t-warning');
  await marks.first().waitFor();
  assert.equal(await page.locator('.step-row', { has: page.locator('.t-warning') }).locator('.step-name').textContent(), 'Reads it');
  // What a sign means is said when it is pointed at, without the browser's own help.
  await marks.first().hover();
  await page.locator('.tooltip', { hasText: 'Uses {{orderId}}, which “Makes it” saves at the same time' }).waitFor();
  await page.locator('.step-row', { hasText: 'Reads it' }).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await becomes(() => marks.count(), 0);
  // An explanation behind its sign, for a finger and a keyboard too.
  await page.locator('#step-panel .headed .tip').first().click();
  await page.locator('.tooltip', { hasText: 'What must be true for the answer.' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.tooltip').waitFor({ state: 'detached' });
});

test('a mock is steered and watched from a test', options, async (t) => {
  const ws = await place('Mocks');
  await ok('POST', '/endpoints', { workspaceId: ws, type: 'mock', name: 'Pay', slug: 'e2e-pay', method: 'POST', path: '/charges', scenarios: [{ name: 'Approved', status: 201, body: { id: 1 } }, { name: 'Declined', status: 402, body: {} }] });
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Steer', steps: [{ request: 'POST {{sidegate}}/e2e-pay/charges', body: { amount: 5 }, checks: [{ status: 402 }] }] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`);
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await menuItem(page, 'Change a mock').click();
  await page.getByLabel('Mock', { exact: true }).click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await becomes(() => page.getByLabel('Mock', { exact: true }).inputValue(), 'e2e-pay');
  await page.getByLabel('Response').click();
  await page.keyboard.press('ArrowDown');
  await page.getByRole('option', { name: /Declined/ }).click();
  await page.keyboard.press('Escape');
  await page.locator('.step-row').nth(1).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await page.getByRole('button', { name: 'Add step', exact: true }).click();
  await menuItem(page, 'Expect a call').click();
  await page.getByLabel('Which mock or webhook').fill('e2e-pay');
  await pick(page.getByLabel('Must be called'), 'exactly');
  await page.getByRole('button', { name: 'Add condition' }).click();
  await page.locator('[id$=where-0-key]').fill('amount');
  await page.locator('[id$=where-0-value]').fill('6');
  await page.getByLabel('Wait up to').fill('0.2');
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await page.getByText('Closest calls').waitFor();
  await becomes(() => signs(page), ['Passed', 'Passed', 'Failed']);
  await page.locator('[id$=where-0-value]').fill('5');
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await becomes(() => signs(page), ['Passed', 'Passed', 'Passed']);
  await page.getByRole('link', { name: 'Open the captured request' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
  await page.getByText('Declined').first().waitFor();
});

test('environments hold addresses and secrets, and the chosen one is used', options, async (t) => {
  const ws = await place('Environments');
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Env', steps: [{ request: 'POST {{baseUrl}}/orders', headers: { 'X-Key': '{{apiKey}}' }, checks: [{ 'body.key': { not_empty: true } }] }] });
  const page = await open(t, `#/w/${ws}/test-environments`);
  await page.getByRole('button', { name: 'New environment' }).click();
  await page.getByLabel('Value of variable 1').fill(base);
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.getByLabel('Name of variable 2').fill('apiKey');
  await page.getByLabel('Value of variable 2').fill('sk_very_secret');
  await page.getByRole('checkbox', { name: 'Secret' }).nth(1).check();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved at').waitFor();
  await becomes(() => page.getByLabel('Value of variable 2').inputValue(), '••••••••');
  // Changed next to it, the secret stays.
  await page.getByLabel('Name', { exact: true }).fill('My computer');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved at').waitFor();
  assert.equal(app.ctx.tests.store.environments(ws)[0].variables[1].value, 'sk_very_secret');

  await page.goto(`${app.adminUrl}/#/w/${ws}/tests/${made.id}`);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await becomes(() => signs(page), ['Passed']);
  assert.ok(!(await page.content()).includes('sk_very_secret'));
  await pick(page.getByRole('combobox', { name: 'Environment' }), 'None');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('"apiKey" has no value').first().waitFor();
});

test('tests are imported, run together, followed live and reported', options, async (t) => {
  const ws = await place('Import');
  const page = await open(t, `#/w/${ws}/tests`);
  await page.getByRole('button', { name: 'Import tests' }).click();
  const request = (name, path, status) => ({ name, request: { method: path === '/orders' ? 'POST' : 'GET', url: `{{host}}${path}` }, event: [{ listen: 'test', script: { exec: [`pm.response.to.have.status(${status});`, 'strange(1);'] } }] });
  await page.getByLabel('Paste it here').fill(JSON.stringify({ info: { name: 'Shop' }, variable: [{ key: 'host', value: base }], item: [{ name: 'Good', item: [request('Create', '/orders', 201)] }, { name: 'Bad', item: [request('Miss', '/nope', 200)] }, { name: 'Unwanted', item: [request('X', '/x', 200)] }] }));
  await page.getByRole('button', { name: 'Read it', exact: true }).click();
  await page.getByText('3 lines of script could not be turned into checks').waitFor();
  await page.getByRole('checkbox', { name: 'Unwanted' }).uncheck();
  await page.getByRole('button', { name: 'Create 2 tests' }).click();
  await page.getByRole('heading', { name: 'Shop' }).waitFor();
  await page.getByRole('button', { name: 'Run all' }).click();
  await page.getByText('1 passed').first().waitFor();
  await page.getByText('1 failed').first().waitFor();
  await page.getByText('Got 404', { exact: true }).waitFor();
  const results = page.getByRole('navigation', { name: 'Results' });
  await results.getByRole('button', { name: /Good/ }).click();
  await page.getByRole('heading', { name: 'Good' }).waitFor();
  for (const [name, start] of [['Page to share', '<!doctype html>'], ['For a CI server', '<?xml'], ['All data', '{']]) {
    await page.getByRole('button', { name: 'Report' }).click();
    const [file] = await Promise.all([page.waitForEvent('download'), menuItem(page, name).click()]);
    assert.ok(readFileSync(await file.path(), 'utf8').startsWith(start), name);
  }
  // Only what failed, and back in the list the state of each.
  await page.getByRole('button', { name: 'Run the failed ones' }).click();
  await page.waitForFunction(() => !document.querySelector('nav[aria-label=Results]') && document.querySelector('.results'));
  await page.getByRole('navigation', { name: 'You are here' }).getByRole('link', { name: 'Tests' }).click();
  await page.getByRole('button', { name: 'Failed (1)' }).click();
  await becomes(() => page.locator('.test-row .title').allTextContents(), ['Bad']);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Tests.*failing/ }).waitFor();
  await page.locator('nav.tabs').getByRole('link', { name: 'Runs' }).click();
  await becomes(() => page.locator('.test-row').count(), 2);
});

test('data is edited as a table, and the environment has the last word', options, async (t) => {
  const ws = await place('Data');
  await ok('POST', '/test-environments', { workspaceId: ws, name: 'Shop', variables: [{ name: 'baseUrl', value: base }] });
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Rows', variables: { baseUrl: 'http://127.0.0.1:9' }, steps: [{ request: 'POST {{baseUrl}}/orders', body: { total: '{{amount | number}}' }, checks: [{ status: 201 }, { 'body.order.total': '{{amount}}' }] }] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}/data`);
  await page.getByText('In Shop, these come from the environment instead: baseUrl').waitFor();
  await page.getByRole('button', { name: 'Add rows' }).click();
  await page.getByLabel('amount, row 2').fill('7');
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  await page.getByLabel('name, row 3').fill('none');
  await page.getByLabel('amount, row 3').fill('0');
  await page.getByText('Runs 3 times.').waitFor();
  // The keyboard alone: run, and the focus stays where it was.
  await page.keyboard.press('Control+Enter');
  await page.getByRole('navigation', { name: 'Parts of this test' }).getByRole('link', { name: 'Steps' }).click();
  await becomes(() => signs(page), ['Passed']);
  // Over, not only its first row: until then things still move.
  await page.getByRole('button', { name: 'Run without saving' }).waitFor();
  await pick(page.getByLabel('Result of the row'), /none/);
  await page.keyboard.press('Control+s');
  await page.getByText('Saved at').waitFor();
  assert.deepEqual((await ok('GET', `/tests/${made.id}`)).data, [{ name: 'small', amount: 100 }, { name: 'large', amount: 7 }, { name: 'none', amount: 0 }]);
  // Drafts leave no mark on the stored test.
  assert.equal((await ok('GET', `/tests?workspace=${ws}`)).tests[0].last, null);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await becomes(async () => ((await ok('GET', `/tests?workspace=${ws}`)).tests[0].last || {}).status, 'passed');
  await becomes(() => page.evaluate(() => document.activeElement.textContent), 'Run');
});

test('what an agent wrote says what it may do, and one click allows the rest', options, async (t) => {
  const ws = await place('Agents');
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'By an agent', steps: [{ request: `GET ${base}/health` }] });
  const env = await ok('POST', '/test-environments', { workspaceId: ws, name: 'Theirs', variables: [{ name: 'a', value: '1' }] });
  const { store } = app.ctx.tests;
  store.update(made.id, store.get(made.id), { places: ['https://api.example.com'], secrets: [] });
  store.updateEnvironment(env.id, store.environment(env.id), { places: [], secrets: [] });
  const page = await open(t, `#/w/${ws}/tests`);
  await page.getByText('by an agent', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'By an agent' }).click();
  await page.getByText('It may only send to this computer and to https://api.example.com, and it may use none of your secrets.').waitFor();
  await page.getByRole('button', { name: 'Allow everything' }).click();
  await page.getByText('An agent wrote this test.').waitFor({ state: 'detached' });
  assert.equal(store.get(made.id).limits, null);
  await page.goto(`${app.adminUrl}/#/w/${ws}/test-environments`);
  await page.getByText('An agent wrote this environment.').waitFor();
  await page.getByLabel('Value of variable 1').fill('2');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('An agent wrote this environment.').waitFor({ state: 'detached' });
  assert.equal(store.environment(env.id).limits, null);
});

test('a long run shows where it is and can be stopped', options, async (t) => {
  const ws = await place('Long');
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Long', steps: [{ name: 'Quick', wait: 1 }, { name: 'Long', wait: '30s' }, { name: 'Never', wait: 1 }] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await becomes(() => signs(page), ['Passed', 'Running']);
  await page.getByRole('button', { name: 'Stop' }).click();
  await becomes(() => signs(page), ['Passed', 'Failed', 'Not run']);
  await page.getByRole('button', { name: 'Run', exact: true }).waitFor();
});

test('captured requests become a test', options, async (t) => {
  const ws = await place('Captured');
  const hook = await ok('POST', '/endpoints', { workspaceId: ws, type: 'inspector', name: 'Seen', slug: 'e2e-seen' });
  for (const n of [1, 2]) await fetch(`${app.ingestUrl}/e2e-seen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: `order.paid.${n}` }) });
  const page = await open(t, `#/w/${ws}/endpoints/${hook.id}/traffic`);
  await page.locator('#feed .feed-row .tick').nth(1).waitFor();
  for (const n of [0, 1]) await page.locator('#feed .feed-row .tick').nth(n).click();
  await page.getByRole('button', { name: 'Make a test' }).click();
  await becomes(() => steps(page).locator('.step-name').allTextContents(), ['Send order.paid.1 to Seen', 'Send order.paid.2 to Seen']);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await becomes(() => signs(page), ['Passed', 'Passed']);
});

test('a change made elsewhere does not overwrite what is being written', options, async (t) => {
  const ws = await place('Conflict');
  const made = await ok('POST', '/tests', { workspaceId: ws, name: 'Shared', steps: [{ request: 'GET {{baseUrl}}/a' }] });
  const page = await open(t, `#/w/${ws}/tests/${made.id}`);
  await page.getByLabel('Address').fill('{{baseUrl}}/mine');
  await ok('PATCH', `/tests/${made.id}`, { steps: [{ request: 'GET {{baseUrl}}/theirs' }] });
  await page.getByText('This was changed somewhere else while you were editing.').waitFor();
  assert.equal(await page.getByLabel('Address').inputValue(), '{{baseUrl}}/mine');
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved at').waitFor();
  assert.equal((await ok('GET', `/tests/${made.id}`)).steps[0].url, '{{baseUrl}}/mine');
  // Untouched, it simply follows.
  await ok('PATCH', `/tests/${made.id}`, { steps: [{ request: 'GET {{baseUrl}}/again' }] });
  await becomes(() => page.getByLabel('Address').inputValue(), '{{baseUrl}}/again');
  await ok('DELETE', `/tests/${made.id}`);
});

test('the first environment changes nothing, and a failure is explained at the top', options, async (t) => {
  const ws = await place('Explained');
  const { id } = await ok('POST', '/tests', { workspaceId: ws, name: 'New test', variables: { baseUrl: base }, steps: [
    { name: 'Order', request: 'POST {{baseUrl}}/orders', body: { total: 5 }, checks: [{ status: 201 }] },
    { name: 'Read it', request: 'GET {{baseUrl}}/orders/ord_8', checks: [{ status: 200 }] },
  ] });
  const page = await open(t, `#/tests/${id}`);
  await page.locator('.step-row').first().click();
  await page.getByText(`Goes to ${base}/orders`).waitFor();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  // The step that failed opens by itself, with the reason above everything else.
  await page.getByText('Failed at “Read it”:').waitFor();
  await page.getByText(`Goes to ${base}/orders/ord_8`).waitFor();
  // Only the page scrolls, never the frame around it.
  const outside = () => page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
  await page.setViewportSize({ width: 390, height: 700 });
  assert.equal(await outside(), 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  // What was tried and thrown away is not shown as the state of the test.
  await page.getByLabel('Address').fill('{{baseUrl}}/orders/ord_7');
  await page.getByRole('button', { name: 'Run without saving' }).click();
  await page.getByText('Failed at “Read it”:').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByText('Failed at “Read it”:').waitFor();
  // Renamed where it stands.
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Name of the test').fill('Orders are kept');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Orders are kept', level: 1 }).waitFor();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await becomes(async () => (await ok('GET', `/tests/${id}`)).name, 'Orders are kept');
  await page.getByRole('button', { name: 'Add environment' }).first().click();
  await becomes(async () => (await ok('GET', `/tests?workspace=${ws}`)).environments.map((item) => [item.name, item.variables.map((one) => one.value)]), [['Local', [base]]]);
});

test('nothing is lost when things happen at the same moment', options, async (t) => {
  const ws = await place('At once');
  const { id } = await ok('POST', '/tests', { workspaceId: ws, name: 'At once', variables: { baseUrl: base }, data: [{ name: 'a', total: 1 }, { name: 'b', total: 2 }], steps: [{ request: 'POST {{baseUrl}}/orders', body: { total: 1 }, checks: [{ status: 201 }] }] });
  const page = await open(t, `#/w/${ws}/tests/${id}/data`);
  // Two cells before the page is drawn again.
  await page.getByLabel('name, row 2').waitFor();
  await page.evaluate(() => { for (const [label, value] of [['name, row 2', 'second'], ['total, row 2', '7']]) { const el = document.querySelector(`[aria-label="${label}"]`); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); } });
  await page.keyboard.press('Control+s');
  await page.getByText('Saved at').waitFor();
  assert.deepEqual((await ok('GET', `/tests/${id}`)).data, [{ name: 'a', total: 1 }, { name: 'second', total: 7 }]);
  // The run ends while the first answer about it is still on its way.
  let held = false;
  await page.route(/\/test-runs\/run-[^/?]+$/, async (route) => {
    if (held) return route.continue();
    held = true;
    const response = await route.fetch();
    const run = await response.json();
    await becomes(async () => ['passed', 'failed'].includes((await ok('GET', `/test-runs/${run.id}`)).status), true);
    await page.waitForTimeout(200);
    return route.fulfill({ response, json: { ...run, status: 'running', finishedAt: null, results: run.results.map((item) => ({ ...item, status: 'queued', durationMs: null })) } });
  });
  await page.evaluate((to) => { location.hash = to; }, `#/w/${ws}/tests`);
  await page.getByRole('button', { name: 'Run all' }).click();
  await page.getByText('2 passed').first().waitFor();
  await page.getByRole('button', { name: 'Run again' }).waitFor();
  assert.ok(held);
});
