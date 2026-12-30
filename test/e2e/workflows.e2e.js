// The canvas in the browser: building a workflow by hand, with the keyboard and on a
// phone, running it, and watching what others change on it.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { api, bootTestApp } from '../helpers.js';

const playwright = await import('playwright').catch(() => { try { return createRequire(import.meta.url)('playwright'); } catch { return null; } });
const options = { skip: playwright ? false : 'playwright is not installed', concurrency: true };
let app;
let browser;
before(async () => {
  if (!playwright) return;
  app = await bootTestApp();
  app.config.ingestPort = app.ingestServer.address().port;
  browser = await (playwright.chromium || playwright.default.chromium).launch();
});
after(async () => { if (browser) await browser.close(); if (app) await app.close(); });

const ok = async (method, path, body) => { const { status, json } = await api(app, method, path, body); assert.equal(status, 200, JSON.stringify(json)); return json; };
let places = 0;
// A workspace to itself with a mock that has two answers, and three tests.
async function place() {
  const n = ++places;
  const { id: workspaceId } = await ok('POST', '/workspaces', { name: `Canvas ${n}`, activate: false });
  const slug = `shop-${n}`;
  const mock = await ok('POST', '/endpoints', { type: 'mock', name: 'Shop', slug, workspaceId, method: 'POST', path: '/orders', scenarios: [{ name: 'Created', status: 201, body: { id: 'o-1' } }, { name: 'Refused', status: 409, body: {} }] });
  const make = (name, steps) => ok('POST', '/tests', { name, workspaceId, steps });
  const order = await make('Order', [{ request: `POST {{sidegate}}/${slug}/orders`, checks: [{ status: 201 }], save: { orderId: 'body.id' } }]);
  const next = await make('Next', [{ name: 'Knows the order', check: { 'variable.orderId': 'o-1' } }]);
  const report = await make('Report', [{ wait: 1 }]);
  return { workspaceId, slug, mock, order, next, report, workflow: (fields) => ok('POST', '/workflows', { name: 'Flow', workspaceId, ...fields }) };
}
async function open(t, hash, { width = 1440, height = 900, ...context } = {}) {
  const session = await browser.newContext({ locale: 'en-US', viewport: { width, height }, ...context });
  const page = await session.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  t.after(async () => { await session.close(); assert.deepEqual(errors, []); });
  await page.goto(`${app.adminUrl}/${hash}`);
  return page;
}
const card = (page, name) => page.locator('.board-card').filter({ has: page.locator('.board-name, .board-text', { hasText: new RegExp(`^${name}`) }) });
const center = async (locator) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
async function drag(page, from, to) {
  const [a, b] = [await center(from), Array.isArray(to) ? to : await center(to)];
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(...b, { steps: 4 });
  await page.mouse.up();
}
const saved = async (id, holds) => { for (let i = 0; i < 100; i++) { const found = await ok('GET', `/workflows/${id}`); if (holds(found)) return found; await new Promise((resolve) => { setTimeout(resolve, 50); }); } return assert.fail(`never saved: ${JSON.stringify((await ok('GET', `/workflows/${id}`)).links)}`); };
const status = (page, name, wanted) => page.waitForFunction(([label, value]) => [...document.querySelectorAll('.board-card')].some((el) => el.querySelector('.board-name') && el.querySelector('.board-name').textContent === label && el.classList.contains(value)), [name, wanted]);

test('a workflow is built on the canvas and run: tests, arrows, conditions', options, async (t) => {
  const here = await place();
  const page = await open(t, `#/w/${here.workspaceId}/workflows`);
  await page.getByRole('button', { name: /^From tests I choose/ }).click();
  await page.getByRole('checkbox', { name: 'Order' }).click();
  await page.getByRole('checkbox', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Create workflow' }).click();
  // What they call is there as well, with a line to it.
  await card(page, 'Shop').waitFor();
  assert.equal(await page.locator('.line.call').count(), 1);
  const id = new URL(page.url()).hash.match(/workflows\/([^?]+)/)[1];
  // From the dot below one test to the other: that one runs after it.
  await drag(page, card(page, 'Order').locator('.board-handle'), card(page, 'Next').locator('.board-title'));
  await page.getByRole('heading', { name: 'What runs after what' }).waitFor();
  assert.deepEqual((await saved(id, (flow) => flow.links.length === 1)).links.map((link) => link.when), ['passed']);
  // The same dot, clicked, offers what may follow; here a new test, which then opens beside it.
  await card(page, 'Order').locator('.board-handle').click();
  await page.getByRole('menuitem', { name: /^Tests…/ }).click();
  await page.getByRole('checkbox', { name: 'Report' }).click();
  await page.getByRole('button', { name: 'Add this one' }).click();
  await card(page, 'Report').waitFor();
  await page.getByRole('button', { name: /^After Order, if it passes: Report/ }).click();
  await page.locator('#side-when').click();
  await page.getByRole('option', { name: 'Only if it fails' }).click();
  await saved(id, (flow) => flow.links.some((link) => link.when === 'failed'));
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await status(page, 'Order', 'passed');
  await status(page, 'Next', 'passed');
  await status(page, 'Report', 'not_run');
  // The mock answers differently from now on, chosen here: the other way is taken.
  await card(page, 'Shop').locator('.board-row').first().click();
  await page.getByRole('radio', { name: /Refused/ }).click();
  await page.waitForFunction(() => document.querySelector('.board-card.endpoint .board-row').textContent.includes('409'));
  await page.keyboard.press('Control+Enter');
  await status(page, 'Order', 'failed');
  await status(page, 'Report', 'passed');
  await status(page, 'Next', 'not_run');
  await card(page, 'Order').locator('.board-title').click();
  await page.locator('#canvas-side').getByText('See everything it sent and got').click();
  await page.waitForURL(/test-runs/);
  await page.goBack();
  await card(page, 'Order').waitFor();
});

test('cards are moved, taken away and brought back, and stay where they were put', options, async (t) => {
  const here = await place();
  const flow = await here.workflow({ testIds: [here.order.id, here.next.id] });
  const page = await open(t, `#/workflows/${flow.id}`);
  const title = card(page, 'Order').locator('.board-title');
  await title.waitFor();
  const before_ = await title.boundingBox();
  const [x, y] = await center(title);
  await drag(page, title, [x + 160, y + 48]);
  const moved = await title.boundingBox();
  assert.ok(Math.abs(moved.x - before_.x - 160) <= 8 && Math.abs(moved.y - before_.y - 48) <= 8, JSON.stringify([before_, moved]));
  const at = (list, name) => list.nodes.find((node) => node.name === name || (list.tests[node.ref] || {}).name === name);
  const old = at(flow, 'Order');
  await saved(flow.id, (now) => at(now, 'Order').x !== old.x);
  await page.keyboard.press('Control+z');
  await saved(flow.id, (now) => at(now, 'Order').x === old.x && at(now, 'Order').y === old.y);
  await page.getByRole('button', { name: 'Redo' }).click();
  await saved(flow.id, (now) => at(now, 'Order').x !== old.x);
  // Away, and back again.
  await card(page, 'Next').locator('.board-title').click();
  await page.keyboard.press('Delete');
  await card(page, 'Next').waitFor({ state: 'detached' });
  await page.getByRole('status').or(page.locator('.toast')).getByRole('button', { name: 'Undo' }).click();
  await card(page, 'Next').waitFor();
  await saved(flow.id, (now) => now.nodes.length === flow.nodes.length);
  // A note, by a double click on the empty canvas.
  const box = await page.locator('#board').boundingBox();
  await page.mouse.dblclick(box.x + box.width - 60, box.y + box.height - 60);
  await page.getByRole('menuitem', { name: /^Note/ }).click();
  await page.keyboard.type('Read me first');
  await page.keyboard.press('Escape');
  await saved(flow.id, (now) => now.nodes.some((node) => node.text === 'Read me first'));
  // Several at once, with a frame around them.
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + 6, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 10, box.y + box.height - 10, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await page.getByRole('heading', { name: /^4 cards/ }).waitFor();
  await page.reload();
  await card(page, 'Read me first').waitFor();
});

test('a line from a test to a mock is a new step, changed and saved beside the canvas', options, async (t) => {
  const here = await place();
  const flow = await here.workflow({ nodes: [{ kind: 'test', ref: here.report.id }, { kind: 'endpoint', ref: here.mock.id }] });
  const page = await open(t, `#/workflows/${flow.id}`);
  await card(page, 'Shop').waitFor();
  await drag(page, card(page, 'Report').locator('.board-handle'), card(page, 'Shop').locator('.board-title'));
  await page.getByRole('menuitem', { name: /^Call it/ }).click();
  await page.locator('#step-panel').getByRole('heading', { name: 'Send a request' }).waitFor();
  assert.equal(await page.locator('.line.call').count(), 1);
  // It checks for anything below 400; made stricter here.
  const side = page.locator('#canvas-side');
  await side.locator('.check-row .value input').fill('200');
  await page.getByRole('button', { name: 'Save and run' }).first().click();
  await status(page, 'Report', 'failed');
  assert.deepEqual((await ok('GET', `/tests/${here.report.id}`)).steps.length, 2);
  await side.getByRole('button', { name: 'Report' }).click();
  await side.getByRole('heading', { name: 'Report' }).waitFor();
  // Leaving with changes that are not saved asks first.
  await card(page, 'Report').locator('.board-row').nth(1).click();
  await side.locator('.check-row .value input').fill('300');
  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await side.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Saved').first().waitFor();
});

test('values of a card keep what they are, and wait for a name', options, async (t) => {
  const here = await place();
  const wf = await here.workflow({ nodes: [{ test: here.order.id, values: { amount: 12, paid: true } }] });
  const page = await open(t, `#/workflows/${wf.id}?card=${wf.nodes[0].id}`);
  const side = page.locator('#canvas-side');
  await side.getByRole('button', { name: 'Add value' }).click();
  await page.waitForFunction(() => document.activeElement.getAttribute('aria-label') === 'Name 3');
  await page.keyboard.type('note');
  await side.getByRole('textbox', { name: /^Value/ }).nth(2).fill('late');
  await side.getByRole('textbox', { name: /^Value/ }).nth(1).fill('no');
  const { nodes } = await saved(wf.id, (found) => found.nodes[0].values.note === 'late' && found.nodes[0].values.paid === 'no');
  assert.deepEqual(nodes[0].values, { amount: 12, paid: 'no', note: 'late' });
});

test('everything on the canvas can be done with the keyboard', options, async (t) => {
  const here = await place();
  const flow = await here.workflow({ testIds: [here.order.id, here.next.id] });
  const page = await open(t, `#/workflows/${flow.id}`);
  await card(page, 'Order').waitFor();
  await card(page, 'Order').locator('.board-title').focus();
  await page.keyboard.press('Enter');
  await page.locator('.board-title[aria-pressed=true]').waitFor();
  const at = (now) => now.nodes.find((node) => node.ref === here.order.id);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await saved(flow.id, (now) => at(now).x === at(flow).x + 8 && at(now).y === at(flow).y + 40);
  // The dot below it is a button with a menu.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: /^Then run Next/ }).focus();
  await page.keyboard.press('Enter');
  await saved(flow.id, (now) => now.links.length === 1);
  await page.locator('.board-when').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Delete');
  await saved(flow.id, (now) => now.links.length === 0);
  await page.keyboard.press('Control+a');
  await page.getByRole('heading', { name: /^3 cards/ }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { name: 'This workflow' }).waitFor();
});

test('what an agent or another window changes appears on the canvas at once', options, async (t) => {
  const here = await place();
  const flow = await here.workflow({ testIds: [here.order.id] });
  const page = await open(t, `#/workflows/${flow.id}`);
  await card(page, 'Order').waitFor();
  const now = await ok('GET', `/workflows/${flow.id}`);
  await ok('PATCH', `/workflows/${flow.id}`, { nodes: [...now.nodes, { id: 'next', kind: 'test', ref: here.next.id }], links: [{ from: now.nodes[0].id, to: 'next' }] });
  await card(page, 'Next').waitFor();
  // Both change it in the same moment: neither is lost, and what the other did can be undone.
  let held = false;
  await page.route(/\/workflows\/[^/]+$/, async (route) => { if (route.request().method() === 'PATCH' && !held) { held = true; const late = await ok('GET', `/workflows/${flow.id}`); await ok('PATCH', `/workflows/${flow.id}`, { nodes: [...late.nodes, { id: 'theirs', kind: 'note', text: 'From the agent' }] }); } await route.continue(); });
  const spot = await center(card(page, 'Order').locator('.board-title'));
  await drag(page, card(page, 'Order').locator('.board-title'), [spot[0] + 80, spot[1]]);
  await card(page, 'From the agent').waitFor();
  await saved(flow.id, (item) => item.nodes.find((node) => node.ref === here.order.id).x === now.nodes[0].x + 80 && item.nodes.some((node) => node.id === 'theirs'));
  await page.keyboard.press('Control+z');
  await saved(flow.id, (item) => !item.nodes.some((node) => node.id === 'theirs') && item.nodes.find((node) => node.ref === here.order.id).x === now.nodes[0].x + 80);
  // A run that was started elsewhere is followed here.
  await ok('POST', '/test-runs', { workflowId: flow.id, workspaceId: here.workspaceId, wait: true });
  await status(page, 'Order', 'passed');
  // And a test that is gone says so.
  await api(app, 'DELETE', `/tests/${here.next.id}`);
  await page.locator('.board-card.gone').waitFor();
});

test('on a phone a workflow is a list, and each part opens in full', options, async (t) => {
  const here = await place();
  const flow = await here.workflow({ testIds: [here.order.id, here.next.id] });
  const page = await open(t, `#/workflows/${flow.id}`, { width: 390, height: 844 });
  await page.getByRole('button', { name: /^2 Next/ }).click();
  await page.getByRole('button', { name: 'Run it after…' }).click();
  await page.getByRole('menuitem', { name: 'Order' }).click();
  await saved(flow.id, (now) => now.links.length === 1);
  await page.getByRole('button', { name: 'Close the panel' }).click();
  await page.getByText('After Order, if it passes').waitFor();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText(/^Passed/).first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

test('the list of workflows shows, copies and deletes them, and has an example that runs', options, async (t) => {
  const here = await place();
  const page = await open(t, `#/w/${here.workspaceId}/workflows`);
  await page.getByRole('button', { name: /^A working example/ }).click();
  await card(page, 'Place an order').waitFor();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await status(page, 'Refund the order', 'passed');
  await page.getByRole('navigation').getByRole('link', { name: 'Workflows' }).first().click();
  await page.locator('.flow-card').waitFor();
  await page.getByRole('button', { name: /^More actions for Example/ }).click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await card(page, 'Place an order').waitFor();
  await page.getByRole('button', { name: 'More for this workflow' }).click();
  await page.getByRole('menuitem', { name: 'See as text' }).click();
  await page.getByRole('dialog').getByText('Place an order').first().waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'More for this workflow' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('button', { name: 'Delete workflow' }).click();
  await page.waitForURL(/workflows$/);
  await page.waitForFunction(() => document.querySelectorAll('.flow-card').length === 1);
});
