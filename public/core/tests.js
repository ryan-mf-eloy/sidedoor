// Loading, running and following tests.
import * as api from './api.js';
import { plural, t } from './i18n.js';
import { mutate, set, state, throttle, toast, update } from './store.js';
import { followWorkspace, go, replaceQuery } from './data.js';
import { resultsById, testDraft, testForApi } from './test-drafts.js';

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
  await followWorkspace(test.workspaceId);
  set({ test, testView: { testId: id, run: null, rows: [], result: null, live: new Map() } });
  const [last] = await api.get(`/test-runs?workspace=${test.workspaceId}&test=${id}&limit=1`);
  if (last && state.testView && state.testView.testId === id && !state.testView.run) await follow(last.id);
}
export async function reloadTest() { const { test } = state; if (test) { const fresh = await api.get(`/tests/${test.id}`); if (state.test && state.test.id === fresh.id) set({ test: fresh }); } }

// A run may end while the answer about it is on its way. It is only said once, so the
// answer would be the last word, and wrong.
const ended = new Set();
async function newestRun(id) { const run = await api.get(`/test-runs/${id}`); return finished(run) || !ended.has(id) ? run : api.get(`/test-runs/${id}`); }
// Reads a run into the open test: all its rows, and in full the one to look at.
async function follow(runId, wanted) {
  const view = state.testView;
  const run = await newestRun(runId);
  if (state.testView !== view) return;
  // What is run from the editor has only this test, stored or not.
  const rows = view.own === run.id ? run.results : run.results.filter((item) => (view.nodeId ? item.nodeId === view.nodeId : item.testId === view.testId));
  const row = rows.find((item) => item.id === wanted) || rows.find((item) => item.status === 'failed') || rows[0];
  const result = row && row.startedAt && !['queued', 'running'].includes(row.status) ? await api.get(`/test-results/${row.id}`) : null;
  if (state.testView !== view) return;
  // A stored run is about the test as it was then.
  if (view.own !== run.id && !view.ran && state.test) { view.older = state.test.updatedAt > run.startedAt; if (!view.older) view.ran = asWritten(testForApi(testDraft(state.test))); }
  Object.assign(view, { run, rows, result: result || (finished(run) ? row || null : null), live: finished(run) ? new Map() : view.live });
  // Straight after a run the step that failed is the one to look at.
  if (view.jump && finished(run) && result) {
    view.jump = false;
    const bad = result.status === 'failed' && [...resultsById(result).values()].find((step) => step.status === 'failed' && !step.excused && !(step.children || []).some((child) => child.status === 'failed' && !child.excused));
    if (bad && state.route.name === 'test' && !state.route.params.part) replaceQuery({ ...state.route.query, step: bad.id });
  }
  update();
  if (!finished(run) && ended.has(runId)) await follow(runId, wanted);
}
// The same for a test that stands on a canvas: one card of a run of many.
export async function lookAt(test, runId, nodeId) {
  const view = { testId: test.id, nodeId, of: runId, run: null, rows: [], result: null, live: new Map() };
  set({ testView: view });
  if (runId) await follow(runId);
}
export const showRow = (id) => mutate(() => follow(state.testView.run.id, id));
export async function runDraft(test, definition) {
  const view = state.testView;
  view.ran = asWritten(definition);
  view.older = false;
  view.jump = true;
  const run = await api.post('/test-runs', { definition: { ...definition, id: test.id }, workspaceId: test.workspaceId, label: definition.name, ...chosen() });
  if (state.testView !== view) return run;
  Object.assign(view, { run, own: run.id, rows: [], result: null, live: new Map() });
  update();
  // It may be over before this answer arrived.
  if (finished(await api.get(`/test-runs/${run.id}`))) await follow(run.id);
  return run;
}
function* eachStep({ steps = [], cleanup = [] }) { for (const step of [...steps, ...cleanup]) { yield step; if (step.steps) yield* eachStep(step); } }
const asWritten = (definition) => new Map([...eachStep(definition)].map((step) => [step.id, JSON.stringify(step)]));
// Was this step changed since the run that is shown?
export const isStale = (step) => !!(state.testView && state.testView.ran && state.testView.ran.has(step.id) && state.testView.ran.get(step.id) !== JSON.stringify(step));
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
  const run = await newestRun(id);
  if (state.route.params.run !== id) return;
  await followWorkspace(run.workspaceId);
  const before = state.testRun && state.testRun.id === id ? state.testRun : null;
  set({ testRun: run, ...(before ? {} : { testResult: null }) });
  // Until one is chosen by hand, the first that failed is the one to look at.
  if (resultId) state.testRun.picked = resultId; else if (before && before.picked) state.testRun.picked = before.picked;
  const wanted = state.testRun.picked || (run.results.find((item) => item.status === 'failed') || run.results.find((item) => item.durationMs != null) || {}).id;
  if (wanted) await openResult(wanted);
}
export const pickResult = (id) => { state.testRun.picked = id; return openResult(id); };
export async function openResult(id) {
  const result = await api.get(`/test-results/${id}`);
  if (state.testRun && state.testRun.id === result.runId) set({ testResult: result });
}
const refreshRun = throttle(async () => { if (state.testRun) await openTestRun(state.testRun.id); }, 250);
const refreshRuns = throttle(async () => { if (state.testRuns) await loadTestRuns(state.testRuns.testId); }, 400);
const refreshView = throttle(async () => { const view = state.testView; if (view && view.run) await follow(view.run.id); }, 150);

// ---------------- live ----------------
export function onRun(run) {
  if (finished(run)) { ended.add(run.id); if (ended.size > 200) ended.delete(ended.values().next().value); }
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
