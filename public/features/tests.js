// The tests of a workspace, their runs and the environments they run in.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { duration, number, plural, relative, stamp, t } from '../core/i18n.js';
import { closeDialog, edit, form, isDirty, mutate, openDialog, set, state, submit, toast, update } from '../core/store.js';
import { go, href, loadEndpoints, loadState } from '../core/data.js';
import { chooseEnvironment, deleteRun, environmentOf, finished, loadTests, pickResult, runTests, stopRun } from '../core/tests.js';
import { badge, button, check, code, confirm, dialogView, empty, field, icon, input, linkButton, loading, longText, menu, moreMenu, note, progressBar, saveBar, searchInput, segmented, select } from '../components/base.js';
import { fileInput } from './import.js';
import { history, resultView, statusBadge, statusSign, statusText } from './test-result.js';
import { newId } from '../core/test-drafts.js';
import { readdress } from '../core/trail.js';
import { reloadBoard } from '../core/workflows.js';

const TABS = () => [['tests', t('Tests')], ['test-runs', t('Runs')], ['test-environments', t('Environments')]];
const tabs = (current) => h('nav', { class: 'tabs', 'aria-label': t('Tests') }, TABS().map(([id, label]) => h('a', { key: id, href: href(id), 'aria-current': id === current ? 'page' : undefined }, label)));
export function environmentSelect() {
  const { environments, environmentId } = state.tests;
  if (!environments.length) return button(t('Add environment'), () => addEnvironment().then(() => go('test-environments')), { small: true, kind: 'ghost', icon: 'plus' });
  return h('span', { class: 'row' }, h('span', { class: 'small muted wide-only' }, t('Environment')), select(environmentId || '', [['', t('None')], ...environments.map((env) => [env.id, env.name]), ['+', t('Edit environments…')]], (id) => (id === '+' ? go('test-environments') : chooseEnvironment(id)), { fit: true, 'aria-label': t('Environment') })());
}

// The first one begins with what the open test uses, so that nothing changes by it.
const addEnvironment = () => mutate(async () => {
  const { environments } = state.tests;
  const taken = new Set(environments.map((env) => env.name.toLowerCase()));
  const name = ['Local', 'Staging', 'Production'].find((item) => !taken.has(item.toLowerCase())) || `Environment ${environments.length + 1}`;
  await api.post('/test-environments', { workspaceId: state.workspace, name, variables: [{ name: 'baseUrl', value: (!environments.length && state.route.name === 'test' && state.test && state.test.variables.baseUrl) || '' }] });
  await loadTests();
});

// ---------------- list ----------------
const open = async (definition) => { const made = await mutate(() => api.post('/tests', { workspaceId: state.workspace, ...definition })); if (made) { state.busy.rename = made.id; await loadTests(); go('test', { test: made.id, part: '' }); } };
const freeName = (base) => { const taken = new Set(state.tests.tests.map((test) => test.name.toLowerCase())); let name = base; for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`; return name; };
export const newTestBody = (suite = '') => ({ name: freeName(t('New test')), suite, steps: [{ request: 'GET {{baseUrl}}/', checks: [{ status: 200 }] }], ...(environmentOf() && environmentOf().variables.some((item) => item.name === 'baseUrl') ? {} : { variables: { baseUrl: 'http://localhost:3000' } }) });
export const newTest = (suite = '') => open(newTestBody(suite));
export async function testFromRequests(ids) {
  const made = await mutate(() => api.post('/tests/from-requests', { requestIds: ids }), { done: t('Test created. Look through its steps before you rely on it.') });
  if (made) { await loadTests(); go('test', { test: made.id, part: '' }); }
}
export async function duplicateTest(test) { const made = await mutate(() => api.post(`/tests/${test.id}/duplicate`)); if (made) { await loadTests(); go('test', { test: made.id, part: '' }); } }
export function deleteTest(test) {
  confirm({ title: t('Delete {name}?', { name: test.name }), text: t('Its steps are deleted. Earlier runs stay in the list of runs. This cannot be undone.'), action: t('Delete test'), danger: true, run: async () => { if (await mutate(() => api.del(`/tests/${test.id}`), { done: t('Test deleted') })) { await loadTests(); if (state.route.name === 'test') { delete state.forms[`test-${test.id}-edit`]; go('tests'); } } } });
}
export async function viewSource(test) {
  const found = await mutate(() => api.get(`/tests/${test.id}/source`));
  if (found) openDialog({ render: (id) => dialogView({ id, size: 'wide', title: test.name, body: [h('p', { class: 'small muted' }, t('This is how the test is written in sidegate.yaml, under “tests”. Keep the file in Git and run it with: sidegate test --file sidegate.yaml')), code(found.text, { language: 'yaml', id: 'source', raw: true })], footer: (close) => [button(t('Close'), close, { kind: 'primary' })] }) });
}
export const every = (minutes) => (minutes % 1440 === 0 ? plural(minutes / 1440, 'Every day', 'Every {n} days') : minutes % 60 === 0 ? plural(minutes / 60, 'Every hour', 'Every {n} hours') : plural(minutes, 'Every minute', 'Every {n} minutes'));

function testRow(test) {
  const running = state.tests.running.length > 0 && test.last && ['running', 'queued'].includes(test.last.status);
  const { last } = test;
  return h('li', { key: test.id, class: `list-row test-row ${test.enabled ? '' : 'off'}` },
    statusSign(last ? last.status : 'not_run'),
    h('div', { class: 'grow' }, h('a', { class: 'title break', href: href('test', { test: test.id, part: '' }) }, test.name),
      h('div', { class: 'row wrap small muted', style: 'gap:2px 8px' }, plural(test.steps, '{n} step', '{n} steps'), test.rows > 0 && h('span', {}, plural(test.rows, '{n} row of data', '{n} rows of data')), test.tags.map((tag) => h('span', { key: tag }, `#${tag}`)), test.limits && h('span', {}, t('by an agent')), last && last.status === 'failed' && last.message && h('span', { class: 't-danger ellipsis', style: 'max-width:60ch' }, last.message))),
    !test.enabled && badge(t('Off')), test.everyMinutes && badge(every(test.everyMinutes), 'info'),
    h('span', { class: 'wide-only' }, history(test.recent)),
    last && last.startedAt && h('a', { class: 'small muted nowrap wide-only when', href: href('test-run', { run: last.runId }, { result: last.id }) }, relative(last.startedAt)),
    button('', () => runTests({ testIds: [test.id] }), { small: true, icon: 'play', label: t('Run {name}', { name: test.name }), disabled: running }),
    moreMenu(t('More actions for {name}', { name: test.name }), [
      { label: t('Duplicate'), icon: 'copy', run: () => duplicateTest(test) }, { label: t('See as text'), icon: 'eye', run: () => viewSource(test) },
      { label: test.enabled ? t('Leave out of “Run all”') : t('Include in “Run all”'), icon: test.enabled ? 'pause' : 'play', run: () => mutate(async () => { await api.patch(`/tests/${test.id}`, { enabled: !test.enabled }); await loadTests(); }) }, null,
      { label: t('Delete…'), icon: 'trash', danger: true, run: () => deleteTest(test) },
    ], { small: true }));
}
let examples = null;
const loadExamples = () => { if (!examples) { examples = []; api.get('/tests/examples').then((list) => { examples = list; update(); }, () => {}); } };
const EXAMPLE_ICON = { api: 'send', webhook: 'webhook', provider: 'mock' };
const useExample = async (id) => { const made = await mutate(() => api.post(`/tests/examples/${id}`, { workspaceId: state.workspace })); if (made) { const before = new Set(state.endpoints.map((item) => item.id)); await Promise.all([loadTests(), loadEndpoints(), loadState()]); const added = state.endpoints.find((item) => !before.has(item.id)); if (added) toast(t('The mock “{name}” was added for this test.', { name: added.name }), { kind: 'success', action: { label: t('Look at it'), run: () => go('endpoint', { id: added.id, tab: 'overview' }) } }); go('test', { test: made.id, part: '' }); } };
function startHere() {
  return h('div', { class: 'stack' },
    h('div', { class: 'card stack' }, h('div', {}, h('h2', {}, t('Check your app from end to end')), h('p', { class: 'muted' }, t('A test calls your API, sends webhooks, watches what reaches your mocks, and compares everything with what you expect. Run it here, on a schedule or in CI.'))),
      h('div', { class: 'row wrap' }, button(t('Start with an empty test'), () => newTest(), { kind: 'primary', icon: 'plus' }), button(t('Import tests'), () => openTestImport(), { icon: 'upload' }))),
    examples.length > 0 && h('h2', {}, t('Or start with an example')),
    h('ul', { class: 'cards' }, examples.map((item) => h('li', { key: item.id }, h('button', { type: 'button', class: 'choice', style: 'height:100%', onclick: () => useExample(item.id) }, h('span', { class: 'sign muted' }, icon(EXAMPLE_ICON[item.id] || 'flask', { w: 20 })), h('span', {}, h('span', { class: 'strong' }, item.title), h('span', { class: 'small muted', style: 'display:block' }, item.text)))))));
}
export function testsScreen() {
  if (!state.tests) return loading();
  loadExamples();
  const { tests, running } = state.tests;
  const search = state.testSearch.trim().toLowerCase();
  const failing = tests.filter((test) => test.last && test.last.status === 'failed');
  const tags = [...new Set(tests.flatMap((test) => test.tags))].sort();
  const filter = state.testFilter;
  const shown = tests.filter((test) => (!search || `${test.name} ${test.suite} ${test.tags.map((tag) => `#${tag}`).join(' ')}`.toLowerCase().includes(search)) && (filter === 'all' || (filter === 'failed' ? failing.includes(test) : test.tags.includes(filter.slice(1)))));
  const groups = Map.groupBy(shown, (test) => test.suite);
  const narrowed = shown.length !== tests.length;
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', { class: 'grow' }, t('Tests')), environmentSelect(),
      tests.length > 0 && [button(t('Import'), () => openTestImport(), { icon: 'upload' }), menu((props) => h('button', { type: 'button', class: 'btn', ...props }, icon('plus'), t('New test')), [{ label: t('Empty test'), icon: 'plus', run: () => newTest() }, null, ...examples.map((item) => ({ label: item.title, hint: item.text, icon: EXAMPLE_ICON[item.id] || 'flask', run: () => useExample(item.id) }))]),
        running.length ? button(t('Stop'), () => Promise.all(running.map((run) => stopRun(run.id))), { icon: 'stop' }) : button(narrowed ? plural(shown.length, 'Run this one', 'Run these {n}') : t('Run all'), () => runTests(narrowed ? { testIds: shown.map((test) => test.id) } : {}, { open: true }), { kind: 'primary', icon: 'play', disabled: !shown.some((test) => narrowed || test.enabled) })]),
    tabs('tests'),
    running.length > 0 && h('div', { class: 'card row wrap', role: 'status' }, statusSign('running'), h('span', { class: 'grow' }, t('Running {name}: {done} of {total} done', { name: running[0].label || t('tests'), done: running[0].passed + running[0].failed, total: running[0].total })), linkButton(t('Follow it'), href('test-run', { run: running[0].id }), { small: true })),
    !tests.length ? startHere() : [
      h('div', { class: 'row wrap' }, h('div', { style: 'flex:1 1 220px;max-width:360px' }, searchInput(t('Search by name, suite or tag'), state.testSearch, (v) => set({ testSearch: v }), { 'aria-label': t('Search') })),
        segmented(t('Show'), filter.startsWith('#') ? '' : filter, [['all', t('All')], ['failed', failing.length ? t('Failed ({n})', { n: failing.length }) : t('Failed')]], (value) => set({ testFilter: value })),
        tags.length > 0 && select(filter.startsWith('#') ? filter : '', [['', t('Any tag')], ...tags.map((tag) => [`#${tag}`, `#${tag}`])], (value) => set({ testFilter: value || 'all' }), { fit: true, 'aria-label': t('Tag') })()),
      !shown.length && empty(t('Nothing matches'), null, button(t('Clear filters'), () => set({ testSearch: '', testFilter: 'all' }))),
      [...groups].map(([suite, items]) => h('section', { key: suite || '-', class: 'stack tight' },
        (groups.size > 1 || suite) && h('div', { class: 'row' }, h('h2', {}, suite || t('No suite')), h('span', { class: 'small muted grow' }, t('{passed} of {n} passed', { passed: items.filter((test) => test.last && test.last.status === 'passed').length, n: items.length })),
          suite && [button('', () => newTest(suite), { small: true, kind: 'ghost', icon: 'plus', label: t('New test in {suite}', { suite }) }), button(t('Run suite'), () => runTests({ suites: [suite] }, { open: true }), { small: true, icon: 'play', disabled: running.length > 0 || !items.some((test) => test.enabled) })]),
        h('ul', { class: 'card flush' }, items.map(testRow))))]);
}

// ---------------- runs ----------------
const TRIGGERS = { manual: 'Started here', draft: 'Before it was saved', cli: 'From the command line', schedule: 'Scheduled', agent: 'By an agent', api: 'Over the API' };
export function runRows(runs) {
  return h('ul', { class: 'card flush' }, runs.map((run) => h('li', { key: run.id }, h('a', { class: 'list-row test-row', href: href('test-run', { run: run.id }) }, statusSign(run.status),
    h('div', { class: 'grow' }, h('span', { class: 'title break' }, run.label || t('All tests')), h('div', { class: 'small muted' }, [t(TRIGGERS[run.trigger] || run.trigger), run.environment].filter(Boolean).join(' · '))),
    h('span', { class: 'small nowrap' }, h('span', { class: run.failed ? 'muted' : 't-success' }, t('{n} passed', { n: number(run.passed) })), run.failed > 0 && h('span', { class: 't-danger' }, ` · ${t('{n} failed', { n: number(run.failed) })}`)),
    h('span', { class: 'small muted nowrap wide-only' }, duration(run.durationMs)), h('span', { class: 'small muted nowrap when', title: stamp(run.startedAt) }, relative(run.startedAt))))));
}
export function testRunsScreen() {
  const { testRuns } = state;
  if (!testRuns || testRuns.testId || !state.tests) return loading();
  return h('div', { class: 'page' }, h('div', { class: 'page-head' }, h('h1', { class: 'grow' }, t('Tests'))), tabs('test-runs'),
    testRuns.runs.length ? runRows(testRuns.runs) : h('div', { class: 'card' }, empty(t('Nothing has run yet'), t('Each run is kept here with everything it sent and received.'), linkButton(t('Go to the tests'), href('tests'), { kind: 'primary' }))));
}
const report = (run, format) => mutate(() => api.download(`/test-runs/${run.id}/report?format=${format}`, `tests.${format === 'junit' ? 'xml' : format}`), { done: t('Downloaded') });
export function testRunScreen() {
  const run = state.testRun;
  if (!run || run.id !== state.route.params.run) return loading();
  const chosen = state.testResult && state.testResult.runId === run.id ? state.testResult : null;
  const done = run.passed + run.failed;
  const again = () => { if (run.workflowId) return runTests({ workflowId: run.workflowId }, { open: true }); const ids = [...new Set(run.results.map((item) => item.testId).filter((id) => state.tests && state.tests.tests.some((test) => test.id === id)))]; return ids.length ? runTests({ testIds: ids, label: run.label || undefined }, { open: true }) : toast(t('These tests no longer exist.'), { kind: 'error' }); };
  const bad = [...new Set(run.results.filter((item) => item.status === 'failed' && item.testId).map((item) => item.testId))];
  const name = (item) => [item.name, item.row && h('span', { class: 'small muted' }, ` ${item.row}`)];
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('div', { class: 'grow' }, h('h1', {}, run.label || t('All tests')), h('div', { class: 'row wrap small muted', style: 'margin-top:6px' }, statusBadge(run.status), h('span', { class: 't-success' }, t('{n} passed', { n: number(run.passed) })), run.failed > 0 && h('span', { class: 't-danger' }, t('{n} failed', { n: number(run.failed) })), run.durationMs != null && h('span', {}, duration(run.durationMs)), h('span', {}, stamp(run.startedAt)), run.environment && h('span', {}, run.environment), h('span', {}, t(TRIGGERS[run.trigger] || run.trigger)))),
      run.workflowId && linkButton(t('See on the canvas'), href('workflow', { workflow: run.workflowId }, { run: run.id }), { icon: 'flow' }),
      finished(run) ? [
        menu((props) => h('button', { type: 'button', class: 'btn', ...props }, icon('download'), t('Report')), [{ label: t('Page to share'), hint: 'HTML', icon: 'eye', run: () => report(run, 'html') }, { label: t('For a CI server'), hint: 'JUnit XML', icon: 'command', run: () => report(run, 'junit') }, { label: t('All data'), hint: 'JSON', icon: 'download', run: () => report(run, 'json') }]),
        bad.length > 0 && bad.length < run.results.length && !run.workflowId && button(t('Run the failed ones'), () => runTests({ testIds: bad }, { open: true })),
        button(t('Run again'), again, { kind: 'primary', icon: 'replay' }), moreMenu(t('More for this run'), [{ label: t('Delete this run'), icon: 'trash', danger: true, run: () => deleteRun(run) }])]
        : button(t('Stop'), () => stopRun(run.id), { icon: 'stop' })),
    run.message && note(run.status === 'failed' ? 'danger' : '', run.message),
    !finished(run) && h('div', { class: 'stack tight' }, progressBar(done, run.total, t('Progress')), h('p', { class: 'small muted', role: 'status' }, run.now && run.now.step ? run.now.step.name : t('Waiting for its turn…'))),
    run.results.length === 1 ? (chosen ? h('div', { class: 'stack' }, chosen.testId && state.tests && state.tests.tests.some((test) => test.id === chosen.testId) && h('p', {}, h('a', { class: 'link', href: href('test', { test: chosen.testId, part: '' }) }, t('Open the test'))), resultView(chosen)) : finished(run) && loading())
      : h('div', { class: 'split routes' },
        h('nav', { class: 'card flush route-list', 'aria-label': t('Results') }, run.results.map((item) => h('button', { key: item.id, type: 'button', class: 'list-row', 'aria-current': chosen && chosen.id === item.id ? 'true' : undefined, disabled: ['queued', 'not_run'].includes(item.status), onclick: () => { history_(item.id); pickResult(item.id); } }, statusSign(item.status), h('span', { class: 'grow break' }, name(item), item.suite && h('span', { class: 'small muted', style: 'display:block' }, item.suite)), h('span', { class: 'small muted nowrap' }, item.durationMs == null ? '' : duration(item.durationMs))))),
        h('div', { class: 'stack', key: chosen ? chosen.id : 'none' }, chosen ? [h('div', { class: 'row wrap' }, h('h2', { class: 'grow break' }, name(chosen)), statusBadge(chosen.status), chosen.tries > 1 && badge(t('{n} tries', { n: chosen.tries }), 'warning'), chosen.testId && h('a', { class: 'link small', href: href('test', { test: chosen.testId, part: '' }) }, t('Open the test'))), resultView(chosen)] : h('p', { class: 'muted' }, statusText(run.status)))));
}
const history_ = (result) => readdress(href('test-run', state.route.params, { result }));

// What an agent wrote does only what was agreed to, until a person says otherwise.
// kind: 'test', 'workflow' or 'environment'
export function agentNote(limits, kind, path) {
  if (!limits) return null;
  const { places, secrets } = limits;
  const allow = () => mutate(async () => {
    const changed = await api.post(`${path}/allow`, {});
    if (kind === 'test' && state.test && state.test.id === changed.id) state.test = changed;
    if (kind === 'workflow') await reloadBoard();
    await loadTests();
    toast(t('Allowed'), { kind: 'success' });
  });
  const where = places.includes('*') ? null : places.length ? t('It may only send to this computer and to {places}', { places: places.join(', ') }) : t('It may only send to this computer');
  const uses = kind === 'environment' ? null : secrets.length ? t('of your secrets it may only use {names}', { names: secrets.join(', ') }) : t('it may use none of your secrets');
  const says = [where, uses].filter(Boolean).join(where && uses ? t(', and ') : '');
  return h('div', { class: 'row wrap agent-note' }, h('div', { class: 'grow', style: 'flex-basis:280px' }, note('', h('strong', {}, { test: t('An agent wrote this test.'), workflow: t('An agent put values into this workflow, or passes them on.'), environment: t('An agent wrote this environment.') }[kind]), says && ` ${says[0].toUpperCase()}${says.slice(1)}.`, kind !== 'workflow' && ` ${t('Saving a change of yours allows everything.')}`)), button(t('Allow everything'), allow, { small: true }));
}

// ---------------- environments ----------------
const environmentDraft = (env) => ({ name: env.name, variables: env.variables.map((item) => ({ key: newId(), name: item.name, value: typeof item.value === 'object' ? JSON.stringify(item.value) : String(item.value ?? ''), secret: !!item.secret })) });
function environmentCard(env) {
  const key = `environment-${env.id}`;
  // Rows keep an identity of their own, so that the form is not taken for changed.
  const stored = state.busy[`${key}-source`];
  const plain = JSON.stringify({ ...env, limits: null });
  const source = stored && stored.plain === plain ? stored.draft : (state.busy[`${key}-source`] = { plain, draft: environmentDraft(env) }).draft;
  const entry = form(key, source);
  const { value, errors } = entry;
  const active = state.tests.environmentId === env.id;
  const save = () => submit(entry, async (v) => { await api.patch(`/test-environments/${env.id}`, { name: v.name, variables: v.variables.filter((item) => item.name.trim() || item.value).map(({ name, value: text, secret }) => ({ name: name.trim(), value: text, ...(secret ? { secret } : {}) })) }); await loadTests(); return undefined; });
  const add = () => edit(entry, (f) => { f.variables.push({ key: newId(), name: '', value: '', secret: false }); });
  return h('form', { key: env.id, class: 'card stack', onsubmit: (event) => { event.preventDefault(); save(); } },
    h('div', { class: 'row wrap', style: 'align-items:flex-end' }, h('div', { class: 'grow' }, field(t('Name'), input(value.name, (v) => edit(entry, (f) => { f.name = v; })), { id: `env-${env.id}`, error: errors.name })),
      active ? h('span', { style: 'padding-bottom:7px' }, badge(t('In use'), 'success')) : button(t('Use this one'), () => chooseEnvironment(env.id), { small: true }),
      button('', () => confirm({ title: t('Delete {name}?', { name: env.name }), text: t('Its variables and secrets are deleted. Tests that need them will fail.'), action: t('Delete environment'), danger: true, run: async () => { if (await mutate(() => api.del(`/test-environments/${env.id}`))) { delete state.forms[key]; await loadTests(); } } }), { small: true, kind: 'ghost', icon: 'trash', label: t('Delete {name}', { name: env.name }) })),
    agentNote(env.limits, 'environment', `/test-environments/${env.id}`),
    value.variables.length > 0 && h('div', { class: 'pairs' }, value.variables.map((item, i) => {
      const change = (name) => (v) => edit(entry, (f) => { f.variables[i][name] = v; });
      const shown = item.secret && !state.busy[`show-${item.key}`];
      return h('div', { key: item.key, class: 'row' },
        input(item.name, change('name'), { mono: true, placeholder: t('name'), 'aria-label': t('Name of variable {n}', { n: i + 1 }), 'aria-invalid': errors[`variables.${i}.name`] ? 'true' : undefined })({}),
        input(item.value, change('value'), { mono: true, type: shown ? 'password' : 'text', autocomplete: 'new-password', placeholder: item.secret ? t('value') : t('empty: the test decides'), 'aria-label': t('Value of variable {n}', { n: i + 1 }), onfocus: (event) => { if (/^•+$/.test(event.target.value)) event.target.select(); } })({}),
        check(t('Secret'), item.secret, change('secret')),
        button('', () => edit(entry, (f) => { f.variables.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove variable {n}', { n: i + 1 }) }));
    })),
    h('div', {}, button(t('Add variable'), add, { small: true, icon: 'plus' })),
    saveBar(entry, save));
}
export function environmentsScreen() {
  if (!state.tests) return loading();
  const { environments } = state.tests;
  return h('div', { class: 'page' }, h('div', { class: 'page-head' }, h('h1', { class: 'grow' }, t('Tests')), environments.length > 0 && button(t('New environment'), addEnvironment, { kind: 'primary', icon: 'plus' })), tabs('test-environments'),
    h('p', { class: 'muted', style: 'max-width:75ch' }, t('The same tests can run against your computer, a staging server or anything else. Keep what differs, such as addresses and keys, in an environment and write {{name}} in the tests. Secrets are never shown again, nor written into results.')),
    environments.length ? h('div', { class: 'stack', style: 'max-width:900px' }, environments.map(environmentCard)) : h('div', { class: 'card' }, empty(t('No environments yet'), t('Without one, tests use only their own variables.'), button(t('New environment'), addEnvironment, { kind: 'primary', icon: 'plus' }))));
}

// ---------------- import ----------------
const ACCEPT = '.json,.yaml,.yml,.har,.http,.rest,.bru,.txt';
export function openTestImport() {
  const key = 'new-test-import';
  delete state.forms[key];
  openDialog({ render: (id) => {
    const entry = form(key, { text: '', suite: '', split: 'folder', off: [] });
    const { value, errors, plan } = entry;
    const read = () => submit(entry, async (v) => { entry.plan = await api.post('/tests/import/preview', { text: v.text, split: v.split, ...(v.suite.trim() ? { suite: v.suite.trim() } : {}) }); entry.value.off = []; });
    const load = (text) => { entry.plan = null; edit(entry, (f) => { f.text = text; }); read(); };
    const chosen = plan ? plan.tests.filter((test) => !value.off.includes(test.name)) : [];
    const create = async () => {
      let made;
      if (!await submit(entry, async (v) => { made = await api.post('/tests/import', { text: v.text, split: v.split, workspaceId: state.workspace, names: chosen.map((test) => test.name), ...(v.suite.trim() ? { suite: v.suite.trim() } : {}) }); })) return;
      closeDialog(id);
      delete state.forms[key];
      await loadTests();
      const env = made.environments.find((item) => item.id !== state.tests.environmentId);
      toast([made.created.length && plural(made.created.length, '{n} test created', '{n} tests created'), made.environments.length && plural(made.environments.length, '{n} environment created', '{n} environments created')].filter(Boolean).join(', '), { kind: 'success', ...(env ? { ms: 15_000, action: { label: t('Use {name}', { name: env.name }), run: () => chooseEnvironment(env.id) } } : {}) });
      if (made.created.length === 1) go('test', { test: made.created[0].id, part: '' }); else go(made.created.length ? 'tests' : 'test-environments');
    };
    const flip = (name) => edit(entry, (f) => { f.off = f.off.includes(name) ? f.off.filter((other) => other !== name) : [...f.off, name]; });
    return dialogView({
      id, size: 'wide', title: t('Import tests'), dirty: () => !!value.text && isDirty(entry),
      body: h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); if (plan) create(); else read(); } },
        h('p', { class: 'small muted' }, t('Postman, Insomnia, Hoppscotch and Bruno collections, OpenAPI descriptions, HAR recordings of a browser, .http files and curl commands. Common assertions become checks. Scripts are never run.')),
        field(t('Paste it here'), longText(value.text, (v) => { entry.plan = null; edit(entry, (f) => { f.text = v; }); }, { rows: plan ? 4 : 10, placeholder: 'curl https://api.example.com/orders' }), { id: 'ti-text', error: errors.text }),
        h('div', { class: 'row wrap' }, fileInput(load, ACCEPT), !plan && button(entry.saving ? t('Reading…') : t('Read it'), read, { kind: 'primary', small: true, disabled: entry.saving || !value.text.trim() })),
        plan && [
          h('div', { class: 'row wrap', role: 'status' }, badge(plan.label, 'info'), h('span', { class: 'strong' }, plural(plan.tests.length, '{n} test', '{n} tests')), plan.environments.length > 0 && h('span', {}, plural(plan.environments.length, 'and {n} environment', 'and {n} environments'))),
          plan.warnings.map((text, i) => note('warning', h('span', { key: i }, text))),
          plan.tests.length > 0 && [h('div', { class: 'grid2' }, field(t('Suite'), input(value.suite, (v) => edit(entry, (f) => { f.suite = v; }), { placeholder: plan.tests[0].suite || t('None') }), { id: 'ti-suite' }), field(t('Make one test'), select(value.split, [['folder', t('for each folder')], ['collection', t('for all of it')], ['request', t('for each request')]], (v) => { edit(entry, (f) => { f.split = v; }); read(); }), { id: 'ti-split' })),
            h('div', { class: 'card flush', style: 'max-height:300px;overflow:auto' }, plan.tests.map((test) => h('div', { key: test.name, class: 'list-row' }, check(h('span', {}, h('span', { class: 'strong' }, test.name), h('span', { class: 'small muted', style: 'display:block' }, `${plural(test.steps.length, '{n} step', '{n} steps')}: ${test.steps.slice(0, 4).map((step) => step.name || step.type).join(', ')}${test.steps.length > 4 ? '…' : ''}`)), !value.off.includes(test.name), () => flip(test.name)))))],
        ],
        entry.failed && !errors.text && note('danger', entry.failed)),
      footer: (close) => [button(t('Cancel'), close), plan && button(entry.saving ? t('Creating…') : chosen.length ? plural(chosen.length, 'Create {n} test', 'Create {n} tests') : t('Create the environment'), create, { kind: 'primary', disabled: entry.saving || (!chosen.length && !plan.environments.length) })],
    });
  } });
}
