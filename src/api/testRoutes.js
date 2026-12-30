// Tests, environments and runs over the admin API.
import { localBase } from '../config.js';
import { ApiError } from './router.js';
import { callRoute } from './call.js';
import { MASK } from '../lib/secrets.js';
import { ImportError } from '../lib/importers.js';
import { allSteps, normalize, shortTest } from '../tests/definition.js';
import { EXAMPLES, fromRequests } from '../tests/generate.js';
import { planTests } from '../tests/importers.js';
import { REPORTS } from '../tests/report.js';
import { gives, maskEnvironment } from '../tests/store.js';
import { parseDocument } from '../lib/importers.js';
import YAML from 'yaml';

const NAME = /^[A-Za-z_][\w-]*$/;
const NOT_DEFINITION = ['id', 'workspaceId', 'version', 'position', 'createdAt', 'updatedAt', 'nextRunAt', 'last', 'recent', 'baseVersion', 'limits'];
const definitionOf = (input) => Object.fromEntries(Object.entries(input).filter(([key]) => !NOT_DEFINITION.includes(key)));

const sorted = (value) => (Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value);
export function checked(input) {
  const { value, problems } = normalize(input);
  if (problems) { const [first, message] = Object.entries(problems)[0]; throw new ApiError(400, `${first}: ${message}`, problems); }
  return value;
}
export function environmentInput({ name, variables = [] }, old = []) {
  const problems = {};
  const seen = new Set();
  const items = variables.map((item, i) => {
    if (!NAME.test(item.name)) problems[`variables.${i}.name`] = 'Use letters, numbers, _ and -, starting with a letter';
    if (seen.has(item.name)) problems[`variables.${i}.name`] = 'This name is used twice';
    seen.add(item.name);
    // A masked value comes back untouched: keep what is stored.
    const kept = item.value === MASK ? (old.find((other) => other.name === item.name) || old[i] || {}).value : item.value;
    if (item.value === MASK && (kept === undefined || !item.secret)) problems[`variables.${i}.value`] = 'Enter the value again';
    return { name: item.name, value: kept ?? '', ...(item.secret ? { secret: true } : {}) };
  });
  if (Object.keys(problems).length) throw new ApiError(400, Object.values(problems)[0], problems);
  return { name: name.trim(), variables: items };
}
// What an agent writes may do what a person agreed to, which its tool says; what a
// person writes may do everything.
const limitsFor = (actor, limits) => (actor && actor.kind === 'agent' ? (limits === undefined ? { places: [], secrets: [] } : limits) : null);
const readable = (work) => { try { return work(); } catch (error) { if (error instanceof ImportError) throw new ApiError(400, error.message, { text: error.message }); throw error; } };

export function addTestRoutes(r) {
  const workspaceOf = (ctx, id) => { const chosen = id || ctx.store.getActiveWorkspace(); if (!ctx.store.getWorkspace(chosen)) throw new ApiError(400, 'Unknown workspace', { workspaceId: 'Not found' }); return chosen; };
  const testOf = (ctx, id) => ctx.tests.store.get(id) || (() => { throw new ApiError(404, 'Test not found'); })();
  const environmentOf = (ctx, id) => ctx.tests.store.environment(id) || (() => { throw new ApiError(404, 'Environment not found'); })();
  const runOf = (ctx, id) => ctx.tests.store.run(id) || (() => { throw new ApiError(404, 'Run not found'); })();
  const create = (ctx, workspaceId, definition, { rename = false, limits = null } = {}) => {
    const { store } = ctx.tests;
    if (rename) definition = { ...definition, name: store.freeName(workspaceId, definition.name) };
    else if (store.byName(workspaceId, definition.name)) throw new ApiError(409, `There is already a test called "${definition.name}"`, { name: 'Already used' });
    return store.create(workspaceId, definition, limits);
  };

  r.get('/tests', ({ ctx, query }) => {
    const workspaceId = workspaceOf(ctx, query.workspace);
    const { store } = ctx.tests;
    const latest = store.latest(workspaceId);
    const recent = store.recent(workspaceId);
    return {
      tests: store.list(workspaceId).map((test) => ({ id: test.id, name: test.name, suite: test.suite, description: test.description, tags: test.tags || [], enabled: test.enabled, everyMinutes: test.everyMinutes, nextRunAt: test.nextRunAt, steps: test.steps.length, rows: test.data ? test.data.length : 0, gives: gives(test), limits: test.limits, updatedAt: test.updatedAt, last: latest.get(test.id) || null, recent: recent.get(test.id) || [] })),
      environments: store.environments(workspaceId).map(maskEnvironment), environmentId: (store.activeEnvironment(workspaceId) || {}).id || null,
      running: store.runs(workspaceId, { limit: 20 }).filter((run) => !run.finishedAt),
    };
  });
  // Before "/tests/:id", which would take it for an id.
  r.get('/tests/examples', () => EXAMPLES.map(({ id, title, text, test }) => ({ id, title, text, steps: test.steps.length })));
  r.get('/tests/:id', ({ ctx, params }) => testOf(ctx, params.id));
  r.get('/tests/:id/source', ({ ctx, params }) => ({ text: YAML.stringify(shortTest(testOf(ctx, params.id)), { lineWidth: 0 }) }));
  // Reads a test written as text, or checks one that is being edited.
  r.post('/tests/check', ({ body }) => {
    const input = body.text !== undefined ? readable(() => parseDocument(body.text)) : definitionOf(body.definition || {});
    const { value, problems } = normalize(input);
    return { definition: value, problems, ...(value ? { text: YAML.stringify(shortTest(value), { lineWidth: 0 }) } : {}) };
  });
  r.post('/tests', ({ ctx, body, actor, limits }) => { const { workspaceId, ...definition } = body; return create(ctx, workspaceOf(ctx, workspaceId), checked(definitionOf(definition)), { limits: limitsFor(actor, limits) }); });
  r.patch('/tests/:id', ({ ctx, params, body, actor, limits }) => {
    const old = testOf(ctx, params.id);
    if (body.baseVersion !== undefined && body.baseVersion !== old.version) throw new ApiError(409, 'This test was changed somewhere else in the meantime. Load it again before saving');
    const next = checked({ ...definitionOf(old), ...definitionOf(body) });
    const other = ctx.tests.store.byName(old.workspaceId, next.name);
    if (other && other.id !== old.id) throw new ApiError(409, `There is already a test called "${next.name}"`, { name: 'Already used' });
    // Turning it on or giving it another name says nothing about what it does.
    const decides = actor.kind === 'agent' || ['steps', 'cleanup', 'variables', 'data'].some((key) => body[key] !== undefined);
    return ctx.tests.store.update(old.id, next, decides ? limitsFor(actor, limits) : old.limits);
  });
  r.post('/tests/:id/allow', ({ ctx, params }) => { testOf(ctx, params.id); return ctx.tests.store.allow(params.id); });
  r.delete('/tests/:id', ({ ctx, params }) => { testOf(ctx, params.id); ctx.tests.store.remove(params.id); return { ok: true }; });
  r.post('/tests/:id/duplicate', ({ ctx, params }) => { const test = testOf(ctx, params.id); return create(ctx, test.workspaceId, { ...definitionOf(test), name: `${test.name.slice(0, 190)} copy`, everyMinutes: null }, { rename: true, limits: test.limits }); });
  r.post('/tests/order', ({ ctx, body }) => { ctx.tests.store.order(body.ids.filter((id) => ctx.tests.store.get(id))); return { ok: true }; });
  r.post('/tests/examples/:id', async ({ ctx, params, body, actor }) => {
    const example = EXAMPLES.find((item) => item.id === params.id);
    if (!example) throw new ApiError(404, 'Example not found');
    const workspaceId = workspaceOf(ctx, body.workspaceId);
    let { test } = example;
    // The mock it speaks about comes along, unless there is one. Slugs are unique in
    // all workspaces, so in the next one it has another.
    if (example.mock) {
      let { slug } = example.mock;
      let found;
      for (let n = 2; (found = ctx.store.getEndpointBySlug(slug)) && found.workspace_id !== workspaceId; n++) slug = `${example.mock.slug}-${n}`;
      if (!found) await callRoute(ctx, 'POST', '/endpoints', { body: { ...example.mock, slug, type: 'mock', workspaceId }, actor });
      test = JSON.parse(JSON.stringify(test).replaceAll(`"${example.mock.slug}"`, `"${slug}"`));
      if (!example.ready) test.description = `Uses the mock “${example.mock.name}”. Point your app to ${localBase(ctx.config)}/${slug} instead of the real provider, then change the variable baseUrl to the address of your app.`;
    }
    return create(ctx, workspaceId, checked(test), { rename: true, limits: limitsFor(actor) });
  });
  r.post('/tests/from-requests', ({ ctx, body, actor }) => {
    if (!body.requestIds.length) throw new ApiError(400, 'Choose at least one request', { requestIds: 'Required' });
    const requests = body.requestIds.map((id) => ctx.store.getRequest(id) || (() => { throw new ApiError(404, 'Request not found'); })()).sort((a, b) => a.receivedAt - b.receivedAt || a.seq - b.seq);
    const endpoints = new Map(requests.map((request) => [request.endpointId, ctx.store.getRawEndpoint(request.endpointId)]));
    const workspaces = new Set([...endpoints.values()].map((ep) => ep.workspace_id));
    if (workspaces.size > 1) throw new ApiError(400, 'All requests must be of the same workspace');
    return create(ctx, [...workspaces][0], checked(fromRequests(requests, (id) => endpoints.get(id), { name: body.name })), { rename: true, limits: limitsFor(actor) });
  });
  r.post('/tests/import/preview', ({ body }) => readable(() => planTests(body.text, body)));
  r.post('/tests/import', ({ ctx, body, actor, limits }) => {
    const plan = readable(() => planTests(body.text, body));
    const workspaceId = workspaceOf(ctx, body.workspaceId);
    const wanted = body.names ? new Set(body.names) : null;
    const uses = (test) => [...allSteps(test)].filter((step) => step.type === 'test').map((step) => step.test);
    // A test that begins with another one is of no use without it.
    if (wanted) for (let more = true; more;) { more = false; for (const test of plan.tests) if (wanted.has(test.name)) for (const name of uses(test)) if (!wanted.has(name)) { wanted.add(name); more = true; } }
    const tests = plan.tests.filter((test) => !wanted || wanted.has(test.name));
    if (!tests.length && !plan.environments.length) throw new ApiError(400, 'Nothing was selected', { names: 'Nothing matches' });
    const { store } = ctx.tests;
    return ctx.store.tx(() => {
      const names = new Map();
      const point = (steps) => steps.map((step) => ({ ...step, ...(step.type === 'test' && names.has(step.test) ? { test: names.get(step.test) } : {}), ...(step.steps ? { steps: point(step.steps) } : {}) }));
      for (const test of tests) names.set(test.name, store.freeName(workspaceId, test.name));
      const created = tests.map((test) => ({ ...test, steps: point(test.steps), cleanup: point(test.cleanup) })).map((test) => create(ctx, workspaceId, checked({ ...test, ...(body.unscheduled ? { everyMinutes: null } : {}) }), { rename: true, limits: limitsFor(actor, limits) }));
      const environments = plan.environments.map((env) => {
        let { name } = env;
        for (let n = 2; store.environmentByName(workspaceId, name); n++) name = `${env.name} (${n})`;
        return maskEnvironment(store.createEnvironment(workspaceId, environmentInput({ ...env, name }), limitsFor(actor, limits)));
      });
      return { created: created.map(({ id, name, suite }) => ({ id, name, suite })), environments, warnings: plan.warnings };
    });
  });

  // ---- environments ----
  r.post('/test-environments', ({ ctx, body, actor, limits }) => {
    const workspaceId = workspaceOf(ctx, body.workspaceId);
    if (ctx.tests.store.environmentByName(workspaceId, body.name.trim())) throw new ApiError(409, `There is already an environment called "${body.name}"`, { name: 'Already used' });
    return maskEnvironment(ctx.tests.store.createEnvironment(workspaceId, environmentInput(body), limitsFor(actor, limits)));
  });
  r.patch('/test-environments/:id', ({ ctx, params, body, actor, limits }) => {
    const old = environmentOf(ctx, params.id);
    const next = environmentInput({ name: body.name ?? old.name, variables: body.variables ?? old.variables }, old.variables);
    const other = ctx.tests.store.environmentByName(old.workspaceId, next.name);
    if (other && other.id !== old.id) throw new ApiError(409, `There is already an environment called "${next.name}"`, { name: 'Already used' });
    return maskEnvironment(ctx.tests.store.updateEnvironment(old.id, next, body.variables === undefined && actor.kind !== 'agent' ? old.limits : limitsFor(actor, limits)));
  });
  r.post('/test-environments/:id/allow', ({ ctx, params }) => { environmentOf(ctx, params.id); return maskEnvironment(ctx.tests.store.allowEnvironment(params.id)); });
  r.delete('/test-environments/:id', ({ ctx, params }) => { environmentOf(ctx, params.id); ctx.tests.store.removeEnvironment(params.id); return { ok: true }; });
  r.put('/test-environments/active', ({ ctx, body }) => {
    const workspaceId = workspaceOf(ctx, body.workspaceId);
    if (body.id && environmentOf(ctx, body.id).workspaceId !== workspaceId) throw new ApiError(400, 'That environment is of another workspace', { id: 'Not found' });
    ctx.tests.store.setActiveEnvironment(workspaceId, body.id);
    return { environmentId: body.id || null, workspaceId };
  });

  // ---- runs ----
  r.post('/test-runs', async ({ ctx, body, actor, res }) => {
    const { workspaceId, definition, workflowId, wait, ...options } = body;
    const workflow = workflowId ? ctx.tests.workflows.get(workflowId) || (() => { throw new ApiError(404, 'Workflow not found'); })() : body.workflow ? ctx.tests.workflows.byName(workspaceOf(ctx, workspaceId), body.workflow) || (() => { throw new ApiError(404, `There is no workflow called "${body.workflow}"`, { workflow: 'Not found' }); })() : null;
    if (options.nodeIds && !workflow) throw new ApiError(400, 'nodeIds are cards of a workflow. Say which one', { workflowId: 'Required' });
    // One that is being edited is not the stored test: its result says nothing about that.
    const stored = definition && typeof definition.id === 'string' ? ctx.tests.store.get(definition.id) : null;
    // Both with everything filled in: what is stored may leave out what is usual.
    const plain = (test) => JSON.stringify(sorted(shortTest(test)));
    const same = (test) => { const { value } = normalize(definitionOf(stored)); return plain(value || stored) === plain(test); };
    const written = definition ? checked(definitionOf(definition)) : null;
    const saved = !!stored && same(written);
    const run = ctx.tests.run({ ...options, workspaceId: workflow ? workflow.workspaceId : workspaceOf(ctx, workspaceId), workflow, ...(written ? { definition: { ...written, id: saved ? stored.id : null, ...(saved ? { limits: stored.limits } : {}) } } : {}), trigger: actor.kind === 'agent' ? 'agent' : stored && !saved ? 'draft' : body.trigger || (actor.kind === 'ui' ? 'manual' : 'api') });
    if (!wait) return run;
    // The one who asked may hang up; the run is stopped then.
    if (res) res.on('close', () => { if (!res.writableEnded) ctx.tests.cancel(run.id); });
    return { ...await ctx.tests.wait(run.id), results: ctx.tests.store.results(run.id) };
  });
  r.get('/test-runs', ({ ctx, query }) => ctx.tests.store.runs(workspaceOf(ctx, query.workspace), { testId: query.test, workflowId: query.workflow, before: query.before ? Number(query.before) : undefined, limit: Math.min(200, Math.max(1, Number(query.limit) || 50)) }));
  // steps: also how each step went, without what was sent and received.
  r.get('/test-runs/:id', ({ ctx, params, query }) => ({ ...runOf(ctx, params.id), results: query.steps ? ctx.tests.store.outlines(params.id) : ctx.tests.store.results(params.id) }));
  r.get('/test-results/:id', ({ ctx, params }) => ctx.tests.store.result(params.id) || (() => { throw new ApiError(404, 'Result not found'); })());
  r.post('/test-runs/:id/cancel', ({ ctx, params }) => { runOf(ctx, params.id); return ctx.tests.cancel(params.id); });
  r.delete('/test-runs/:id', ({ ctx, params }) => { if (!runOf(ctx, params.id).finishedAt) throw new ApiError(409, 'Stop the run before deleting it'); ctx.tests.store.removeRun(params.id); return { ok: true }; });
  r.get('/test-runs/:id/report', ({ ctx, params, query, res }) => {
    const run = runOf(ctx, params.id);
    const format = query.format || 'html';
    if (!Object.hasOwn(REPORTS, format)) throw new ApiError(400, `Use one of: ${Object.keys(REPORTS).join(', ')}`, { format: 'Unknown' });
    const [type, extension, write] = REPORTS[format];
    const text = write(run, ctx.tests.store.results(run.id, true));
    if (!res) return { text };
    // A report is opened from the download, never as a page of this address.
    res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Content-Disposition': `attachment; filename="tests-${new Date(run.startedAt).toISOString().slice(0, 16).replace(/[T:]/g, '-')}.${extension}"`, 'X-Content-Type-Options': 'nosniff' });
    res.end(text);
  });
}
