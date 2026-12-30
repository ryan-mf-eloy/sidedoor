// Loading, running and following tests.
import * as api from './api.js';
import { plural, t } from './i18n.js';
import { mutate, set, state, throttle, toast, update } from './store.js';
import { go, href } from './data.js';
import { resultsById } from './test-drafts.js';

export const finished = (run) => !!run && !['queued', 'running'].includes(run.status);

export async function loadTests() {
  const { workspace } = state;
  try { const tests = await api.get(`/tests?workspace=${workspace}`); if (workspace === state.workspace) set({ tests }); }
  catch (error) { if (error.status !== 404) throw error; }
}
export const refreshTests = throttle(loadTests, 400);
export const environmentOf = (id = state.tests && state.tests.environmentId) => (state.tests ? state.tests.environments.find((env) => env.id === id) : null) || null;
export const chooseEnvironment = (id) => mutate(async () => { state.tests.environmentId = id || null; update(); await api.put('/test-environments/active', { id: id || null, workspaceId: state.workspace }); });

export async function loadTestRuns(testId) {
  const { workspace } = state;
  const runs = await api.get(`/test-runs?workspace=${workspace}&limit=100${testId ? `&test=${testId}` : ''}`);
  if (workspace === state.workspace) set({ testRuns: { testId: testId || null, runs } });
}

// Said with each run: the choice above may still be on its way.
const chosen = () => ({ environmentId: (state.tests && state.tests.environmentId) || null });

// ---------------- one test ----------------
// The view of a test follows one run of it: the last one when it is opened, then
// each one that is started from there.
export async function openTest(id) {
  const test = await api.get(`/tests/${id}`);
  if (state.route.params.test !== id) return;
  if (test.workspaceId !== state.workspace) { state.workspace = test.workspaceId; await loadTests(); history.replaceState(null, '', href(state.route.name, state.route.params, state.route.query)); }
  set({ test, testView: { testId: id, run: null, rows: [], result: null, live: new Map() } });
  const [last] = await api.get(`/test-runs?workspace=${test.workspaceId}&test=${id}&limit=1`);
  if (last && state.testView && state.testView.testId === id && !state.testView.run) await follow(last.id);
}
export async function reloadTest() { const { test } = state; if (test) { const fresh = await api.get(`/tests/${test.id}`); if (state.test && state.test.id === fresh.id) set({ test: fresh }); } }

// Reads a run into the open test: all its rows, and in full the one to look at.
async function follow(runId, wanted) {
  const view = state.testView;
  const run = await api.get(`/test-runs/${runId}`);
  if (state.testView !== view) return;
  const rows = run.results.filter((item) => item.testId === view.testId);
  const row = rows.find((item) => item.id === wanted) || rows.find((item) => item.status === 'failed') || rows[0];
  const result = row && row.startedAt && !['queued', 'running'].includes(row.status) ? await api.get(`/test-results/${row.id}`) : null;
  if (state.testView !== view) return;
  Object.assign(view, { run, rows, result: result || (finished(run) ? row || null : null), live: finished(run) ? new Map() : view.live });
  update();
}
export const showRow = (id) => mutate(() => follow(state.testView.run.id, id));
export async function runDraft(test, definition) {
  const view = state.testView;
  const run = await api.post('/test-runs', { definition: { ...definition, id: test.id }, workspaceId: test.workspaceId, label: definition.name, ...chosen() });
  if (state.testView !== view) return run;
  Object.assign(view, { run, rows: [], result: null, live: new Map() });
  update();
  // It may be over before this answer arrived.
  if (finished(await api.get(`/test-runs/${run.id}`))) await follow(run.id);
  return run;
}
// → what happened to a step in the run that is shown: { status, … } or null
export function stepOutcome(id) {
  const view = state.testView;
  if (!view) return null;
  if (view.live.has(id)) return view.live.get(id);
  if (view.result && view.byIdOf !== view.result) Object.assign(view, { byIdOf: view.result, byId: resultsById(view.result) });
  return view.result ? view.byId.get(id) || null : null;
}

// ---------------- runs ----------------
export async function runTests(selection, { open = false } = {}) {
  const run = await mutate(() => api.post('/test-runs', { workspaceId: state.workspace, ...chosen(), ...selection }));
  if (!run) return null;
  onRun(run);
  if (open) go('test-run', { run: run.id });
  return run;
}
export const stopRun = (id) => mutate(() => api.post(`/test-runs/${id}/cancel`));
export async function openTestRun(id, resultId) {
  const run = await api.get(`/test-runs/${id}`);
  if (state.route.params.run !== id) return;
  const before = state.testRun && state.testRun.id === id;
  set({ testRun: run, ...(before ? {} : { testResult: null }) });
  const wanted = resultId || (state.testResult && state.testResult.id) || (run.results.find((item) => item.status === 'failed') || run.results.find((item) => item.durationMs != null) || {}).id;
  if (wanted) await openResult(wanted);
}
export async function openResult(id) {
  const result = await api.get(`/test-results/${id}`);
  if (state.testRun && state.testRun.id === result.runId) set({ testResult: result });
}
const refreshRun = throttle(async () => { if (state.testRun) await openTestRun(state.testRun.id); }, 250);
const refreshRuns = throttle(async () => { if (state.testRuns) await loadTestRuns(state.testRuns.testId); }, 400);
const refreshView = throttle(async () => { const view = state.testView; if (view && view.run) await follow(view.run.id); }, 150);

// ---------------- live ----------------
export function onRun(run) {
  if (run.workspaceId !== state.workspace || !state.tests) return;
  const others = state.tests.running.filter((item) => item.id !== run.id);
  state.tests.running = finished(run) ? others : [...others, run];
  refreshTests();
  if (state.testRuns && ['test-runs', 'test'].includes(state.route.name)) refreshRuns();
  if (state.testRun && state.testRun.id === run.id && state.route.name === 'test-run') { Object.assign(state.testRun, run); refreshRun(); }
  if (state.testView && state.testView.run && state.testView.run.id === run.id) { Object.assign(state.testView.run, run); refreshView(); }
  if (run.trigger === 'schedule' && run.status === 'failed') toast(plural(run.failed, '{n} scheduled test failed.', '{n} scheduled tests failed.'), { kind: 'error', action: { label: t('Look at it'), run: () => go('test-run', { run: run.id }) } });
}
export function onProgress({ runId, resultId, steps }) {
  const view = state.testView;
  if (view && view.run && view.run.id === runId) {
    if (view.resultId !== resultId) Object.assign(view, { resultId, live: new Map() });
    for (const step of steps) if (step.id) view.live.set(step.id, step);
  }
  if (state.testRun && state.testRun.id === runId) state.testRun.now = { resultId, step: steps.at(-1) };
}
export async function deleteRun(run) { if (await mutate(() => api.del(`/test-runs/${run.id}`), { done: t('Run deleted') })) { if (state.route.name === 'test-run') go('test-runs'); else await loadTestRuns(state.testRuns && state.testRuns.testId); refreshTests(); } }
