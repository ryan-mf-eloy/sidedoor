// Tests for agents: write them, run them, read what happened. A run that leaves
// this computer or uses stored secrets is a decision of the person.
import YAML from 'yaml';
import { bool, int, list, nullable, obj, oneOf, str, text } from '../lib/schema.js';
import { ApiError } from '../api/router.js';
import { crosses, isLocal, reaches } from '../api/reach.js';
import { allSteps, normalize, shortTest } from '../tests/definition.js';
import { planTests } from '../tests/importers.js';
import { ImportError } from '../lib/importers.js';
import { MASK } from '../lib/secrets.js';
import { hideCredentials } from '../tests/credentials.js';

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const OUTSIDE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
const DESTROY = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const WAIT_MS = 50_000;
const UNKNOWN = 'an address that is only known during the run';
const names = (description) => list(str({ maxLength: 200 }), { maxItems: 200, description });

const SYNTAX = `A test is { name, suite, tags, variables: {…}, data: [rows], timeout: "1m", retries, steps: […], cleanup: […] }. Steps:
{ request: "POST {{baseUrl}}/orders", headers, query, body: {…} | form | graphql, auth: { type: "bearer", token: "{{token}}" }, checks, save: { orderId: "body.id" }, retry: { within: "5s", every: "500ms" }, times, concurrency }
{ event: "stripe payment_intent.succeeded", to: "<slug of a webhook, or address>", secret, duplicates, shuffle, badSignatures, signedAgo: "10m", save: { eventId: "result.sent.id" } } sends a signed event
{ expect: "<slug>", method, path, where: [{ when: "body", key: "id", value: "{{orderId}}" }], exactly: 1, within: "5s", watch: "1s" } waits until a webhook or mock was called
{ mock: "<slug>", route: "POST /charges", respond: "<name of a response>" } or fail: 2 with status: 503, or reset: true changes a mock for the rest of the test
{ wait: "2s" }, { set: { a: 1 } }, { check: [{ "variable.a": 1 }] }, { websocket: "<slug or ws address>", messages: [{ send, expect }] }, { test: "<other test>" }, { group: [steps], each: [list], parallel }
checks is a list such as [{ status: 201 }, { "body.id": { exists: true } }, { "body.total": { ">": 10 } }, { "header.content-type": { contains: "json" } }, { time: { "<": 500 } }, { body: { matches: {…} } }]. Every step takes name, when, delay, continueOnFailure. {{sidegate}} is the address of the mocks; {{uuid}}, {{now}} and {{fake.email}} make values.`;

// A credential written into a test instead of a variable is not shown.
const IN_ADDRESS = /([?&][\w.-]{0,40}(?:token|api[-_]?key|secret|signature|password)[\w.-]{0,40}=)(?!\{\{)[^&#\s"']+/gi;
// A test in the short way of writing, as an agent may see it.
export const forAgent = (short) => JSON.parse(JSON.stringify(hideCredentials(short, () => MASK, { data: true })).replace(IN_ADDRESS, `$1${MASK}`));
const sourceOf = (test) => YAML.stringify(forAgent(shortTest(test)), { lineWidth: 0 });

function environmentOf(api, workspaceId, name) {
  const { store } = api.ctx.tests;
  const env = name ? store.environmentByName(workspaceId, name) : store.activeEnvironment(workspaceId);
  if (name && !env) throw new ApiError(400, `There is no environment "${name}"`, { environment: 'Not found' });
  return env;
}

const WORDS = /[A-Za-z_][\w-]*/g;
// Every word used in a template, anywhere in a value.
const inside = (value) => (typeof value === 'string' ? [...value.matchAll(/\{\{([^{}]*)\}\}/g)].flatMap(([, expression]) => expression.match(WORDS) || []) : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => [...inside(key), ...inside(item)]) : []);

// Everything a set of tests would call, as far as it can be known beforehand, and
// the secrets it would use, for the person to see. What turns out differently is
// stopped during the run (tests/service.js), so nothing depends on this being complete.
export function outlook(api, workspaceId, definitions, env, given = {}) {
  const places = new Set();
  const used = new Set();
  const unset = new Set();
  const items = env ? env.variables : [];
  const secrets = new Set(items.filter((item) => item.secret).map((item) => item.name));
  const base = Object.fromEntries(items.map((item) => [item.name, item.value]));
  let budget = 2000;
  const look = (definition, outer, stack) => {
    if (stack.includes(definition.name) || budget-- <= 0) return;
    const steps = [...allSteps(definition)];
    // A variable that is made from a secret is one too.
    const from = new Map([...items.filter((item) => !item.secret).map((item) => [item.name, item.value]), ...Object.entries(outer), ...Object.entries(definition.variables), ...(definition.data || []).slice(0, 200).flatMap((row) => Object.entries(row)), ...Object.entries(given)].map(([name, value]) => [name, inside(value)]));
    const reach = (name, seen = new Set()) => { if (secrets.has(name)) { used.add(name); return; } if (seen.has(name)) return; seen.add(name); for (const next of from.get(name) || []) reach(next, seen); };
    for (const name of inside({ steps: definition.steps, cleanup: definition.cleanup })) reach(name);
    for (const step of steps) for (const item of [...(step.checks || []), ...(step.save || []), ...(step.when ? [step.when] : [])]) if (item.on === 'variable') for (const name of String(item.path).match(WORDS) || []) reach(name);

    // Whatever is saved on the way could be anything.
    const later = new Set(['item', 'index', 'number']);
    for (const step of steps) { for (const item of step.save || []) later.add(item.name); if (step.type === 'set') for (const name of Object.keys(step.values || {})) later.add(name); if (step.as) later.add(step.as); if (step.type === 'test') later.add('*'); }
    for (const row of (definition.data && definition.data.length ? definition.data.slice(0, 200) : [{}])) {
      const known = { ...outer, ...definition.variables, ...row, ...given };
      const fixed = (name) => !later.has(name) && (!later.has('*') || Object.hasOwn(given, name)) && Object.hasOwn(known, name) && typeof known[name] !== 'object';
      const fill = (value, depth = 0) => String(value).replace(/\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g, (all, name) => (fixed(name) && depth < 5 ? fill(known[name], depth + 1) : all));
      const own = `http://127.0.0.1:${api.ctx.ingestPort}`;
      const add = (address) => {
        let url = fill(address).trim().replace(/^\{\{\s*sidegate\s*\}\}/, own);
        if (url.startsWith('/') && known.baseUrl) url = fill(known.baseUrl).replace(/\/$/, '') + url;
        url = url.replace(/^ws/i, 'http');
        if (!/^https?:\/\/[^/{}?#]+([/?#]|$)/i.test(url)) {
          const [, name] = /^[^/]*(?:\/\/)?[^/]*?\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/.exec(url) || [];
          if (name && !later.has(name) && !later.has('*') && !Object.hasOwn(known, name)) unset.add(name); else places.add(UNKNOWN);
          return;
        }
        for (const place of reaches(url, api)) places.add(place);
      };
      const slug = (value) => { const wanted = fill(value).trim(); return /^(https?|wss?):|\{\{/i.test(wanted) ? wanted : `${own}/${(api.ctx.store.db.prepare('SELECT slug FROM endpoints WHERE workspace_id=? AND (slug=? OR id=? OR name=? COLLATE NOCASE)').get(workspaceId, wanted, wanted, wanted) || { slug: wanted }).slug}`; };
      for (const step of steps) {
        if (step.enabled === false) continue;
        if (step.type === 'request') add(step.url);
        if (step.type === 'event') add(slug(step.to));
        if (step.type === 'websocket') add(slug(step.url));
        if (step.type === 'test') { const other = /\{\{/.test(step.test) ? null : api.ctx.tests.store.get(step.test) || api.ctx.tests.store.byName(workspaceId, step.test); if (other && other.workspaceId === workspaceId) look(other, { ...known, ...step.values }, [...stack, definition.name]); else places.add(UNKNOWN); }
      }
    }
  };
  for (const definition of definitions) look(definition, base, []);
  return { places: [...places], secrets: [...used], unset: [...unset] };
}
const allowed = (places) => (places.includes(UNKNOWN) ? ['*'] : places);

function chosen(api, args) {
  const workspaceId = api.workspace(args.workspaceId);
  if (args.test) return { workspaceId, definitions: [checked(args.test)] };
  const { testIds, names: byName, suites, tags } = args;
  for (const id of testIds || []) { const test = api.ctx.tests.store.get(id); if (!test || test.workspaceId !== workspaceId) throw new ApiError(404, 'Test not found'); }
  return { workspaceId, definitions: api.ctx.tests.select(workspaceId, { testIds, names: byName, suites, tags }) };
}
function checked(input) {
  const { value, problems } = normalize(input);
  if (problems) { const [where, message] = Object.entries(problems)[0]; throw new ApiError(400, `${where}: ${message}`, problems); }
  return value;
}
// Agents hand over secrets as variables of an environment, not inside a test.
const literalSecret = (definition) => sourceOf(definition).includes(MASK);
const need = ({ places, secrets }) => [...(places.length ? ['external'] : []), ...(secrets.length ? ['secrets:write'] : [])];
const effectsOf = ({ places, secrets }) => [...(places.length ? ['Leaves this machine'] : []), ...(secrets.length ? [`Uses the stored ${secrets.length === 1 ? 'secret' : 'secrets'} ${secrets.join(', ')}`] : [])];

const failures = (steps, out = []) => {
  for (const step of steps || []) {
    if (step.status !== 'failed') continue;
    if (step.children) failures(step.children, out);
    else out.push({ step: step.name, untrusted: { message: step.message, checks: (step.checks || []).filter((check) => !check.passed), closest: step.near, request: step.request, response: step.response && { ...step.response, body: step.response.body && step.response.body.slice(0, 4000) } } });
  }
  return out.slice(0, 10);
};
const runView = (run) => ({ id: run.id, status: run.status, label: run.label, trigger: run.trigger, environment: run.environment, total: run.total, passed: run.passed, failed: run.failed, startedAt: run.startedAt, durationMs: run.durationMs });
async function outcome(api, runId) {
  const run = await api.call('GET', `/test-runs/${runId}`);
  const bad = run.results.filter((result) => result.status === 'failed').slice(0, 10);
  const details = await Promise.all(bad.map((result) => api.call('GET', `/test-results/${result.id}`)));
  if (details.length) api.taint();
  return { ...runView(run), tests: run.results.slice(0, 200).map(({ id, testId, name, row, status, message, durationMs }) => ({ resultId: id, testId, name, ...(row ? { row } : {}), status, ...(message ? { untrusted: { message } } : {}), durationMs })), ...(details.length ? { failures: details.map((result) => ({ test: result.name, ...(result.row ? { row: result.row } : {}), steps: failures([...result.steps, ...result.cleanup]) })) } : {}) };
}

export const testTools = [
  {
    name: 'list_tests', scopes: ['read'], annotations: READ, title: 'Tests and their last result',
    description: 'End-to-end tests of a workspace with their last result, and the environments they can run in. With testId, one test written out in full.',
    routes: ['GET /tests', 'GET /tests/:id', 'GET /tests/:id/source'], input: obj({ workspaceId: str(), testId: str(), search: str() }),
    async run({ workspaceId, testId, search }, api) {
      if (testId) { const test = await api.call('GET', `/tests/${testId}`); return { id: test.id, version: test.version, name: test.name, source: sourceOf(test) }; }
      const { tests, environments, environmentId } = await api.call('GET', '/tests', { query: { workspace: api.workspace(workspaceId) } });
      return {
        tests: tests.filter((test) => !search || `${test.name} ${test.suite} ${test.tags.join(' ')}`.toLowerCase().includes(search.toLowerCase())).slice(0, 500).map(({ last, recent, ...test }) => ({ ...test, last: last && { status: last.status, at: last.startedAt, runId: last.runId }, recent })),
        environments: environments.map((env) => ({ id: env.id, name: env.name, active: env.id === environmentId, variables: env.variables.map((item) => ({ name: item.name, ...(item.secret ? { secret: true } : { value: item.value }) })) })),
      };
    },
  },
  {
    name: 'save_test', scopes: ['build'], annotations: WRITE, title: 'Write a test',
    description: `Creates a test, or changes the one with testId (only the fields given are replaced). checkOnly reads it without saving. fromRequestIds makes a test from captured requests instead. Run it afterwards with run_tests. ${SYNTAX}`,
    routes: ['POST /tests', 'PATCH /tests/:id', 'POST /tests/check', 'POST /tests/from-requests'],
    input: obj({ workspaceId: str(), testId: str(), test: { type: 'object', description: 'The test, or the fields to change' }, checkOnly: bool(), fromRequestIds: list(str(), { maxItems: 50 }) }),
    needs: ({ fromRequestIds }) => (fromRequestIds ? ['read:payload'] : []),
    needsFor: (args, api) => { const found = savedOutlook(args, api); return found ? need(found) : []; },
    guard(args, api) {
      const found = savedOutlook(args, api);
      if (!found || (!found.places.length && !found.secrets.length)) return null;
      const does = [found.places.length && `sends to ${found.places.join(', ')}`, found.secrets.length && `uses ${found.secrets.join(', ')}`].filter(Boolean).join(' and ');
      return { title: `Save a test that ${does}`, summary: `“${found.definition.name}” ${does} whenever it runs`, effects: ['Nothing is sent now', ...(found.everyMinutes ? ['It runs by itself, on the schedule you gave it'] : [])], destination: found.places.join(', ') || null, state: found.definition, always: crosses(found.places) };
    },
    async run({ workspaceId, testId, test, checkOnly, fromRequestIds }, api) {
      if (fromRequestIds) {
        for (const id of fromRequestIds) await api.call('GET', `/requests/${id}`);
        const made = await api.call('POST', '/tests/from-requests', { body: { requestIds: fromRequestIds, ...(test && test.name ? { name: String(test.name) } : {}) } });
        api.taint();
        return { id: made.id, name: made.name, source: sourceOf(made) };
      }
      if (!test) throw new ApiError(400, 'Give a test', { test: 'Required' });
      if (checkOnly) { const { problems, definition } = await api.call('POST', '/tests/check', { body: { definition: test } }); return problems ? { valid: false, problems } : { valid: true, source: sourceOf(definition) }; }
      if (test.every !== undefined || test.everyMinutes != null) throw new ApiError(400, 'A schedule is set by the person, in Sidegate under Tests', { every: 'Not for agents' });
      const saved = testId ? await api.call('PATCH', `/tests/${testId}`, { body: test }) : await api.call('POST', '/tests', { body: { ...test, workspaceId: api.workspace(workspaceId) } });
      return { id: saved.id, version: saved.version, name: saved.name, source: sourceOf(saved), ...(literalSecret(saved) ? { warning: 'This test has a credential written into it. Keep it as a secret variable of an environment instead.' } : {}) };
    },
  },
  {
    name: 'run_tests', scopes: ['run'], annotations: OUTSIDE, title: 'Run tests',
    description: `Runs stored tests, chosen by id, name, suite or tag (all of them when nothing is chosen), or a test given here without saving it. Waits up to ${WAIT_MS / 1000} seconds and returns the result with every failed step: what was expected, what came, the request and the answer. A longer run goes on; read it with get_test_run.`,
    routes: ['POST /test-runs', 'GET /test-runs/:id', 'GET /test-results/:id'],
    input: obj({ workspaceId: str(), testIds: names('Ids from list_tests'), names: names('Names of tests'), suites: names('Every test of these suites'), tags: names('Every test with one of these tags'), test: { type: 'object', description: 'A test to run without saving it, see save_test' }, environment: str({ description: 'Name of the environment; the active one when left out' }), variables: { type: 'object', description: 'Values that win over those of the test and the environment' }, bail: bool() }),
    needsFor: (args, api) => { const { workspaceId, definitions } = chosen(api, args); return need(outlook(api, workspaceId, definitions, environmentOf(api, workspaceId, args.environment), args.variables)); },
    guard(args, api) {
      const { workspaceId, definitions } = chosen(api, args);
      const env = environmentOf(api, workspaceId, args.environment);
      const found = outlook(api, workspaceId, definitions, env, args.variables);
      if (!found.places.length && !found.secrets.length) return null;
      const what = definitions.length === 1 ? `the test “${definitions[0].name}”` : `${definitions.length} tests`;
      return { title: `Run ${what}${found.places.length ? ` against ${found.places.join(', ')}` : ''}`, summary: `Runs ${what}${env ? ` in ${env.name}` : ''}${found.places.length ? `, which sends to ${found.places.join(', ')}` : ''}`, effects: effectsOf(found), destination: found.places.join(', ') || null, state: [definitions.map(({ steps, cleanup, variables, data }) => [steps, cleanup, variables, data]), env && env.variables.map((item) => [item.name, item.secret ? 'secret' : item.value])], always: crosses(found.places) };
    },
    async run({ workspaceId, test, ...options }, api) {
      const selected = chosen(api, { workspaceId, test, ...options });
      const { places, secrets } = outlook(api, selected.workspaceId, selected.definitions, environmentOf(api, selected.workspaceId, options.environment), options.variables);
      const run = await api.call('POST', '/test-runs', { body: { ...options, workspaceId: selected.workspaceId, ...(test ? { definition: test } : {}), destinations: allowed(places), secrets } });
      let timer;
      await Promise.race([api.ctx.tests.wait(run.id), new Promise((resolve) => { timer = setTimeout(resolve, WAIT_MS); })]);
      clearTimeout(timer);
      const done = await outcome(api, run.id);
      return ['queued', 'running'].includes(done.status) ? { ...done, next: 'Still running. Call get_test_run with this id' } : done;
    },
  },
  {
    name: 'get_test_run', scopes: ['read'], annotations: READ, title: 'What a run did',
    description: 'With runId, the result of each test and the failed steps. With resultId, every step of one test with its request and answer. Without either, the latest runs, also of one test (testId).',
    routes: ['GET /test-runs', 'GET /test-runs/:id', 'GET /test-results/:id'], input: obj({ runId: str(), resultId: str(), testId: str(), workspaceId: str(), limit: int(1, 100) }),
    needs: ({ runId, resultId }) => (runId || resultId ? ['read:payload'] : []),
    async run({ runId, resultId, testId, workspaceId, limit = 20 }, api) {
      if (resultId) { const { steps, cleanup, ...result } = await api.call('GET', `/test-results/${resultId}`); api.taint(); return { ...result, untrusted: { steps, cleanup } }; }
      if (runId) return outcome(api, runId);
      return { runs: (await api.call('GET', '/test-runs', { query: { workspace: api.workspace(workspaceId), limit, ...(testId ? { test: testId } : {}) } })).map(runView) };
    },
  },
  {
    name: 'import_tests', scopes: ['build'], annotations: WRITE, title: 'Import tests',
    description: 'Creates tests from a Postman, Insomnia, Hoppscotch or Bruno file, an OpenAPI description, a HAR recording, a .http file or curl commands. Common assertions become checks. preview shows what would be created. split makes one test per folder, per request, or of the whole collection.',
    routes: ['POST /tests/import/preview', 'POST /tests/import'], input: obj({ workspaceId: str(), text: text(), preview: bool(), suite: str({ maxLength: 120 }), split: oneOf(['folder', 'request', 'collection']), names: names('Only these tests') }, ['text']),
    needsFor: (args, api) => need(importOutlook(args, api)),
    guard(args, api) {
      const found = importOutlook(args, api);
      if (!found.places.length && !found.secrets.length) return null;
      const does = [found.places.length && `send to ${found.places.slice(0, 20).join(', ')}`, found.secrets.length && `use ${found.secrets.join(', ')}`].filter(Boolean).join(' and ');
      return { title: `Import tests that ${does.slice(0, 200)}`, summary: `They ${does} whenever they run`, effects: ['Nothing is sent now'], destination: found.places.slice(0, 20).join(', ') || null, always: crosses(found.places) };
    },
    async run({ preview, workspaceId, names: only, ...body }, api) {
      if (preview) { const plan = await api.call('POST', '/tests/import/preview', { body }); return { kind: plan.label, tests: plan.tests.map((test) => ({ name: test.name, steps: test.steps.map((step) => step.name || step.type) })), environments: plan.environments.map((env) => env.name), warnings: plan.warnings }; }
      const made = await api.call('POST', '/tests/import', { body: { ...body, ...(only ? { names: only } : {}), workspaceId: api.workspace(workspaceId), unscheduled: true } });
      return { ...made, environments: made.environments.map(({ id, name }) => ({ id, name })) };
    },
  },
  {
    name: 'save_test_environment', scopes: ['build'], annotations: WRITE, title: 'Environment of tests',
    description: 'Creates or changes a set of variables that tests run with, such as the address of your app. active makes it the one that is used by default. Mark credentials with secret: true; they are never shown again. Given variables replace the old ones of the same name; the others stay.',
    routes: ['POST /test-environments', 'PATCH /test-environments/:id', 'PUT /test-environments/active'],
    input: obj({ workspaceId: str(), environmentId: str(), name: str({ maxLength: 120 }), variables: list(obj({ name: str({ minLength: 1, maxLength: 100 }), value: {}, secret: bool() }, ['name', 'value']), { maxItems: 200 }), active: nullable(bool()) }),
    needs: ({ variables = [] }) => (variables.some((item) => item.secret) ? ['secrets:write'] : []),
    needsFor: (args, api) => (environmentPlaces(args, api).length ? ['external'] : []),
    // A new address could be where a stored secret is sent the next time.
    guard(args, api) { const places = environmentPlaces(args, api); return places.length ? { title: 'Change where tests send to', summary: `Points the tests of this environment to ${places.join(', ')}`, effects: ['Nothing is sent now'], destination: places.join(', '), always: crosses(places) } : null; },
    async run({ workspaceId, environmentId, name, variables = [], active }, api) {
      const workspace = api.workspace(workspaceId);
      const old = environmentId ? ownEnvironment(api, environmentId) : null;
      const kept = old ? old.variables.filter((item) => !variables.some((other) => other.name === item.name)) : [];
      const next = [...kept, ...variables.map((item) => { const before = old && old.variables.find((other) => other.name === item.name); return { ...item, ...(before && before.secret ? { secret: true } : {}) }; })];
      const env = old ? await api.call('PATCH', `/test-environments/${old.id}`, { body: { ...(name ? { name } : {}), variables: next } }) : await api.call('POST', '/test-environments', { body: { name: name || 'Local', variables: next, workspaceId: workspace } });
      if (active) await api.call('PUT', '/test-environments/active', { body: { id: env.id, workspaceId: env.workspaceId } });
      return { id: env.id, name: env.name, variables: env.variables.map((item) => ({ name: item.name, ...(item.secret ? { secret: true } : { value: item.value }) })) };
    },
  },
  {
    name: 'delete_tests', scopes: ['delete'], annotations: DESTROY, title: 'Delete tests',
    description: 'Deletes tests, an environment, or the record of a run.', routes: ['DELETE /tests/:id', 'DELETE /test-environments/:id', 'DELETE /test-runs/:id'],
    input: obj({ testIds: names('Ids of tests'), environmentId: str(), runId: str() }),
    async guard({ testIds = [], environmentId, runId }, api) {
      const list_ = await Promise.all(testIds.map((id) => api.call('GET', `/tests/${id}`)));
      const env = environmentId ? ownEnvironment(api, environmentId) : null;
      const what = [...list_.map((test) => test.name), ...(env ? [`the environment ${env.name}`] : []), ...(runId ? ['the record of a run'] : [])];
      if (!what.length) throw new ApiError(400, 'Say what to delete: testIds, environmentId or runId');
      return { title: what.length === 1 ? `Delete ${what[0]}` : `Delete ${what.length} items`, summary: `Delete ${what.join(', ')}`, effects: ['Cannot be undone'], always: what.length > 20 };
    },
    async run({ testIds = [], environmentId, runId }, api) {
      for (const id of testIds) await api.call('DELETE', `/tests/${id}`);
      if (environmentId) await api.call('DELETE', `/test-environments/${environmentId}`);
      if (runId) await api.call('DELETE', `/test-runs/${runId}`);
      return { ok: true };
    },
  },
];

function ownEnvironment(api, id) {
  const env = api.ctx.tests.store.environment(id);
  if (!env || !api.inside(env.workspaceId)) throw new ApiError(404, 'Environment not found');
  return env;
}
function savedOutlook({ workspaceId, testId, test, checkOnly, fromRequestIds }, api) {
  if (!test || checkOnly || fromRequestIds) return null;
  const old = testId ? api.ctx.tests.store.get(testId) : null;
  if (testId && (!old || !api.inside(old.workspaceId))) throw new ApiError(404, 'Test not found');
  const definition = checked(old ? { ...Object.fromEntries(Object.entries(old).filter(([key]) => !['id', 'workspaceId', 'version', 'position', 'createdAt', 'updatedAt', 'nextRunAt'].includes(key))), ...test } : test);
  const workspace = old ? old.workspaceId : api.workspace(workspaceId);
  const found = outlook(api, workspace, [definition], environmentOf(api, workspace));
  needAddress(found);
  return { ...found, definition, everyMinutes: old && old.everyMinutes };
}
// Where it leads could not be told to the person, and would be decided later.
function needAddress({ unset }) {
  if (unset.length) throw new ApiError(400, `The address of a step uses {{${unset[0]}}}, which has no value. Give it one in the test, or in an environment with save_test_environment`, { [`variables.${unset[0]}`]: 'Required' });
}
function importOutlook({ text: source, suite, split, preview, workspaceId, names: only }, api) {
  if (preview) return { places: [], secrets: [] };
  try {
    const plan = planTests(source, { suite, split });
    const workspace = api.workspace(workspaceId);
    const active = environmentOf(api, workspace);
    // They run in the environment that comes along, or in the one that is there.
    const tests = plan.tests.filter((test) => !only || only.includes(test.name));
    const all = [plan.environments[0], active].filter(Boolean).map((env) => outlook(api, workspace, tests, env));
    const seen = all.length ? all : [outlook(api, workspace, tests, null)];
    return { places: [...new Set([...seen.flatMap((item) => item.places), ...plan.environments.flatMap((env) => addressesIn(env.variables))])], secrets: [...new Set(seen.flatMap((item) => item.secrets))] };
  } catch (error) { if (error instanceof ImportError) throw new ApiError(400, error.message, { text: error.message }); throw error; }
}
// Addresses and names of hosts outside this computer, wherever they stand in a value.
function addressesIn(variables) {
  const out = new Set();
  const visit = (value) => {
    if (value && typeof value === 'object') { for (const item of Object.values(value)) visit(item); return; }
    const text = String(value ?? '').trim();
    const url = /^(https?|wss?):\/\//i.test(text) ? text.replace(/^ws/i, 'http') : /^(?:[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:]+\])(?::\d+)?(?:\/\S*)?$/i.test(text) ? `http://${text}` : null;
    if (!url || isLocal(url)) return;
    try { out.add(new URL(url).origin); } catch { out.add(UNKNOWN); }
  };
  for (const item of variables) if (!item.secret) visit(item.value);
  return [...out];
}
function environmentPlaces({ environmentId, variables = [] }, api) {
  const old = environmentId ? ownEnvironment(api, environmentId) : null;
  const outside = addressesIn(variables);
  const plain = variables.filter((item) => !item.secret);
  const changed = plain.some((item) => { const before = old && old.variables.find((other) => other.name === item.name); return !before || JSON.stringify(before.value) !== JSON.stringify(item.value); });
  // Where secrets are kept, any other value may decide where they go.
  const risky = old && old.variables.some((item) => item.secret) && changed && plain.some((item) => !(typeof item.value === 'string' && isLocal(item.value)) && !['number', 'boolean'].includes(typeof item.value));
  return [...new Set([...outside, ...(risky && !outside.length ? ['somewhere else than before'] : [])])];
}
