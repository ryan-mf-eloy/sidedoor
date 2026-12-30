// Demo data loader. `npm run seed` populates the database with a realistic set
// of webhooks, mock servers, scenarios, rules and captured requests so the UI is
// immediately explorable. `npm run reset` (or `--reset`) clears everything first.
import './lib/quiet.js';
import { loadConfig } from './config.js';
import { backupDb, openDb } from './db.js';
import { acquireLock } from './lib/instanceLock.js';
import { Store } from './store.js';
import { presetFor } from './lib/hmac.js';
import { defaultAuth, defaultHmac, defaultRate } from './store.js';
import { TestStore } from './tests/store.js';
import { normalize } from './tests/definition.js';
import { WorkflowStore } from './workflows/store.js';
import { Connections } from './workflows/map.js';
import { checkedWorkflow, laidOut } from './api/workflowRoutes.js';

const config = loadConfig();
let release;
try { release = acquireLock(config.dbPath); }
catch (error) {
  // eslint-disable-next-line no-console
  console.error(error.message);
  process.exit(1);
}
const db = openDb(config.dbPath);
const store = new Store(db);
const reset = process.argv.includes('--reset');

function clearAll() {
  for (const t of ['workflows', 'test_runs', 'tests', 'test_environments', 'requests', 'match_rules', 'scenarios', 'endpoints', 'projects', 'funnel_history', 'workspaces']) {
    db.exec(`DELETE FROM ${t}`);
  }
  db.exec("UPDATE funnel_state SET active=0, since=NULL, base_url=NULL, region=NULL, machine=NULL, last_error=NULL WHERE id=1");
}

function rid(len = 10) {
  const c = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < len; i++) s += c[Math.floor(Math.random() * c.length)];
  return s;
}
const STRIPE_EVENTS = [
  { type: 'charge.succeeded', obj: 'charge', amount: 4990 },
  { type: 'payment_intent.succeeded', obj: 'payment_intent', amount: 12900 },
  { type: 'charge.refunded', obj: 'charge', amount: 2500 },
  { type: 'invoice.payment_failed', obj: 'invoice', amount: 8900 },
  { type: 'customer.subscription.updated', obj: 'subscription', amount: 0 },
];

function stripeBody(i, now) {
  const ev = STRIPE_EVENTS[i % STRIPE_EVENTS.length];
  const pfx = ev.obj === 'charge' ? 'ch_' : ev.obj === 'payment_intent' ? 'pi_' : ev.obj === 'invoice' ? 'in_' : 'sub_';
  return {
    id: 'evt_' + rid(12), object: 'event', api_version: '2024-06-20', created: Math.floor(now / 1000), type: ev.type, livemode: true,
    data: { object: { id: pfx + rid(12), object: ev.obj, amount: ev.amount, currency: 'brl', status: ev.type.includes('failed') ? 'requires_payment_method' : 'succeeded', customer: 'cus_' + rid(8) } },
  };
}

function seedWebhook(wsId, projectId, { name, slug, provider, signed }, count, makeReq) {
  const hmac = defaultHmac();
  if (signed) {
    hmac.enabled = true; hmac.provider = provider; hmac.secret = 'whsec_' + rid(24);
    const p = presetFor(provider); hmac.algo = p.algo; hmac.header = p.header; hmac.encoding = p.encoding;
  }
  const id = store.createEndpoint({ workspaceId: wsId, projectId, type: 'inspector', name, slug, config: { auth: defaultAuth(), hmac, rate: defaultRate(), rules: [], ruleMatch: 'all' } });
  const now = Date.now();
  for (let i = 0; i < count; i++) {
    const r = makeReq(i, now);
    store.insertRequest({ endpointId: id, ...r });
  }
  db.prepare('UPDATE endpoints SET request_count=?, last_activity=? WHERE id=?').run(count, now - 9000, id);
  return id;
}

function seedMock(wsId, projectId, def, scenarios, rules, reqCount) {
  const auth = defaultAuth();
  if (def.auth && def.auth.type !== 'none') { auth.enabled = true; auth.method = def.auth.type; auth.token = def.auth.value || ''; }
  const id = store.createEndpoint({ workspaceId: wsId, projectId, type: 'mock', name: def.name, slug: def.slug, method: def.method, path: def.path, mode: def.mode || 'single', config: { auth, hmac: defaultHmac(), rate: defaultRate(), rules: [], ruleMatch: 'all' } });
  const scObjs = scenarios.map((sc, i) => store.addScenario(id, { ...sc, active: i === 0, headers: sc.headers || { 'Content-Type': 'application/json' }, body: typeof sc.body === 'string' ? sc.body : JSON.stringify(sc.body, null, 2) }));
  for (const r of rules) {
    const thenSc = scObjs[r.thenIndex];
    store.addMatchRule(id, { when: r.when, key: r.key, op: r.op, value: r.value, then: thenSc ? thenSc.id : null });
  }
  const now = Date.now();
  // A day of traffic, denser towards now.
  const ago = (i) => 1_800_000 + Math.round(22 * 3_600_000 * (i / reqCount) ** 1.4);
  for (let i = reqCount - 1; i >= 0; i--) { // oldest first, like real traffic
    const sc = scObjs[i % 5 === 0 && scObjs.length > 1 ? 1 : 0];
    const body = def.method === 'GET' ? null : JSON.stringify({ amount: [1990, 4990, 12900, 25000, 8990][i % 5], currency: 'brl', source: 'tok_' + rid(8), description: 'Order #' + (10230 + i) });
    store.insertRequest({
      endpointId: id, method: def.method, path: def.path, status: sc.status, ip: '191.' + (180 + (i * 7) % 40) + '.' + (10 + (i * 13) % 200) + '.' + (20 + (i * 3) % 180),
      size: (body ? body.length : 0) + 412, receivedAt: now - ago(i), eventLabel: sc.name, scenarioId: sc.id, contentType: 'application/json',
      headers: def.method === 'GET' ? { Authorization: 'Bearer usr_tok_' + rid(8), Accept: 'application/json' } : { 'Content-Type': 'application/json', Authorization: 'Bearer sk_live_' + rid(6) + '...', 'Idempotency-Key': 'idem_' + rid(10) },
      query: {}, body, responseStatus: sc.status, responseHeaders: sc.headers || { 'Content-Type': 'application/json' },
      responseBody: typeof sc.body === 'string' ? sc.body : JSON.stringify(sc.body, null, 2), outcome: 'mock',
    });
  }
  db.prepare('UPDATE endpoints SET request_count=?, last_activity=? WHERE id=?').run(reqCount, now - 1800000, id);
  return id;
}

// All of them in an order, with what they call.
function seedWorkflow(workspaceId, tests) {
  const ctx = { store, config, ingestPort: config.ingestPort, tests: { store: tests } };
  const [first, refused, amounts, events] = ['A charge is created', 'A refused card is explained', 'Amounts are accepted', 'Repeated events arrive signed'];
  const value = checkedWorkflow(ctx, workspaceId, {
    name: 'Payments, from charge to event', description: 'Everything that has to work before a release.',
    nodes: [first, amounts, refused, events, { note: 'Refused cards are only worth a look when charging works at all.', color: 'yellow' }],
    links: [{ from: first, to: amounts }, { from: first, to: refused }, { from: amounts, to: events }, { from: refused, to: events, when: 'always' }],
  });
  new WorkflowStore(store).create(workspaceId, laidOut(value, new Connections(ctx, workspaceId), { all: true, show: value.nodes.filter((node) => node.kind === 'test').map((node) => node.id) }));
}
// Tests of the mocks above, so that they work without an app to test.
function seedTests(workspaceId) {
  const tests = new TestStore(store);
  const token = store.getEndpointBySlug('mock-payments').config.auth.token;
  tests.createEnvironment(workspaceId, { name: 'Local', variables: [{ name: 'paymentsUrl', value: '{{sidegate}}/mock-payments/v1' }, { name: 'paymentsKey', value: token, secret: true }] });
  const auth = { type: 'bearer', token: '{{paymentsKey}}' };
  const charge = (amount, checks, more = {}) => ({ request: 'POST {{paymentsUrl}}/charges', auth, body: { amount, currency: 'brl' }, checks, ...more });
  for (const definition of [
    { name: 'A charge is created', suite: 'Payments', tags: ['smoke'], description: 'The main path, from the request to what the provider received.', steps: [charge(4990, [{ status: 200 }, { 'body.paid': true }, { 'body.id': { regex: '^ch_' } }, { time: { '<': 1000 } }], { name: 'Charge the card', save: { chargeId: 'body.id' } }), { name: 'The provider was asked once', expect: 'mock-payments', method: 'POST', where: [{ when: 'body', key: 'amount', value: '4990' }], exactly: 1 }] },
    { name: 'A refused card is explained', suite: 'Payments', tags: ['smoke'], steps: [{ name: 'The next cards are refused', mock: 'mock-payments', respond: 'Card declined' }, charge(4990, [{ status: 402 }, { 'body.error.code': 'card_declined' }], { name: 'Try to charge' })] },
    { name: 'Amounts are accepted', suite: 'Payments', data: [{ name: 'small', amount: 100 }, { name: 'usual', amount: 4990 }, { name: 'large', amount: 999900 }], steps: [charge('{{amount | number}}', [{ status: 200 }])] },
    { name: 'Repeated events arrive signed', suite: 'Webhooks', tags: ['webhooks'], steps: [{ name: 'Send the same event three times', event: 'stripe payment_intent.succeeded', to: 'stripe-prod', duplicates: 2 }, { name: 'All three have a valid signature', expect: 'stripe-prod', signature: 'valid', exactly: 3 }] },
  ]) tests.create(workspaceId, normalize(definition).value);
  seedWorkflow(workspaceId, tests);
}

function run() {
  if (reset) {
    const saved = backupDb(db, config.dbPath, 'reset');
    if (saved) console.log(`Previous data saved to ${saved}`);
    clearAll();
  }
  if (store.listEndpoints({}).length > 0 && !reset) {
    console.log('Database already has endpoints. Use `npm run reset` to reseed from scratch.');
    return;
  }

  // Workspaces
  let sidegate = store.listWorkspaces()[0];
  if (!sidegate) sidegate = store.createWorkspace({ name: 'Sidegate', icon: 'box', color: '#edecec' });
  else store.updateWorkspace(sidegate.id, { name: 'Sidegate', icon: 'box', color: '#edecec' });
  store.createWorkspace({ name: 'Acme Payments', icon: 'zap', color: '#238636' });
  store.createWorkspace({ name: 'Staging', icon: 'flask', color: '#d69a3c' });
  store.setActiveWorkspace(sidegate.id);

  const wsId = sidegate.id;
  const gateway = store.createProject(wsId, 'Payments Gateway');
  const integ = store.createProject(wsId, 'Partner Integrations');

  seedWebhook(wsId, gateway.id, { name: 'Stripe Webhooks', slug: 'stripe-prod', provider: 'stripe', signed: true }, 9, (i, now) => {
    const body = stripeBody(i, now); const bs = JSON.stringify(body);
    return { method: 'POST', path: '/stripe-prod', status: 200, ip: '54.187.174.' + (100 + i), size: bs.length + 438, receivedAt: now - (9 - i) * 41000, eventLabel: body.type, contentType: 'application/json', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Stripe/1.0 (+https://stripe.com/docs/webhooks)', 'Stripe-Signature': 't=' + Math.floor(now / 1000) + ',v1=' + rid(32) }, query: {}, body: JSON.stringify(body, null, 2), responseStatus: 200, responseBody: '{"received":true}', outcome: 'captured', signature: 'valid' };
  });

  seedWebhook(wsId, gateway.id, { name: 'PagSeguro Notifications', slug: 'pagseguro', provider: 'custom', signed: true }, 4, (i, now) => {
    const body = { notificationCode: rid(20).toUpperCase(), notificationType: 'transaction', status: [3, 4, 7][i % 3] }; const bs = JSON.stringify(body);
    return { method: 'POST', path: '/pagseguro', status: 200, ip: '177.72.' + (10 + i) + '.4', size: bs.length + 300, receivedAt: now - 240000 - (4 - i) * 90000, eventLabel: 'transaction.updated', contentType: 'application/json', headers: { 'Content-Type': 'application/json', 'X-Signature': rid(40) }, query: {}, body: JSON.stringify(body, null, 2), responseStatus: 200, responseBody: '{"received":true}', outcome: 'captured', signature: 'valid' };
  });

  seedWebhook(wsId, integ.id, { name: 'GitHub Events', slug: 'gh-events', provider: 'github', signed: true }, 5, (i, now) => {
    const ev = ['push', 'pull_request', 'issues', 'check_run', 'release'][i];
    const body = { action: 'opened', repository: { full_name: 'acme/api', private: true }, sender: { login: 'dev-' + rid(4) } }; const bs = JSON.stringify(body);
    return { method: 'POST', path: '/gh-events', status: 200, ip: '140.82.115.' + (1 + i), size: bs.length + 400, receivedAt: now - 3600000 - (5 - i) * 120000, eventLabel: ev, contentType: 'application/json', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': ev, 'X-Hub-Signature-256': 'sha256=' + rid(64) }, query: {}, body: JSON.stringify(body, null, 2), responseStatus: 200, responseBody: '{"received":true}', outcome: 'captured', signature: 'valid' };
  });

  seedWebhook(wsId, null, { name: 'Twilio SMS', slug: 'twilio', provider: 'custom', signed: false }, 3, (i, now) => {
    const body = { MessageSid: 'SM' + rid(30), MessageStatus: 'delivered', To: '+551199' + rid(6) }; const bs = JSON.stringify(body);
    return { method: 'POST', path: '/twilio', status: 200, ip: '54.172.60.' + (i + 1), size: bs.length + 200, receivedAt: now - 2 * 86400000 - i * 3600000, eventLabel: 'message.delivered', contentType: 'application/x-www-form-urlencoded', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': rid(28) }, query: {}, body: JSON.stringify(body, null, 2), responseStatus: 200, responseBody: '{"received":true}', outcome: 'captured', signature: 'skipped' };
  });

  seedMock(wsId, gateway.id, { name: 'Payments API', slug: 'mock-payments', method: 'POST', path: '/v1/charges', mode: 'single', auth: { type: 'bearer', value: 'sk_test_' + rid(20) } },
    [
      { name: 'Success', status: 200, delay: 0, body: { id: 'ch_' + rid(8), object: 'charge', status: 'succeeded', amount: 4990, currency: 'brl', paid: true } },
      { name: 'Card declined', status: 402, delay: 140, body: { error: { type: 'card_error', code: 'card_declined', decline_code: 'insufficient_funds', message: 'Your card has insufficient funds.' } } },
      { name: 'Gateway timeout', status: 504, delay: 5000, headers: { 'Content-Type': 'text/plain' }, body: 'Gateway Timeout' },
    ],
    [
      { when: 'header', key: 'X-Test-Scenario', op: 'equals', value: 'decline', thenIndex: 1 },
      { when: 'body', key: 'amount', op: '>', value: '1000000', thenIndex: 2 },
    ], 64);

  seedMock(wsId, integ.id, { name: 'Auth Service', slug: 'mock-auth', method: 'GET', path: '/me', mode: 'sequence', auth: { type: 'none' } },
    [
      { name: 'Authorized', status: 200, delay: 0, body: { user: { id: 'usr_' + rid(6), email: 'dev@local', role: 'admin' }, token_valid: true } },
      { name: 'Unauthorized', status: 401, delay: 0, body: { error: 'invalid_token', message: 'Token has expired' } },
    ], [], 28);

  seedTests(wsId);

  console.log('Seeded 3 workspaces, 2 projects, 6 endpoints, 4 tests, a workflow and captured requests.');
  console.log('Active workspace: Sidegate. Run the app with `npm start`.');
}

run();
db.close();
release();
