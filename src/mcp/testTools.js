// Tests for agents: write them, run them, read what happened. A run that leaves
// this computer or uses stored secrets is a decision of the person.
import YAML from 'yaml';
import { bool, int, list, nullable, obj, oneOf, str, text } from '../lib/schema.js';
import { ApiError } from '../api/router.js';
import { crosses } from '../api/reach.js';
import { normalize, shortTest } from '../tests/definition.js';
import { planTests } from '../tests/importers.js';
import { ImportError } from '../lib/importers.js';
import { MASK } from '../lib/secrets.js';
import { fillGaps, hasCredentials, hideCredentials } from '../tests/credentials.js';
import { UNKNOWN, outlook, placesIn } from '../tests/outlook.js';

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const OUTSIDE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
const DESTROY = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
export const WAIT_MS = 50_000;
const names = (description) => list(str({ maxLength: 200 }), { maxItems: 200, description });

const SYNTAX = `A test is { name, suite, tags, variables: {…}, data: [rows], timeout: "1m", retries, steps: […], cleanup: […] }. Steps:
{ request: "POST {{baseUrl}}/orders", headers, query, body: {…} | form | graphql, auth: { type: "bearer", token: "{{token}}" }, checks, save: { orderId: "body.id" }, retry: { within: "5s", every: "500ms" }, times, concurrency }
{ event: "stripe payment_intent.succeeded", to: "<slug of a webhook, or address>", secret, duplicates, shuffle, badSignatures, signedAgo: "10m", save: { eventId: "result.sent.id" } } sends a signed event
{ expect: "<slug>", method, path, where: [{ when: "body", key: "id", value: "{{orderId}}" }], exactly: 1, within: "5s", watch: "1s" } waits until a webhook or mock was called
{ mock: "<slug>", route: "POST /charges", respond: "<name of a response>" } or fail: 2 with status: 503, or reset: true changes a mock for the rest of the test
{ wait: "2s" }, { set: { a: 1 } }, { check: [{ "variable.a": 1 }] }, { websocket: "<slug or ws address>", messages: [{ send, expect }] }, { test: "<other test>" }, { group: [steps], times: 3 } or each: [list]
{ together: [step, [step, step], …], passes: 1 } runs steps at the same time; a list in it runs one after another. passes: "all" (usual), "any" or how many exactly, for races; until: "first" or "failure" ends the others; stagger: "200ms"; concurrency. A group with times and parallel: true runs its rounds at the same time and takes the same words
checks is a list such as [{ status: 201 }, { "body.id": { exists: true } }, { "body.total": { ">": 10 } }, { "header.content-type": { contains: "json" } }, { time: { "<": 500 } }, { body: { matches: {…} } }]. Every step takes name, when, delay, continueOnFailure. {{sidegate}} is the address of the mocks; {{uuid}}, {{now}} and {{fake.email}} make values.`;

// A test in the short way of writing, as an agent may see it: credentials that are
// written into it are not shown.
export const forAgent = (short) => hideCredentials(short, () => MASK, { numbers: true });
const sourceOf = (test) => YAML.stringify(forAgent(shortTest(test)), { lineWidth: 0 });

export function environmentOf(api, workspaceId, name) {
  const { store } = api.ctx.tests;
  const env = name ? store.environmentByName(workspaceId, name) : store.activeEnvironment(workspaceId);
  if (name && !env) throw new ApiError(400, `There is no environment "${name}"`, { environment: 'Not found' });
  return env;
}

export const allowed = (places) => (places.includes(UNKNOWN) ? ['*'] : places);
// What later runs of something an agent saves may do: what the person is asked now.
// credentials: some that the person wrote are inside, which stays a question.
const limitsOf = ({ places, secrets, written }) => ({ places: allowed(places), secrets, ...(written ? { credentials: true } : {}) });
export const theirs = (test) => !test.limits || !!test.limits.credentials;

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
export const literalSecret = (definition) => hasCredentials(shortTest(definition));
export const need = ({ places, secrets, written }) => [...(places.length ? ['external'] : []), ...(secrets.length || written ? ['secrets:write'] : [])];
export const effectsOf = ({ places, secrets, written }) => [...(places.length ? ['Leaves this machine'] : []), ...(secrets.length ? [`Uses the stored ${secrets.length === 1 ? 'secret' : 'secrets'} ${secrets.join(', ')}`] : []), ...(written ? ['Uses credentials that are written into the tests, with values the agent chose'] : [])];
// Everything a run would do that is for the person to decide.
function runOutlook(api, args) {
  const { workspaceId, definitions } = chosen(api, args);
  const env = environmentOf(api, workspaceId, args.environment);
  // Credentials inside a test of the person go where its variables say.
  const written = (Object.keys(args.variables || {}).length > 0 || !!(env && env.limits)) && definitions.some((test) => test.id && theirs(test) && literalSecret(test));
  return { workspaceId, definitions, env, ...outlook(api, workspaceId, definitions, env, args.variables), written };
}

const failures = (steps, out = []) => {
  for (const step of steps || []) {
    if (step.status !== 'failed') continue;
    if (step.children) failures(step.children, out);
    else out.push({ step: step.name, untrusted: { message: step.message, checks: (step.checks || []).filter((check) => !check.passed), closest: step.near, request: step.request, response: step.response && { ...step.response, body: step.response.body && step.response.body.slice(0, 4000) } } });
  }
  return out.slice(0, 10);
};
const runView = (run) => ({ id: run.id, status: run.status, label: run.label, trigger: run.trigger, environment: run.environment, total: run.total, passed: run.passed, failed: run.failed, startedAt: run.startedAt, durationMs: run.durationMs });
export async function outcome(api, runId) {
  const run = await api.call('GET', `/test-runs/${runId}`);
  const bad = run.results.filter((result) => result.status === 'failed').slice(0, 10);
  const details = await Promise.all(bad.map((result) => api.call('GET', `/test-results/${result.id}`)));
  if (details.length) api.taint();
  return { ...runView(run), tests: run.results.slice(0, 200).map(({ id, testId, nodeId, name, row, status, message, durationMs }) => ({ resultId: id, ...(nodeId ? { card: nodeId } : {}), testId, name, ...(row ? { row } : {}), status, ...(message ? { untrusted: { message } } : {}), durationMs })), ...(details.length ? { failures: details.map((result) => ({ test: result.name, ...(result.row ? { row: result.row } : {}), steps: failures([...result.steps, ...result.cleanup]) })) } : {}) };
}

export const testTools = [
  {
    name: 'list_tests', scopes: ['read'], annotations: READ, title: 'Tests and their last result',
    description: 'End-to-end tests of a workspace with their last result, and the environments they can run in. With testId, one test written out in full.',
    routes: ['GET /tests', 'GET /tests/:id'], input: obj({ workspaceId: str(), testId: str(), search: str() }),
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
      if (!found || (!found.places.length && !found.secrets.length && !found.written)) return null;
      const does = [found.places.length && `sends to ${found.places.join(', ')}`, found.secrets.length && `uses ${found.secrets.join(', ')}`, found.written && 'uses the credentials that are written into it'].filter(Boolean).join(' and ');
      // Without the ids of steps, which are new whenever it is read.
      return { title: `Save a test that ${does}`, summary: `“${found.definition.name}” ${does} whenever it runs`, effects: ['Nothing is sent now', ...(found.everyMinutes ? ['It runs by itself, on the schedule you gave it'] : [])], destination: found.places.join(', ') || null, state: [shortTest(found.definition), found.places, found.secrets], always: crosses(found.places) };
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
      const found = savedOutlook({ workspaceId, testId, test }, api);
      const { id: _id, ...body } = found.definition;
      const saved = testId ? await api.call('PATCH', `/tests/${testId}`, { body, limits: limitsOf(found) }) : await api.call('POST', '/tests', { body: { ...body, workspaceId: api.workspace(workspaceId) }, limits: limitsOf(found) });
      return { id: saved.id, version: saved.version, name: saved.name, source: sourceOf(saved), ...(literalSecret(saved) ? { warning: 'This test has a credential written into it. Keep it as a secret variable of an environment instead.' } : {}) };
    },
  },
  {
    name: 'run_tests', scopes: ['run'], annotations: OUTSIDE, title: 'Run tests',
    description: `Runs stored tests, chosen by id, name, suite or tag (all of them when nothing is chosen), or a test given here without saving it. Waits up to ${WAIT_MS / 1000} seconds and returns the result with every failed step: what was expected, what came, the request and the answer. A longer run goes on; read it with get_test_run.`,
    routes: ['POST /test-runs', 'GET /test-runs/:id', 'GET /test-results/:id'],
    input: obj({ workspaceId: str(), testIds: names('Ids from list_tests'), names: names('Names of tests'), suites: names('Every test of these suites'), tags: names('Every test with one of these tags'), test: { type: 'object', description: 'A test to run without saving it, see save_test' }, environment: str({ description: 'Name of the environment; the active one when left out' }), variables: { type: 'object', description: 'Values that win over those of the test and the environment' }, bail: bool() }),
    needsFor: (args, api) => need(runOutlook(api, args)),
    guard(args, api) {
      const found = runOutlook(api, args);
      const { definitions, env } = found;
      if (!found.places.length && !found.secrets.length && !found.written) return null;
      const what = definitions.length === 1 ? `the test “${definitions[0].name}”` : `${definitions.length} tests`;
      return { title: `Run ${what}${found.places.length ? ` against ${found.places.join(', ')}` : ''}`, summary: `Runs ${what}${env ? ` in ${env.name}` : ''}${found.places.length ? `, which sends to ${found.places.join(', ')}` : ''}`, effects: effectsOf(found), destination: found.places.join(', ') || null, state: [definitions.map(shortTest), env && env.variables.map((item) => [item.name, item.secret ? 'secret' : item.value])], always: crosses(found.places) };
    },
    async run({ workspaceId, test, ...options }, api) {
      const { places, secrets, ...selected } = runOutlook(api, { workspaceId, test, ...options });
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
      const made = await api.call('POST', '/tests/import', { body: { ...body, ...(only ? { names: only } : {}), workspaceId: api.workspace(workspaceId), unscheduled: true }, limits: limitsOf(importOutlook({ ...body, names: only, workspaceId }, api)) });
      return { ...made, environments: made.environments.map(({ id, name }) => ({ id, name })) };
    },
  },
  {
    name: 'save_test_environment', scopes: ['build'], annotations: WRITE, title: 'Environment of tests',
    description: 'Creates or changes a set of variables that tests run with, such as the address of your app. active makes it the one that is used by default. Mark credentials with secret: true; they are never shown again. Given variables replace the old ones of the same name; the others stay.',
    routes: ['POST /test-environments', 'PATCH /test-environments/:id', 'PUT /test-environments/active'],
    input: obj({ workspaceId: str(), environmentId: str(), name: str({ maxLength: 120 }), variables: list(obj({ name: str({ minLength: 1, maxLength: 100 }), value: {}, secret: bool() }, ['name', 'value']), { maxItems: 200 }), active: nullable(bool()) }),
    needsFor: (args, api) => environmentChange(args, api).scopes,
    guard: (args, api) => environmentChange(args, api).guard,
    async run({ workspaceId, environmentId, name, variables = [], active }, api) {
      const change = environmentChange({ workspaceId, environmentId, name, variables, active }, api);
      const { old, next, limits } = change;
      const env = old ? await api.call('PATCH', `/test-environments/${old.id}`, { body: { ...(name ? { name } : {}), variables: next }, limits }) : await api.call('POST', '/test-environments', { body: { name: name || 'Local', variables: next, workspaceId: change.workspaceId }, limits });
      if (change.activates) await api.call('PUT', '/test-environments/active', { body: { id: env.id, workspaceId: env.workspaceId } });
      const { id: current } = api.ctx.tests.store.activeEnvironment(env.workspaceId) || {};
      return { id: env.id, name: env.name, active: current === env.id, variables: env.variables.map((item) => ({ name: item.name, ...(item.secret ? { secret: true } : { value: item.value }) })), ...(current === env.id ? {} : { next: 'Tests run in it when you name it in run_tests. active: true makes it the one that is used by default' }) };
    },
  },
  {
    name: 'delete_tests', scopes: ['delete'], annotations: DESTROY, title: 'Delete tests',
    description: 'Deletes tests, a workflow (its tests stay), an environment, or the record of a run.', routes: ['DELETE /tests/:id', 'DELETE /workflows/:id', 'DELETE /test-environments/:id', 'DELETE /test-runs/:id'],
    input: obj({ testIds: names('Ids of tests'), workflowId: str(), environmentId: str(), runId: str() }),
    async guard({ testIds = [], workflowId, environmentId, runId }, api) {
      const workflow = workflowId ? await api.call('GET', `/workflows/${workflowId}`) : null;
      const list_ = await Promise.all(testIds.map((id) => api.call('GET', `/tests/${id}`)));
      const env = environmentId ? ownEnvironment(api, environmentId) : null;
      const what = [...list_.map((test) => test.name), ...(workflow ? [`the workflow ${workflow.name}`] : []), ...(env ? [`the environment ${env.name}`] : []), ...(runId ? ['the record of a run'] : [])];
      if (!what.length) throw new ApiError(400, 'Say what to delete: testIds, workflowId, environmentId or runId');
      return { title: what.length === 1 ? `Delete ${what[0]}` : `Delete ${what.length} items`, summary: `Delete ${what.join(', ')}`, effects: ['Cannot be undone'], always: what.length > 20 };
    },
    async run({ testIds = [], workflowId, environmentId, runId }, api) {
      for (const id of testIds) await api.call('DELETE', `/tests/${id}`);
      if (workflowId) await api.call('DELETE', `/workflows/${workflowId}`);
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
  let definition = checked(old ? { ...definitionOf(old), ...test } : test);
  // What was hidden comes back as dots: they stand for what is stored.
  const short = shortTest(definition);
  if (JSON.stringify(short).includes(MASK)) {
    const { value, lost } = old ? fillGaps(short, shortTest(old), new RegExp(MASK)) : { value: null, lost: [{ where: 'a new test' }] };
    if (lost.length) throw new ApiError(400, `${MASK} stands for a credential that is not shown to you, and in ${lost.slice(0, 5).map((item) => item.where).join(', ')} nothing stored fits it. Leave that step as it was, or use a variable such as {{token}}`, { test: 'Has a hidden value' });
    definition = checked(value);
  }
  const workspace = old ? old.workspaceId : api.workspace(workspaceId);
  const found = outlook(api, workspace, [definition], environmentOf(api, workspace));
  needAddress(found);
  // A credential the person wrote into it would go wherever the new version says.
  return { ...found, definition, everyMinutes: old && old.everyMinutes, written: !!old && theirs(old) && literalSecret(old) && literalSecret(definition) };
}
const definitionOf = (test) => Object.fromEntries(Object.entries(test).filter(([key]) => !['id', 'workspaceId', 'version', 'position', 'createdAt', 'updatedAt', 'nextRunAt', 'limits'].includes(key)));
// Where it leads could not be told to the person, and would be decided later.
function needAddress({ unset }) {
  if (unset.length) throw new ApiError(400, `The address of a step uses {{${unset[0]}}}, which has no value. Give it one in the test, or in an environment with save_test_environment`, { [`variables.${unset[0]}`]: 'Required' });
}
function importOutlook({ text: source, suite, split, preview, workspaceId }, api) {
  if (preview) return { places: [], secrets: [] };
  try {
    const plan = planTests(source, { suite, split });
    const workspace = api.workspace(workspaceId);
    const active = environmentOf(api, workspace);
    // They run in the environment that comes along, or in the one that is there.
    const tests = plan.tests; // also those that one of the wanted begins with
    const all = [plan.environments[0], active].filter(Boolean).map((env) => outlook(api, workspace, tests, env));
    const seen = all.length ? all : [outlook(api, workspace, tests, null)];
    return { places: [...new Set([...seen.flatMap((item) => item.places), ...plan.environments.flatMap((env) => placesIn(env.variables, api))])], secrets: [...new Set(seen.flatMap((item) => item.secrets))] };
  } catch (error) { if (error instanceof ImportError) throw new ApiError(400, error.message, { text: error.message }); throw error; }
}
// What a change of an environment means. The person decides about every new value of an
// environment of their own, because their tests and secrets go where it says; one that
// an agent made may be changed as long as it stays on this computer.
function environmentChange({ workspaceId, environmentId, name, variables = [], active }, api) {
  const { store } = api.ctx.tests;
  const old = environmentId ? ownEnvironment(api, environmentId) : null;
  const workspace = old ? old.workspaceId : api.workspace(workspaceId);
  const before = (item) => old && old.variables.find((other) => other.name === item.name);
  const next = [...(old ? old.variables.filter((item) => !variables.some((other) => other.name === item.name)) : []), ...variables.map((item) => ({ ...item, ...((before(item) || {}).secret ? { secret: true } : {}) }))];
  const changed = variables.filter((item) => { const was = before(item); return !was || !!was.secret !== !!item.secret || JSON.stringify(was.value) !== JSON.stringify(item.value); });
  const secret = changed.filter((item) => item.secret || (before(item) || {}).secret);
  const personal = !!old && !old.limits;
  const places = placesIn(next, api);
  const known = old ? (old.limits ? old.limits.places : placesIn(old.variables, api)) : [];
  const fresh = known.includes('*') ? [] : places.filter((place) => !(place === UNKNOWN ? known.includes('*') : known.includes(place)));

  // Which environment tests run in is theirs to say, once one of theirs is in use.
  const current = store.activeEnvironment(workspace);
  const switches = active !== false && !(current && old && current.id === old.id) && (active === true || (!old && !current));
  const takesOver = switches && (personal || (current ? !current.limits : store.list(workspace).some((test) => !test.limits)));
  const activates = switches && (active === true || !takesOver);

  const asks = personal && changed.length > 0;
  const scopes = [...(fresh.length || asks || (takesOver && active) ? ['external'] : []), ...(secret.length ? ['secrets:write'] : [])];
  const label = `“${name || (old ? old.name : 'Local')}”`;
  const does = [fresh.length && `points tests to ${fresh.join(', ')}`, asks && `changes ${changed.map((item) => (item.secret || (before(item) || {}).secret ? item.name : `${item.name} to ${JSON.stringify(item.value)}`)).join(', ')} in your environment ${label}`, takesOver && active && `lets tests run in ${label}${current ? ` instead of “${current.name}”` : ''}`].filter(Boolean).join(' and ');
  const guard = scopes.length ? {
    title: fresh.length ? 'Change where tests send to' : asks ? `Change your environment ${label}` : secret.length ? `Store secrets in ${label}` : `Use the environment ${label} for tests`,
    summary: does ? `It ${does}`.slice(0, 1000) : `Stores ${secret.map((item) => item.name).join(', ')} in ${label}`,
    effects: ['Nothing is sent now', ...(asks || takesOver ? ['Your tests use these values from then on'] : []), ...(old && secret.some((item) => (before(item) || {}).secret) ? ['Replaces a stored secret'] : [])],
    destination: fresh.join(', ') || null, always: crosses(fresh), state: [next.map((item) => [item.name, item.secret ? 'secret' : item.value]), current && current.id],
  } : null;
  // Agreed to value by value, it is as if the person had written it.
  return { old, workspaceId: workspace, next, activates, scopes, guard, limits: personal ? null : { places: allowed(places), secrets: [] } };
}
