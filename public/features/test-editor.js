// Writing a test: its steps on the left, the chosen one on the right, and what
// happened to it the last time.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { plural, relative, t } from '../core/i18n.js';
import { edit, form, isDirty, mutate, state, submit, toast, update } from '../core/store.js';
import { href, replaceQuery } from '../core/data.js';
import { environmentOf, finished, isStale, loadTests, openTest, runDraft, showRow, stepOutcome, stopRun } from '../core/tests.js';
import { numeric } from '../core/drafts.js';
import { NO_VALUE, STEP_TYPES, at, copyOf, findStep, freshStep, moveStep, pathsOf, placeStep, rowsFromCsv, stepForApi, stepSays, stepTitle, tableOf, testDraft, testForApi, textFromTable, upTo, variablesBefore, walkSteps } from '../core/test-drafts.js';
import { badge, button, codeEditor, field, fold, icon, input, loading, menu, METHODS, miniToggle, moreMenu, note, openMenu, saveBar, segmented, select, suggest, templateInput, templateSuggestions, textarea, toggle } from '../components/base.js';
import { condition, routesOf } from './mock.js';
import { fileInput } from './import.js';
import { agentNote, deleteTest, duplicateTest, environmentSelect, runRows, viewSource } from './tests.js';
import { gotText, statusBadge, statusSign, stepDetail } from './test-result.js';
import { createWorkflow, freeWorkflowName } from '../core/workflows.js';
import { usedIn } from './used.js';

let catalog = null;
const PARTS = () => [['', t('Steps')], ['data', t('Variables and data')], ['settings', t('Settings')], ['runs', t('Runs')]];
const formKey = (test) => `test-${test.id}-edit`;
const mocks = () => state.endpoints.filter((ep) => ep.type === 'mock' && ep.protocol === 'http');
const endpointOf = (reference) => state.endpoints.find((ep) => ep.slug === reference || ep.id === reference || ep.name.toLowerCase() === String(reference).toLowerCase());
const seconds = (label, ms, onpick, { id, hint, error, min = 0 } = {}) => field(label, input(ms === '' ? '' : ms / 1000, (v) => onpick(v === '' ? 0 : Math.round(Number(v) * 1000)), { type: 'number', min, step: 'any' }), { id, hint: hint || t('In seconds'), error });

const loadCatalog = () => { if (!catalog) { catalog = []; api.get('/events/catalog').then((list) => { catalog = list; update(); }, () => {}); } };
// The form of a test with what can be done with it: on its own page, and beside a canvas.
function working(test, onSaved = () => {}) {
  const entry = form(formKey(test), testDraft(test));
  // After a refusal the step with the first mistake is the one to look at.
  const toMistake = () => { const found = Object.keys(entry.errors).map((path) => /^(?:steps|cleanup)\.\d+(?:\.steps\.\d+)*/.exec(path)).find(Boolean); const step = found && at(entry.value, found[0]); entry.mistake = step ? step.id : undefined; if (step && !state.route.params.part && state.test && state.test.id === test.id) choose(step.id); };
  const save = async () => { entry.notRun = false; const saved = await submit(entry, async (draft) => {
    const fresh = await api.patch(`/tests/${test.id}`, { ...testForApi(draft), baseVersion: test.version });
    if (state.test && state.test.id === fresh.id) state.test = fresh;
    loadTests().catch(() => {});
    onSaved(fresh);
    return testDraft(fresh);
  }); if (!saved) toMistake(); return saved; };
  const view = state.testView && state.testView.testId === test.id ? state.testView : null;
  const busy = view && view.run && !finished(view.run);
  const run = (until) => mutate(async () => {
    const draft = typeof until === 'string' ? upTo(entry.value, until) : entry.value;
    try { await runDraft(test, testForApi(draft)); Object.assign(entry, { errors: {}, failed: null }); }
    catch (error) { if (!error.fields || !Object.keys(error.fields).length) throw error; Object.assign(entry, { errors: error.fields, failed: error.message, notRun: true }); toMistake(); }
  }, { busy: `run-${test.id}` });
  return { entry, save, run, view, busy };
}
const barOf = (entry, save) => saveBar(entry, save, { ...(entry.notRun ? { failure: t('Not run. {reason}') } : {}), describe: (path) => placeOf(entry.value, path) });
// The parts of the editor for a test that is open beside a canvas.
export function testBeside(test, onSaved) {
  loadCatalog();
  const { entry, save, run, view, busy } = working(test, onSaved);
  const { value } = entry;
  const found = findStep(value, state.route.query.step);
  return {
    entry, busy, found, name: found && stepTitle(found.step), failed: () => failedLine(entry, view, busy),
    steps: () => h('div', { class: 'stack tight' }, value.steps.length > 0 && stepList(entry, 'steps', found), value.cleanup.length > 0 && [h('h4', {}, t('Clean-up')), stepList(entry, 'cleanup', found)], h('div', {}, addMenu(entry, 'steps', t('Add step')))),
    step: () => stepPanel(test, entry, found, run), bar: () => barOf(entry, save),
    // Enter in a field does not save, as on the page of the test.
    form: (...parts) => h('form', { class: 'stack', onsubmit: (event) => { event.preventDefault(); save(); }, onkeydown: noEnter }, parts),
  };
}
const noEnter = (event) => { if (event.key === 'Enter' && event.target.tagName === 'INPUT' && !event.defaultPrevented && !(event.ctrlKey || event.metaKey)) event.preventDefault(); };

// ---------------- the page ----------------
export function testScreen() {
  const { test } = state;
  if (!test || test.id !== state.route.params.test || !state.tests) return loading();
  loadCatalog();
  const part = PARTS().some(([id]) => id === state.route.params.part) ? state.route.params.part : '';
  const { entry, save, run, view, busy } = working(test);
  // A run of what was thrown away says nothing about the test that is left.
  entry.discarded = () => { if (state.testView && state.testView.own) openTest(test.id).catch(() => {}); };
  shortcuts = { run: () => (busy ? null : run()), save: () => (isDirty(entry) ? save() : null) };
  return h('div', { class: 'page test-page' },
    h('div', { class: 'page-head' },
      h('div', { class: 'grow' }, titleOf(test, entry), h('div', { class: 'row wrap small muted', style: 'margin-top:6px' }, view && view.run ? [statusBadge(view.run.status === 'queued' ? 'queued' : busy ? 'running' : (view.result && view.result.status) || view.run.status), h('span', {}, relative(view.run.startedAt)), view.older && h('span', {}, t('before the last change'))] : h('span', {}, t('Never run')), entry.value.suite && h('span', {}, entry.value.suite), !entry.value.enabled && badge(t('Off')))),
      environmentSelect(),
      // One button for both, so that the keyboard does not lose its place.
      button(busy ? t('Stop') : isDirty(entry) ? t('Run without saving') : t('Run'), busy ? () => stopRun(view.run.id) : () => run(), { kind: busy ? '' : 'primary', icon: busy ? 'stop' : 'play', waiting: !busy && (!!state.busy[`run-${test.id}`] || !entry.value.steps.length), 'aria-keyshortcuts': 'Control+Enter' }),
      moreMenu(t('More for this test'), [{ label: t('Duplicate'), icon: 'copy', run: () => duplicateTest(test) }, { label: t('See as text'), icon: 'eye', run: () => viewSource(test) }, { label: t('New workflow with it'), icon: 'flow', run: () => createWorkflow({ name: freeWorkflowName(test.name), testIds: [test.id] }) }, null, { label: t('Delete…'), icon: 'trash', danger: true, run: () => deleteTest(test) }])),
    h('nav', { class: 'tabs', 'aria-label': t('Parts of this test') }, PARTS().map(([id, label]) => h('a', { key: id, href: href('test', { test: test.id, part: id }), 'aria-current': id === part ? 'page' : undefined }, label))),
    part !== 'runs' && failedLine(entry, view, busy),
    part === '' && entry.value.description && h('p', { class: 'small muted', style: 'max-width:80ch' }, entry.value.description),
    part === '' && usedIn('test', test.id),
    part !== 'runs' && agentNote(test.limits, 'test', `/tests/${test.id}`),
    part === 'runs' ? runsPart() : h('form', { class: 'stack', key: part || 'steps', onsubmit: (event) => { event.preventDefault(); save(); }, onkeydown: noEnter },
      part === '' && stepsPart(test, entry, view, run), part === 'data' && dataPart(entry), part === 'settings' && settingsPart(entry),
      h('div', { class: 'inset dock' }, barOf(entry, save))));
}

// The name is changed where it stands; a new test asks for it at once.
function titleOf(test, entry) {
  if (state.busy.rename !== test.id) return h('div', { class: 'row title-row' }, h('h1', {}, entry.value.name || t('Untitled')), button('', () => { state.busy.rename = test.id; update(); }, { small: true, kind: 'ghost', icon: 'edit', label: t('Rename') }));
  const done = () => { if (state.busy.rename === test.id) { state.busy.rename = null; update(); } };
  return h('h1', {}, h('input', { class: 'input title-input', value: entry.value.name, 'aria-label': t('Name of the test'), oninput: (event) => edit(entry, (f) => { f.name = event.target.value; }), onblur: done, onkeydown: (event) => { if (['Enter', 'Escape'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); done(); } }, mount: (el) => { el.focus(); el.select(); } }));
}
// Why it failed, at the top: the step may be far down, or another one than the open one.
function failedLine(entry, view, busy) {
  if (busy || !view || !view.result || view.result.status !== 'failed') return null;
  const at_ = [...walkSteps(entry.value)].find(({ step }) => { const found = stepOutcome(step.id); return found && found.status === 'failed' && step.type !== 'group'; });
  const outcome = at_ && stepOutcome(at_.step.id);
  if (!at_) return view.result.message ? note('danger', h('span', { class: 'break' }, view.result.message)) : null;
  const where = view.run.environment ? t('Failed in {environment} at “{step}”:', { environment: view.run.environment, step: stepTitle(at_.step) }) : t('Failed at “{step}”:', { step: stepTitle(at_.step) });
  return note('danger', h('div', { class: 'row wrap' }, h('span', { class: 'grow break' }, h('strong', {}, where), ` ${outcome.message || t('failed')}`), button(t('Show'), () => { if (state.route.params.part) location.hash = href('test', { test: view.testId, part: '' }, { step: at_.step.id }); else choose(at_.step.id); requestAnimationFrame(() => requestAnimationFrame(() => { const el = document.getElementById('outcome'); if (el) el.scrollIntoView({ block: 'center' }); })); }, { small: true })));
}
// {{baseUrl}}/orders with the values that are known now, and where they come from.
function addressHint(text, entry) {
  const names = [...String(text || '').matchAll(/\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g)].map((found) => found[1]);
  if (!names.length) return null;
  const environment = environmentOf();
  const own = new Map(entry.value.variables.map((item) => [item.name.trim(), item.value]));
  const shared = new Map((environment ? environment.variables : []).filter((item) => !item.secret && (item.value !== '' || !own.has(item.name))).map((item) => [item.name, String(item.value)]));
  const known = (name) => (shared.has(name) ? shared.get(name) : own.get(name));
  let out = String(text);
  for (let i = 0; i < 3; i++) out = out.replace(/\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g, (all, name) => known(name) || all);
  const [first] = names;
  if (out === text) return known(first) === undefined ? null : t('{name} is empty. Give it a value.', { name: first });
  const from = shared.has(first) ? h('a', { class: 'link', href: href('test-environments') }, t('Change {name} in {environment}', { name: first, environment: environment.name })) : own.has(first) ? h('a', { class: 'link', href: href('test', { test: state.test.id, part: 'data' }) }, t('Change {name}', { name: first })) : null;
  return h('span', {}, t('Goes to {address}', { address: '' }), h('code', { class: 'break' }, out), from && [' · ', from]);
}

let shortcuts = null;
document.addEventListener('keydown', (event) => {
  if (state.route.name !== 'test' || !shortcuts || state.dialogs.length || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
  const action = event.key === 'Enter' ? shortcuts.run : event.key.toLowerCase() === 's' ? shortcuts.save : null;
  if (action) { event.preventDefault(); action(); }
});
// "steps.1.checks.0.value" in the words of the screen.
const FIELDS = () => ({ url: t('Address'), to: t('Send it to'), endpoint: t('Mock or webhook'), response: t('Response'), test: t('Test'), ms: t('Time'), checks: t('Check'), save: t('Saved value'), when: t('Condition'), headers: t('Headers'), query: t('Query'), body: t('Body'), values: t('Values'), variables: t('Variables'), data: t('Data'), each: t('List'), where: t('Condition'), messages: t('Message'), name: t('Name'), timeoutMs: t('Time limit') });
function placeOf(draft, path) {
  const words = [];
  const found = /^(steps|cleanup)\.\d+(?:\.steps\.\d+)*/.exec(path);
  const step = found && at(draft, found[0]);
  if (step) words.push(stepTitle(step));
  const [field, index] = path.slice(found ? found[0].length + 1 : 0).split('.');
  if (field) words.push(`${FIELDS()[field] || field}${/^\d+$/.test(index || '') ? ` ${Number(index) + 1}` : field === 'variables' && index ? ` ${index}` : ''}`);
  return words.join(' › ');
}

function runsPart() {
  const { testRuns } = state;
  if (!testRuns || testRuns.testId !== state.route.params.test) return loading();
  return testRuns.runs.length ? runRows(testRuns.runs) : h('p', { class: 'muted' }, t('This test has not run yet.'));
}

// ---------------- rows of names and values ----------------
function pairsEditor(list, change, { id, name = t('name'), value: hint = t('value'), add = t('Add variable'), suggestions = [] }) {
  return h('div', { class: 'stack tight' }, list.length > 0 && h('div', { class: 'pairs' }, list.map((item, i) => h('div', { key: i, class: 'row' },
    input(item.name, (v) => change((rows) => { rows[i].name = v; }), { mono: true, placeholder: name, 'aria-label': t('Name {n}', { n: i + 1 }) })({ id: `${id}-${i}-name` }),
    templateInput(item.value, (v) => change((rows) => { rows[i].value = v; }), suggestions, { placeholder: hint, 'aria-label': t('Value {n}', { n: i + 1 }) })({ id: `${id}-${i}-value` }),
    button('', () => change((rows) => { rows.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove {name}', { name: item.name || i + 1 }) })))),
  h('div', {}, button(add, () => { change((rows) => { rows.push({ name: '', value: '' }); }); requestAnimationFrame(() => requestAnimationFrame(() => { const next = document.getElementById(`${id}-${list.length - 1}-name`); if (next) next.focus(); })); }, { small: true, icon: 'plus' })));
}

// Data as a table, as it would be in a spreadsheet.
function tableEditor(table, put, latest) {
  // From what is there now, not from what was drawn: two cells may change in between.
  const change = (work) => { const table = latest(); const next = { columns: [...table.columns], rows: table.rows.map((row) => [...row]) }; work(next); put(textFromTable(next)); };
  const free = () => { let name = 'column'; for (let n = 2; table.columns.includes(name); n++) name = `column${n}`; return name; };
  return h('div', { class: 'scroll-x' }, h('table', { class: 'data sheet' },
    h('thead', {}, h('tr', {}, table.columns.map((name, i) => h('th', { key: i, scope: 'col' }, h('div', { class: 'row', style: 'gap:2px' }, input(name, () => {}, { mono: true, 'aria-label': t('Name of column {n}', { n: i + 1 }), onchange: (event) => { const wanted = event.target.value.trim(); if (wanted && !table.columns.includes(wanted)) change((next) => { next.columns[i] = wanted; }); else event.target.value = name; } })({}), button('', () => change((next) => { next.columns.splice(i, 1); for (const row of next.rows) row.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove column {name}', { name }) })))), h('th', {}, button('', () => change((next) => { next.columns.push(free()); for (const row of next.rows) row.push(''); }), { small: true, kind: 'ghost', icon: 'plus', label: t('Add column') })))),
    h('tbody', {}, table.rows.map((row, r) => h('tr', { key: r }, row.map((value, c) => h('td', { key: c }, input(value, (v) => change((next) => { next.rows[r][c] = v; }), { mono: true, 'aria-label': t('{column}, row {n}', { column: table.columns[c], n: r + 1 }) })({}))), h('td', {}, button('', () => change((next) => { next.rows.splice(r, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove row {n}', { n: r + 1 }) })))))));
}
function dataPart(entry) {
  const { value, errors } = entry;
  const environment = environmentOf();
  const covered = environment ? value.variables.filter((item) => environment.variables.some((other) => other.name === item.name.trim() && other.value !== '')).map((item) => item.name.trim()) : [];
  const put = (text) => edit(entry, (f) => { f.dataText = text; });
  const latest = () => tableOf(entry.value.dataText);
  const load = (text) => { const rows = rowsFromCsv(text); put(rows ? JSON.stringify(rows, null, 2) : text); };
  const table = value.dataText ? tableOf(value.dataText) : null;
  const mode = table && state.busy.dataMode !== 'json' ? 'table' : 'json';
  let count = 0;
  try { count = JSON.parse(value.dataText || '[]').length || 0; } catch { /* being typed */ }
  return h('div', { class: 'stack' },
    h('section', { class: 'card stack' }, h('div', {}, h('h2', {}, t('Variables')), h('p', { class: 'small muted' }, t('Write {{name}} anywhere in a step to use one. These are defaults: a variable of the environment with the same name takes their place.'))),
      pairsEditor(value.variables, (work) => edit(entry, (f) => work(f.variables)), { id: 'tv', suggestions: made() }),
      covered.length > 0 && note('', t('In {environment}, these come from the environment instead: {names}', { environment: environment.name, names: covered.join(', ') }))),
    h('section', { class: 'card stack' }, h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('Data')), h('p', { class: 'small muted' }, t('Optional. The test runs once for each row, and the columns are variables. A column called “name” names the row. A CSV file can be loaded.'))),
      table && segmented(t('View'), mode, [['table', t('Table')], ['json', 'JSON']], (v) => { state.busy.dataMode = v; update(); }), fileInput(load, '.csv,.tsv,.json,.txt'), value.dataText && button(t('Remove data'), () => put(''), { small: true, kind: 'ghost' })),
    !value.dataText ? h('div', {}, button(t('Add rows'), () => put(JSON.stringify([{ name: 'small', amount: 100 }, { name: 'large', amount: 999900 }], null, 2)), { small: true, icon: 'plus' }))
      : mode === 'table' ? [tableEditor(table, put, latest), h('div', {}, button(t('Add row'), () => { const { columns, rows } = latest(); put(textFromTable({ columns, rows: [...rows, columns.map(() => '')] })); }, { small: true, icon: 'plus' }))]
        : codeEditor(value.dataText, put, { rows: 12, label: t('Data') }),
    errors.data ? h('div', { class: 'error', role: 'alert' }, t(errors.data)) : count > 0 && h('p', { class: 'small muted' }, plural(count, 'Runs {n} time.', 'Runs {n} times.'))));
}
function settingsPart(entry) {
  const { value, errors } = entry;
  const change = (key, map = (v) => v) => (v) => edit(entry, (f) => { f[key] = map(v); });
  const suites = [...new Set(state.tests.tests.map((test) => test.suite).filter(Boolean))];
  const known = [[0, t('Never')], [5, t('Every 5 minutes')], [15, t('Every 15 minutes')], [60, t('Every hour')], [360, t('Every 6 hours')], [1440, t('Every day')]];
  return h('div', { class: 'card stack' },
    h('div', { class: 'grid2' }, field(t('Name'), input(value.name, change('name')), { id: 'ts-name', error: errors.name }), field(t('Suite'), suggest(value.suite, change('suite'), suites, { placeholder: t('Optional. Groups tests in the list') }), { id: 'ts-suite', error: errors.suite })),
    field(t('Tags'), input(value.tagsText, change('tagsText'), { placeholder: 'smoke, payments' }), { id: 'ts-tags', hint: t('Separated by commas. Run only some with: sidegate test --tag smoke'), error: errors.tags }),
    field(t('What it is for'), textarea(value.description, change('description'), { rows: 3 }), { id: 'ts-about' }),
    h('div', { class: 'grid3' }, seconds(t('Stop after'), value.timeoutMs, change('timeoutMs'), { id: 'ts-timeout', error: errors.timeoutMs, min: 1 }),
      field(t('Try again when it fails'), input(value.retries, change('retries', numeric), { type: 'number', min: 0, max: 10 }), { id: 'ts-retries', hint: t('Times. A test that passes only then is marked as unstable.'), error: errors.retries }),
      field(t('Run by itself'), select(value.everyMinutes, known.some(([n]) => n === value.everyMinutes) ? known : [...known, [value.everyMinutes, t('Every {n} minutes', { n: value.everyMinutes })]], change('everyMinutes', Number)), { id: 'ts-every', hint: t('While Sidegate is running, in the active environment.') })),
    toggle(t('Part of “Run all”'), value.enabled, () => change('enabled')(!value.enabled), { hint: t('Turned off, it runs only when it is started by itself or used by another test.') }));
}

// ---------------- list of steps ----------------
const typeItems = (add) => Object.entries(STEP_TYPES).map(([type, { label, hint, icon: name }]) => ({ label: t(label), hint: t(hint), icon: name, run: () => add(type) }));
function addMenu(entry, list, label, { small = true, kind = '' } = {}) {
  const add = (type) => { const step = freshStep(type); edit(entry, (f) => { at(f, list).push(step); }); choose(step.id); };
  return menu((props) => h('button', { type: 'button', class: `btn ${small ? 'sm' : ''} ${kind}`, ...props }, icon('plus', { w: 14 }), label), typeItems(add));
}
// Below the list on a small screen, so it is brought into view.
const choose = (id) => { replaceQuery({ ...state.route.query, step: id }); update(); if (window.innerWidth <= 900 && state.route.name === 'test') requestAnimationFrame(() => requestAnimationFrame(() => { const panel = document.getElementById('step-panel'); if (panel) panel.scrollIntoView({ block: 'start' }); })); };
let dragged = null;
function stepButton({ step, path, depth, index, total }, entry, chosen) {
  const outcome = stepOutcome(step.id);
  const wrong = Object.keys(entry.errors).some((key) => key.startsWith(`${path}.`) && !key.startsWith(`${path}.steps.`));
  const move = (by) => { edit(entry, (f) => { moveStep(f, step.id, by); }); requestAnimationFrame(() => { const el = document.getElementById(`step-${step.id}`); if (el) el.focus(); }); };
  // Dragged with the mouse; Alt and the arrows do the same.
  const half = (event) => { const box = event.currentTarget.getBoundingClientRect(); return event.clientY > box.top + box.height / 2; };
  const mark = (el, side) => { el.classList.toggle('drop-before', side === false); el.classList.toggle('drop-after', side === true); };
  return h('li', {
    key: step.id, draggable: 'true', style: depth ? `padding-left:${Math.min(depth, 5) * 18}px` : undefined,
    ondragstart: (event) => { dragged = step.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', stepTitle(step)); },
    ondragover: (event) => { if (!dragged) return; event.preventDefault(); mark(event.currentTarget, half(event)); }, ondragleave: (event) => mark(event.currentTarget),
    ondrop: (event) => { event.preventDefault(); mark(event.currentTarget); const id = dragged; dragged = null; if (id) edit(entry, (f) => { placeStep(f, id, step.id, half(event)); }); }, ondragend: () => { dragged = null; },
  },
    h('button', {
      type: 'button', id: `step-${step.id}`, class: `list-row step-row ${step.enabled ? '' : 'off'}`, 'aria-current': chosen ? 'true' : undefined, title: t('Drag it to another place, or press Alt and an arrow key'), onclick: () => choose(step.id),
      onkeydown: (event) => {
        if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); const by = event.key === 'ArrowUp' ? -1 : 1; if (index + by >= 0 && index + by < total) move(by); return; }
        const next = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (!next) return;
        event.preventDefault();
        const all = [...document.querySelectorAll('.step-row')];
        const to = all[all.indexOf(event.currentTarget) + next];
        if (to) { to.focus(); to.click(); }
      },
    }, h('span', { class: 'sign muted' }, icon(STEP_TYPES[step.type].icon, { w: 16 })), h('span', { class: 'grow break' }, h('span', { class: 'step-name' }, stepTitle(step)), stepSays(step) && h('span', { class: 'says' }, ` ${stepSays(step)}`)), wrong && badge(t('Fix'), 'danger'), !step.enabled ? badge(t('Off')) : outcome && statusSign(outcome.status)));
}
function stepList(entry, name, chosen) {
  const steps = [...walkSteps(entry.value)].filter((item) => item.path.startsWith(`${name}.`));
  const rows = [];
  for (const [i, item] of steps.entries()) {
    rows.push(stepButton(item, entry, chosen && chosen.step.id === item.step.id));
    if (item.step.type !== 'group') continue;
    // After the last step inside: the place to add another.
    const inside = steps.slice(i + 1).findIndex((other) => !other.path.startsWith(`${item.path}.`));
    const end = inside < 0 ? steps.length : i + 1 + inside;
    rows.push({ after: end, item });
  }
  const out = [];
  const waiting = [];
  let seen = 0;
  const flush = () => { while (waiting.length && waiting.at(-1).after <= seen) { const { item } = waiting.pop(); out.push(h('li', { key: `add-${item.step.id}`, style: `padding:6px 0 8px ${(Math.min(item.depth, 5) + 1) * 18 + 12}px` }, addMenu(entry, `${item.path}.steps`, t('Add step inside')))); } };
  for (const row of rows) { if (row.after !== undefined) { waiting.push(row); flush(); continue; } flush(); out.push(row); seen++; }
  flush();
  return h('ol', { class: 'card flush step-list' }, out);
}
function stepsPart(test, entry, view, run) {
  const { value } = entry;
  const chosen = findStep(value, state.route.query.step) || [...walkSteps(value)].find(({ step }) => { const found = stepOutcome(step.id); return found && found.status === 'failed' && step.type !== 'group'; }) || [...walkSteps(value)][0] || null;
  const rows = view && view.rows.length > 1 ? view.rows : [];
  return h('div', { class: 'split test' },
    h('div', { class: 'stack tight steps-side' },
      rows.length > 0 && field(t('Result of the row'), select(view.result ? view.result.id : '', rows.map((item) => ({ id: item.id, label: `${item.row || item.name}`, hint: item.status === 'failed' ? t('Failed') : item.status === 'passed' ? t('Passed') : t('Not run') })), (id) => showRow(id)), { id: 'row' }),
      value.steps.length ? stepList(entry, 'steps', chosen) : h('p', { class: 'muted' }, t('A test is a list of steps. They run from top to bottom, and the test stops at the first that fails.')),
      h('div', {}, addMenu(entry, 'steps', t('Add step'), { small: false })),
      h('div', { style: 'margin-top:14px' }, h('h3', {}, t('Clean-up')), h('p', { class: 'small muted' }, t('Always runs at the end, also after a failure.'))),
      value.cleanup.length > 0 && stepList(entry, 'cleanup', chosen), h('div', {}, addMenu(entry, 'cleanup', t('Add clean-up step')))),
    h('div', { class: 'stack', id: 'step-panel', key: chosen ? chosen.step.id : 'none' }, chosen ? stepPanel(test, entry, chosen, run) : h('div', { class: 'card' }, h('p', { class: 'muted' }, t('Add a step to begin.')))));
}

// ---------------- one step ----------------
function stepPanel(test, entry, { step, path, list, index, total }, run) {
  const change = (work) => edit(entry, (f) => work(at(f, path)));
  const put = (key, map = (v) => v) => (v) => change((s) => { s[key] = map(v); });
  const E = (key) => entry.errors[`${path}.${key}`];
  const kind = STEP_TYPES[step.type];
  const environment = environmentOf();
  const suggestions = variableSuggestions(variablesBefore(entry.value, step.id, environment ? environment.variables : [], (name) => (state.tests.tests.find((other) => other.name === name) || { gives: [] }).gives));
  const ctx = { entry, step, path, change, put, E, suggestions, id: `st-${step.id}`, text: (value, oninput, props) => templateInput(value, oninput, suggestions, props) };
  const outcome = stepOutcome(step.id);
  const stale = outcome && (() => { try { return isStale(stepForApi(step, path)); } catch { return true; } })();
  const remove = () => { const next = at(entry.value, list)[index + 1] || at(entry.value, list)[index - 1]; edit(entry, (f) => { at(f, list).splice(index, 1); }); choose(next ? next.id : undefined); };
  const actions = {
    onCheck: (from, op, on = 'body') => {
      const value = op === 'equals' ? (on === 'header' ? String(((step.type === 'expect' ? outcome.request : outcome.response).headers || {})[from] ?? '') : textAt(outcome, step, from)) : '';
      // A credential is not shown, so its value cannot be known here.
      const hidden = value.includes('••');
      change((s) => { s.checks.push({ on, path: from, op: hidden ? 'exists' : op, value: hidden ? '' : value }); });
      toast(hidden ? t('Its value is hidden, so the check is that it is there') : t('Check added'), { kind: 'success', ms: hidden ? 5000 : 2000 });
    },
    onSave: (from, on = 'body') => { const name = nameFor(from, step); change((s) => { s.save.push({ name, on, path: from, match: '' }); }); toast(t('Saved in {name}. Use it in later steps as {use}', { name, use: `{{${name}}}` }), { kind: 'success' }); },
  };
  return [
    h('section', { class: 'card stack' },
      h('div', { class: 'row' }, h('span', { class: 'sign muted' }, icon(kind.icon, { w: 18 })), h('h2', { class: 'grow' }, t(kind.label)),
        miniToggle(t('This step is on'), step.enabled, () => put('enabled')(!step.enabled)),
        h('span', { class: 'step-more' }, moreMenu(t('More for this step'), [
          { label: t('Run up to here'), hint: t('With its clean-up'), icon: 'play', run: () => run(step.id) }, null,
          ...[[t('Add a step before…'), 0], [t('Add a step after…'), 1]].map(([label, by]) => ({ label, icon: 'plus', run: () => openMenu(document.querySelector('#step-panel .step-more [aria-haspopup=menu]'), typeItems((type) => { const next = freshStep(type); edit(entry, (f) => { at(f, list).splice(index + by, 0, next); }); choose(next.id); })) })),
          { label: t('Duplicate'), icon: 'copy', run: () => { const copy = copyOf(step); edit(entry, (f) => { at(f, list).splice(index + 1, 0, copy); }); choose(copy.id); } },
          ...(index > 0 ? [{ label: t('Move up'), icon: 'up', run: () => edit(entry, (f) => { moveStep(f, step.id, -1); }) }] : []), ...(index < total - 1 ? [{ label: t('Move down'), icon: 'down', run: () => edit(entry, (f) => { moveStep(f, step.id, 1); }) }] : []), null,
          { label: t('Remove'), icon: 'trash', danger: true, run: remove },
        ]))),
      E('type') && note('danger', E('type')),
      EDITORS[step.type](ctx, test),
      options(ctx)),
    kind.sources.length > 0 && checksCard(ctx, outcome, stale),
    outcome && !['queued', 'running'].includes(outcome.status) && outcome.status !== 'not_run' && h('section', { class: 'card stack', key: 'outcome', id: 'outcome' }, h('div', { class: 'row' }, h('h2', { class: 'grow' }, t('What happened')), stale && badge(t('Changed since'), 'warning'), statusBadge(outcome.status), outcome.tries > 1 && badge(t('{n} tries', { n: outcome.tries }))), stepDetail(stale ? outcome : { ...outcome, checks: elsewhere(step, outcome).length ? elsewhere(step, outcome) : null, saved: null }, `now-${step.id}`, actions)),
    kind.sources.length > 0 && step.type !== 'set' && step.type !== 'check' && saveCard(ctx, stale ? null : outcome),
  ];
}
// The results of the checks written here come after those a step has of its own, such
// as how often a call came.
const ownResults = (step, outcome) => { const all = (outcome && outcome.checks) || []; const first = step.type === 'expect' ? 1 : 0; return all.length >= first + step.checks.length ? all.slice(first, first + step.checks.length) : []; };
const elsewhere = (step, outcome) => { const shown = new Set(ownResults(step, outcome)); return ((outcome && outcome.checks) || []).filter((item) => !shown.has(item)); };
const bodyOf = (outcome, step) => (outcome ? (step.type === 'expect' ? outcome.request : outcome.response) || {} : {}).body;
function textAt(outcome, step, path) {
  let value;
  try { value = JSON.parse(bodyOf(outcome, step)); } catch { return ''; }
  for (const key of path.match(/[^.[\]"]+/g) || []) value = value == null ? value : value[key];
  return value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}
function nameFor(path, step) {
  const last = (path.match(/[A-Za-z_][\w-]*/g) || ['value']).at(-1);
  const taken = new Set(step.save.map((item) => item.name));
  // The id in an answer to /orders is that of an order.
  const place = step.type === 'request' ? step.url.replace(/^(\{\{[^}]*\}\}|https?:\/\/[^/]+)/, '').split(/[/?#]/).filter((part) => /^[a-z][\w-]*$/i.test(part) && !/^(v\d+|api)$/i.test(part)).at(-1) : step.type === 'event' || step.type === 'expect' ? 'event' : '';
  const thing = ((path.match(/[A-Za-z_]\w*/g) || []).at(-2) || place || 'item').replace(/ies$/, 'y').replace(/s$/, '').replace(/[-_](\w)/g, (_all, letter) => letter.toUpperCase());
  const base = last === 'id' ? `${thing}Id` : last;
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  return name;
}
function variableSuggestions(names) {
  return [...names.map(({ name, description }) => ({ token: `{{${name}}}`, group: t('Variables'), label: name, description })), ...made()];
}
const made = () => templateSuggestions('mockResponse').filter((item) => item.group === t('Generated'));

// ---------------- checks and saved values ----------------
const SOURCES = () => ({ status: t('Status'), body: t('Body'), header: t('Header'), time: t('Time in ms'), text: t('Body as text'), size: t('Size in bytes'), method: t('Method'), path: t('Path'), query: t('Query'), count: t('How many'), result: t('Result'), variable: t('Variable') });
const OPS = () => [['equals', t('is')], ['not_equal', t('is not')], ['contains', t('contains')], ['not_contains', t('does not contain')], ['exists', t('is there')], ['not_exists', t('is not there')], ['empty', t('is empty')], ['not_empty', t('is not empty')], ['>', t('is more than')], ['>=', t('is at least')], ['<', t('is less than')], ['<=', t('is at most')], ['in', t('is one of')], ['length', t('has this many items')], ['type', t('is of type')], ['regex', t('matches the pattern')], ['not_regex', t('does not match the pattern')], ['matches', t('contains this JSON')], ['schema', t('fits this JSON Schema')]];
const HAS_PATH = { body: 'data.id', header: 'content-type', query: 'page', variable: 'orderId', result: 'p95' };
const RESULTS = () => ({
  request: [['redirects', t('How many redirects were followed')], ['url', t('Where they led')], ['answered', t('Sent many times: answers that came')], ['failed', t('… that did not')], ['p95', t('… time in ms that 95% stayed under')], ['p50', t('… the middle time in ms')], ['maxMs', t('… the slowest, in ms')]],
  event: [['sent.id', t('Id of the event that was sent')], ['sent', t('The whole event')], ['signature', t('Sent to a webhook of Sidegate: valid or invalid')], ['outcome', t('… what became of it')], ['delivered', t('Repeated: how many were accepted')], ['sends', t('… how often it was sent')], ['retried', t('… how often again after an error')], ['badSignaturesAccepted', t('… bad signatures that got through')]],
  websocket: [['[0]', t('The first message')], ['[1]', t('The second message')]],
});
function pathField(item, onpick, { id, step, outcome, names, label }) {
  if (!HAS_PATH[item.on]) return null;
  const list = item.on === 'body' ? pathsOf(bodyOf(outcome, step) || '') : item.on === 'header' ? Object.keys((outcome && (outcome.response || outcome.request) || {}).headers || {}) : item.on === 'variable' ? names : item.on === 'result' ? (RESULTS()[step.type] || []).map(([id, hint]) => ({ id, label: id, hint })) : [];
  return h('div', { class: 'path', style: 'flex:2 1 150px' }, suggest(item.path, onpick, list, { mono: true, 'aria-label': label, placeholder: item.on === 'body' ? t('field, or empty for all') : HAS_PATH[item.on] })({ id }));
}
function checkRow(check, i, ctx, { change, remove, outcome, sources, label, result }) {
  const { step, suggestions, E, id } = ctx;
  const names = suggestions.filter((item) => item.group === t('Variables')).map((item) => item.label);
  const wide = ['matches', 'schema'].includes(check.op);
  const key = `${id}-check-${i}`;
  const error = E && ['on', 'path', 'op', 'value'].map((name) => E(`checks.${i}.${name}`)).find(Boolean);
  const value = check.op === 'type' ? select(check.value, ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'], (v) => change('value', v), { 'aria-label': t('Type') })() : templateInput(check.value, (v) => change('value', v), suggestions, { 'aria-label': t('Expected value'), placeholder: check.op === 'in' ? '200, 201' : t('value'), 'aria-invalid': error ? 'true' : undefined })({ id: `${key}-value` });
  const hasPath = !!HAS_PATH[check.on];
  const hasValue = !NO_VALUE.test(check.op) && !wide;
  return h('div', { key: i, class: 'stack tight' }, h('div', { class: `check-row ${hasPath ? '' : 'no-path'} ${hasValue ? '' : 'no-value'} ${remove ? '' : 'alone'}` },
    remove && h('div', { class: 'mark' }, result ? statusSign(result.passed ? 'passed' : 'failed', { size: 15 }) : null),
    h('div', { class: 'on' }, select(check.on, sources.map((name) => [name, SOURCES()[name]]), (v) => change('on', v), { 'aria-label': label || t('What to check') })()),
    pathField(check, (v) => change('path', v), { id: `${key}-path`, step, outcome, names, label: t('Name or path') }),
    h('div', { class: 'op' }, select(check.op, OPS(), (v) => change('op', v), { 'aria-label': t('Comparison') })()),
    hasValue && h('div', { class: 'value' }, value),
    remove && button('', remove, { small: true, kind: 'ghost', icon: 'x', label: t('Remove check {n}', { n: i + 1 }) })),
  wide && codeEditor(check.value, (v) => change('value', v), { rows: 5, label: check.op === 'schema' ? t('JSON Schema') : t('Expected JSON'), suggestions, key: `${key}-code` }),
  wide && check.op === 'matches' && h('p', { class: 'hint' }, t('Other fields are allowed. "*" stands for any value.')),
  result && !result.passed && h('p', { class: 'small t-danger got' }, gotText(result)),
  error && h('div', { class: 'error', role: 'alert' }, t(error)));
}
function checksCard(ctx, outcome, stale) {
  const { step, change } = ctx;
  const { sources } = STEP_TYPES[step.type];
  const answer = step.type === 'request' || step.type === 'event';
  const add = () => change((s) => { s.checks.push({ on: sources[0] === 'status' && s.checks.some((item) => item.on === 'status') ? 'body' : sources[0], path: '', op: 'equals', value: sources[0] === 'status' && !s.checks.some((item) => item.on === 'status') ? '200' : '' }); });
  return h('section', { class: 'card stack', key: 'checks' },
    h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('h2', {}, t('Checks')), h('p', { class: 'small muted' }, step.type === 'expect' ? t('What must be true for the last call that matched. How often it came is checked above.') : answer ? t('What must be true for the answer. Without a check of the status, 400 and above count as a failure.') : t('What must be true.')))),
    !step.checks.length && answer && h('p', { class: 'small muted' }, outcome ? t('Click a name in the answer below to check its value.') : t('Run the test once, then click a value of the answer to check it.')),
    step.checks.map((check, i) => checkRow(check, i, ctx, { outcome, sources, result: stale ? null : ownResults(step, outcome)[i], change: (key, v) => change((s) => { s.checks[i][key] = v; if (key === 'on') s.checks[i].path = ''; }), remove: () => change((s) => { s.checks.splice(i, 1); }) })),
    h('div', {}, button(t('Add check'), add, { small: true, icon: 'plus' })));
}
function saveCard(ctx, outcome) {
  const { step, change, E, id } = ctx;
  const { sources } = STEP_TYPES[step.type];
  return h('section', { class: 'card stack', key: 'save' },
    h('div', {}, h('h2', {}, t('Save for later')), h('p', { class: 'small muted' }, t('Keeps a value in a variable for the steps that follow.'))),
    step.save.map((item, i) => {
      const put = (key) => (v) => change((s) => { s.save[i][key] = v; if (key === 'on') s.save[i].path = ''; });
      const error = E(`save.${i}.name`) || E(`save.${i}.on`);
      return h('div', { key: i, class: 'stack tight' }, h('div', { class: 'row wrap' },
        h('div', { style: 'flex:1.4 1 130px' }, input(item.name, put('name'), { mono: true, placeholder: 'orderId', 'aria-label': t('Variable {n}', { n: i + 1 }), 'aria-invalid': error ? 'true' : undefined })({ id: `${id}-save-${i}` })), h('span', { class: 'muted small' }, t('from')),
        h('div', { style: 'flex:1 1 110px' }, select(item.on, sources.filter((name) => name !== 'variable').map((name) => [name, SOURCES()[name]]), put('on'), { 'aria-label': t('Where from') })()),
        pathField(item, put('path'), { id: `${id}-save-${i}-path`, step, outcome, names: [], label: t('Name or path') }),
        (item.on === 'text' || item.on === 'header' || item.match) && h('div', { style: 'flex:2 1 140px' }, input(item.match, put('match'), { mono: true, placeholder: t('pattern, optional: code=(\\d+)'), 'aria-label': t('Pattern') })({})),
        button('', () => change((s) => { s.save.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove variable {n}', { n: i + 1 }) })), outcome && outcome.saved && item.name in outcome.saved && h('p', { class: 'small muted' }, h('code', { class: 'break' }, `${item.name} = ${typeof outcome.saved[item.name] === 'object' ? JSON.stringify(outcome.saved[item.name]).slice(0, 120) : String(outcome.saved[item.name]).slice(0, 120)}`)), error && h('div', { class: 'error', role: 'alert' }, t(error)));
    }),
    h('div', {}, button(t('Save a value'), () => change((s) => { s.save.push({ name: '', on: sources[0] === 'status' ? 'body' : sources[0], path: '', match: '' }); }), { small: true, icon: 'plus' })));
}

// ---------------- what every step can do ----------------
function options(ctx) {
  const { step, put, change, E, id } = ctx;
  const set = [step.when && t('condition'), step.delayMs > 0 && t('delay'), step.retry && t('tries again'), step.continueOnFailure && t('goes on after a failure')].filter(Boolean);
  const wrong = ['when', 'delayMs', 'retry'].some((key) => Object.keys(ctx.entry.errors).some((name) => name.startsWith(`${ctx.path}.${key}`)));
  const canRetry = !['wait', 'set', 'mock', 'expect', 'check'].includes(step.type);
  return fold([t('Name, timing and conditions'), set.length > 0 && h('span', { class: 'small muted' }, ` · ${set.join(', ')}`)], h('div', { class: 'stack' },
    h('div', { class: 'grid2' }, field(t('Name'), input(step.name, put('name'), { placeholder: stepTitle({ ...step, name: '' }) }), { id: `${id}-name`, error: E('name') }), seconds(t('Wait before it'), step.delayMs, put('delayMs'), { id: `${id}-delay`, error: E('delayMs') })),
    canRetry && toggle(t('Try again until it passes'), !!step.retry, () => change((s) => { s.retry = s.retry ? null : { withinMs: 5000, everyMs: 500 }; }), { hint: t('For what takes a moment to be ready, such as a job in the background.') }),
    step.retry && h('div', { class: 'grid2' }, seconds(t('For at most'), step.retry.withinMs, (v) => change((s) => { s.retry.withinMs = v; }), { id: `${id}-within`, error: E('retry.withinMs') }), seconds(t('Pause between tries'), step.retry.everyMs, (v) => change((s) => { s.retry.everyMs = v; }), { id: `${id}-every`, error: E('retry.everyMs') })),
    toggle(t('Only under a condition'), !!step.when, () => change((s) => { s.when = s.when ? null : { on: 'variable', path: '', op: 'equals', value: '' }; })),
    step.when && checkRow(step.when, 'when', { ...ctx, E: null }, { sources: ['variable'], change: (key, v) => change((s) => { s.when[key] = v; }), label: t('What the condition is about') }), (E('when.path') || E('when.value')) && h('div', { class: 'error', role: 'alert' }, t(E('when.path') || E('when.value'))),
    toggle(t('Go on when it fails'), step.continueOnFailure, () => put('continueOnFailure')(!step.continueOnFailure), { hint: t('The test still fails, but the next steps run too.') })), { open: wrong });
}

// ---------------- editors by type ----------------
const endpointField = (label, value, onpick, list, { id, error, hint }) => field(label, suggest(value, onpick, list.map((ep) => ({ id: ep.slug, label: ep.slug, hint: ep.name })), { mono: true, placeholder: t('slug of a mock or webhook') }), { id, error, hint });
const EDITORS = {
  request({ entry, step, put, change, E, text, suggestions, id }) {
    const part = state.busy[`${id}-part`] || 'body';
    const count = (value) => value.split('\n').filter((line) => line.trim()).length;
    const wrong = (key) => E(key) && badge('!', 'danger');
    const parts = [['body', t('Body'), step.bodyType !== 'none' && '•'], ['headers', t('Headers'), count(step.headersText)], ['query', t('Query'), count(step.queryText)], ['auth', t('Sign-in'), (step.auth.type !== 'none' || !step.cookies) && '•'], ['more', t('Repeat and limits'), step.times > 1 && `${step.times}×`]];
    const auth = (key) => (v) => change((s) => { s.auth[key] = v; });
    return h('div', { class: 'stack' },
      h('div', { class: 'row top' }, h('div', { style: 'width:120px;flex-shrink:0' }, field(t('Method'), select(step.method, METHODS, put('method')), { id: `${id}-method` })), h('div', { class: 'grow' }, field(t('Address'), text(step.url, put('url'), { placeholder: '{{baseUrl}}/orders' }), { id: `${id}-url`, error: E('url'), hint: addressHint(step.url, entry) }))),
      h('div', { class: 'tabs', role: 'group', 'aria-label': t('Parts of the request') }, parts.map(([key, label, mark]) => h('button', { key, type: 'button', 'aria-selected': undefined, 'aria-pressed': String(key === part), class: key === part ? 'on' : '', onclick: () => { state.busy[`${id}-part`] = key; update(); } }, label, mark ? h('span', { class: 'muted' }, mark) : null, wrong(key)))),
      part === 'body' && h('div', { class: 'stack tight' },
        segmented(t('Kind of body'), step.bodyType, [['none', t('None')], ['json', 'JSON'], ['form', t('Form')], ['multipart', t('Files')], ['graphql', 'GraphQL'], ['text', t('Text')]], (v) => change((s) => { s.bodyType = v; if (v === 'json' && !s.body.trim()) s.body = '{\n  \n}'; if (v === 'form' && !s.body.trim()) s.body = '{\n  "name": "value"\n}'; if (v === 'multipart' && !s.body.trim()) s.body = '{\n  "note": "value",\n  "file": { "filename": "a.txt", "content": "text" }\n}'; if (v === 'graphql' && !s.body.trim()) s.body = '{\n  health\n}'; })),
        step.bodyType !== 'none' && codeEditor(step.body, put('body'), { key: `${id}-${step.bodyType}`, language: step.bodyType === 'graphql' ? 'graphql' : step.bodyType === 'text' ? 'text' : 'json', rows: 8, label: t('Body'), suggestions }),
        ['form', 'multipart'].includes(step.bodyType) && h('p', { class: 'hint' }, step.bodyType === 'form' ? t('One field per line, written as JSON.') : t('Fields as JSON. A file has “filename” and “content”, or “base64” for other than text.')),
        step.bodyType === 'graphql' && h('div', { class: 'field' }, h('span', { class: 'label' }, t('Variables')), codeEditor(step.variables, put('variables'), { key: `${id}-gv`, rows: 4, label: t('GraphQL variables'), suggestions })),
        E('body') && h('div', { class: 'error', role: 'alert' }, t(E('body')))),
      part === 'headers' && field(t('Headers'), textarea(step.headersText, put('headersText'), { mono: true, rows: 5, placeholder: 'X-Request-Id: {{uuid}}' }), { id: `${id}-headers`, hint: t('One per line, as “Name: value”. The type of the body is added by itself.'), error: E('headers') }),
      part === 'query' && field(t('Query'), textarea(step.queryText, put('queryText'), { mono: true, rows: 4, placeholder: 'page: 1' }), { id: `${id}-query`, hint: t('One per line, as “name: value”. Added to what the address already has.'), error: E('query') }),
      part === 'auth' && h('div', { class: 'stack' }, segmented(t('Sign-in'), step.auth.type, [['none', t('None')], ['bearer', 'Bearer'], ['basic', 'Basic'], ['apikey', t('API key')]], auth('type')),
        step.auth.type === 'bearer' && field('Token', text(step.auth.token, auth('token'), { placeholder: '{{token}}' }), { id: `${id}-token`, hint: t('Save it from a sign-in step, or keep it as a secret of an environment.') }),
        step.auth.type === 'basic' && h('div', { class: 'grid2' }, field(t('User'), text(step.auth.user, auth('user')), { id: `${id}-user` }), field(t('Password'), text(step.auth.pass, auth('pass'), { placeholder: '{{password}}' }), { id: `${id}-pass` })),
        step.auth.type === 'apikey' && h('div', { class: 'grid3' }, field(t('Name'), text(step.auth.name, auth('name')), { id: `${id}-key` }), field(t('Value'), text(step.auth.token, auth('token'), { placeholder: '{{apiKey}}' }), { id: `${id}-token` }), field(t('Sent in'), select(step.auth.in, [['header', t('a header')], ['query', t('the address')]], auth('in')), { id: `${id}-in` })),
        toggle(t('Send the cookies of earlier answers'), step.cookies, () => put('cookies')(!step.cookies), { hint: t('Turn it off to see what someone gets who is not signed in.') })),
      part === 'more' && h('div', { class: 'stack' }, h('div', { class: 'grid3' }, field(t('Send it'), input(step.times, put('times', numeric), { type: 'number', min: 1, max: 1000 }), { id: `${id}-times`, hint: t('Times. Checks look at every answer.'), error: E('times') }), field(t('At the same time'), input(step.concurrency, put('concurrency', numeric), { type: 'number', min: 1, max: 50 }), { id: `${id}-concurrency`, error: E('concurrency') }), seconds(t('Give up after'), step.timeoutMs, put('timeoutMs'), { id: `${id}-timeout`, error: E('timeoutMs') })),
        toggle(t('Follow redirects'), step.followRedirects, () => put('followRedirects')(!step.followRedirects))));
  },
  event({ step, put, change, E, text, suggestions, id }) {
    const provider = catalog.find((item) => item.id === step.provider);
    const hooks = state.endpoints.filter((ep) => ep.type === 'inspector' && ep.protocol === 'http');
    const count = (label, key, hint) => field(label, input(step[key], put(key, numeric), { type: 'number', min: 0 }), { id: `${id}-${key}`, error: E(key), hint });
    const target = endpointOf(step.to);
    const own = step.ownBody || !step.provider;
    return h('div', { class: 'stack' },
      h('div', { class: 'grid2' }, field(t('Provider'), select(step.provider, [['', t('None: my own event')], ...catalog.map((item) => [item.id, item.name])], (v) => change((s) => { s.provider = v; const found = catalog.find((item) => item.id === v); s.event = found ? found.events[0].type : ''; if (!v && !s.body) s.body = '{\n  "type": "example",\n  "id": "evt_{{randomInt 1000 9999}}"\n}'; })), { id: `${id}-provider` }),
        provider && field(t('Event'), select(step.event, provider.events.map((item) => item.type), put('event')), { id: `${id}-event` })),
      field(t('Send it to'), suggest(step.to, put('to'), hooks.map((ep) => ({ id: ep.slug, label: ep.slug, hint: ep.name })), { mono: true, placeholder: t('slug of a webhook, or the address of your app') }), { id: `${id}-to`, error: E('to'), hint: target ? (target.forwardTarget ? t('It passes on what it receives to {url}.', { url: target.forwardTarget }) : t('A webhook of Sidegate. It stores the event; it does not reach your app unless it forwards.')) : t('For example {{baseUrl}}/webhooks/stripe') }),
      !target && field(t('Signing secret'), text(step.secret, put('secret'), { placeholder: '{{signingSecret}}' }), { id: `${id}-secret`, hint: t('The one your app expects. Without it the event is sent unsigned.') }),
      step.provider && toggle(t('With a body of my own'), step.ownBody, () => change((s) => { s.ownBody = !s.ownBody; if (s.ownBody && !s.body) s.body = (provider && provider.events.find((item) => item.type === s.event) || { body: '{}' }).body; })),
      own && codeEditor(step.body, put('body'), { rows: 9, label: t('Body'), suggestions, key: `${id}-body` }),
      fold(t('Repeats, order and signatures'), h('div', { class: 'stack' },
        h('div', { class: 'grid3' }, count(t('Different events'), 'copies'), count(t('Extra copies of each'), 'duplicates', t('Providers do send twice')), count(t('At the same time'), 'concurrency'), count(t('Retries after an error'), 'retries'), count(t('With a wrong signature'), 'badSignatures', t('They must be refused'))),
        toggle(t('Out of order'), step.shuffle, () => put('shuffle')(!step.shuffle)),
        seconds(t('Signed this long ago'), step.signedAgoMs, put('signedAgoMs'), { id: `${id}-ago`, error: E('signedAgoMs'), hint: t('In seconds. An old signature should be refused; most providers say after 300.') })), { open: step.copies > 1 || step.duplicates > 0 || step.shuffle || step.retries > 0 || step.badSignatures > 0 || step.signedAgoMs > 0 }),
      fold(t('Headers'), field(t('Headers'), textarea(step.headersText, put('headersText'), { mono: true, rows: 3, placeholder: 'X-Example: value' }), { id: `${id}-headers`, error: E('headers'), hint: t('One per line') })));
  },
  expect({ step, put, change, E, id }) {
    const ep = endpointOf(step.endpoint);
    const routes = ep && ep.type === 'mock' ? [...new Set(routesOf(ep).map((route) => route.path))] : [];
    return h('div', { class: 'stack' },
      endpointField(t('Which mock or webhook'), step.endpoint, put('endpoint'), state.endpoints.filter((item) => ['http', 'graphql'].includes(item.protocol)), { id: `${id}-endpoint`, error: E('endpoint'), hint: ep ? ep.name : step.endpoint && !step.endpoint.includes('{{') ? t('There is none with this name yet.') : undefined }),
      h('div', { class: 'grid3' }, field(t('Must be called'), select(step.count, [['atLeast', t('at least')], ['exactly', t('exactly')], ['atMost', t('at most')], ['between', t('between')], ['none', t('not at all')]], (v) => change((s) => { s.count = v; if (v === 'between' && s.most === '') s.most = s.number + 1; if (v !== 'none' && !s.number) s.number = 1; })), { id: `${id}-count` }),
        step.count !== 'none' && field(step.count === 'between' ? t('From') : t('Times'), input(step.number, put('number', numeric), { type: 'number', min: 0 }), { id: `${id}-number`, error: E('exactly') || E('atLeast') || E('atMost') }), step.count === 'between' && field(t('To'), input(step.most, put('most', numeric), { type: 'number', min: 0 }), { id: `${id}-most` }),
        seconds(step.count === 'none' ? t('Watch for') : t('Wait up to'), step.withinMs, put('withinMs'), { id: `${id}-within`, error: E('withinMs') }),
        step.count === 'exactly' && seconds(t('Then watch for more'), step.watchMs, put('watchMs'), { id: `${id}-watch`, error: E('watchMs'), hint: t('In seconds. One call too many often comes a little later.') })),
      h('div', { class: 'grid2' }, field(t('Method'), select(step.method, [['', t('Any')], ...METHODS], put('method')), { id: `${id}-method` }), field(t('Path'), suggest(step.path, put('path'), routes, { mono: true, placeholder: t('any') }), { id: `${id}-path` })),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('And with')), step.where.map((rule, i) => h('div', { key: i, class: 'row' }, condition(rule, 'field', (key, v) => change((s) => { s.where[i][key] = v; }), `${id}-where-${i}`), button('', () => change((s) => { s.where.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove condition {n}', { n: i + 1 }) }))), h('div', {}, button(t('Add condition'), () => change((s) => { s.where.push({ field: 'body', key: '', op: 'equals', value: '' }); }), { small: true, icon: 'plus' }))),
      ep && ep.signed && field(t('Signature'), select(step.signature, [['', t('Any')], ['valid', t('Valid')], ['invalid', t('Not valid')]], put('signature')), { id: `${id}-signature` }),
      toggle(t('Only calls since the last time I looked'), step.onlyNew, () => put('onlyNew')(!step.onlyNew), { hint: t('Otherwise every call since the test began counts.') }));
  },
  mock({ step, put, change, E, suggestions, id }) {
    const ep = endpointOf(step.endpoint);
    const routes = ep && ep.type === 'mock' && ep.protocol === 'http' ? routesOf(ep) : [];
    const label = (route) => `${route.methods.join(', ')} ${route.path}`;
    const answers = routes.filter((route) => !step.route || label(route) === step.route || `${route.methods[0]} ${route.path}` === step.route).flatMap((route) => route.scenarios.map((item) => ({ id: item.name, label: item.name, hint: `${item.status}${routes.length > 1 ? ` · ${label(route)}` : ''}` })));
    return h('div', { class: 'stack' },
      endpointField(t('Mock'), step.endpoint, put('endpoint'), step.action === 'respond' ? mocks() : state.endpoints, { id: `${id}-endpoint`, error: E('endpoint'), hint: ep ? ep.name : undefined }),
      segmented(t('What to do'), step.action, [['respond', t('Choose its answer')], ['fail', t('Make it fail')], ['remember', t('Give it values')], ['reset', t('Start over')]], put('action')),
      step.action === 'respond' && h('div', { class: 'grid2' }, routes.length > 1 && field(t('Route'), select(step.route, [['', t('Any with this response')], ...routes.map((route) => [`${route.methods[0]} ${route.path}`, label(route)])], put('route')), { id: `${id}-route` }), field(t('Response'), suggest(step.response, put('response'), answers), { id: `${id}-response`, error: E('response'), hint: t('Its name. It answers with it until the test ends, whatever its rules say.') })),
      step.action === 'fail' && h('div', { class: 'grid2' }, field(t('How many calls'), input(step.times, put('times', numeric), { type: 'number', min: 1 }), { id: `${id}-times`, error: E('times') }), field(t('Status'), input(step.status, put('status', numeric), { type: 'number', min: 200, max: 599 }), { id: `${id}-status`, error: E('status') })),
      step.action === 'remember' && pairsEditor(step.values, (work) => change((s) => work(s.values)), { id: `${id}-values`, add: t('Add value'), suggestions }),
      step.action === 'reset' && h('p', { class: 'small muted' }, t('Forgets what it remembers and begins its sequences again. Its history of requests is kept.')));
  },
  wait: ({ step, put, E, id }) => h('div', { class: 'stack' }, seconds(t('Time'), step.ms, put('ms'), { id: `${id}-ms`, error: E('ms') }), h('p', { class: 'small muted' }, t('To wait for something to happen, “Expect a call” or “Try again until it passes” are faster and more reliable.'))),
  set: ({ step, change, suggestions, id }) => pairsEditor(step.values, (work) => change((s) => work(s.values)), { id: `${id}-values`, suggestions }),
  check: () => h('p', { class: 'small muted' }, t('Compares variables: values that earlier steps saved, or that come from the environment.')),
  websocket({ step, put, change, E, suggestions, id }) {
    const sockets = state.endpoints.filter((ep) => ep.protocol === 'websocket');
    return h('div', { class: 'stack' },
      field(t('Address'), suggest(step.url, put('url'), sockets.map((ep) => ({ id: ep.slug, label: ep.slug, hint: ep.name })), { mono: true, placeholder: 'ws://localhost:3000/live' }), { id: `${id}-url`, error: E('url'), hint: t('An address, or the slug of a WebSocket mock.') }),
      step.messages.map((message, i) => h('div', { key: i, class: 'card inset stack tight' }, h('div', { class: 'row' }, h('h3', { class: 'grow' }, t('Message {n}', { n: i + 1 })), button('', () => change((s) => { s.messages.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove message {n}', { n: i + 1 }) })),
        h('div', { class: 'field' }, h('span', { class: 'label' }, t('Send')), codeEditor(message.send, (v) => change((s) => { s.messages[i].send = v; }), { key: `${id}-send-${i}`, rows: 3, label: t('Send'), suggestions })), h('div', { class: 'field' }, h('span', { class: 'label' }, t('Then expect')), codeEditor(message.expect, (v) => change((s) => { s.messages[i].expect = v; }), { key: `${id}-expect-${i}`, rows: 3, label: t('Then expect'), suggestions }), h('p', { class: 'hint' }, t('Text that it contains, or JSON it must have. Leave out what you do not need.'))), message.expect && seconds(t('Wait up to'), message.withinMs, (v) => change((s) => { s.messages[i].withinMs = v; }), { id: `${id}-within-${i}` }))),
      h('div', {}, button(t('Add message'), () => change((s) => { s.messages.push({ send: '', expect: '', withinMs: 5000 }); }), { small: true, icon: 'plus' })),
      fold(t('Headers'), field(t('Headers'), textarea(step.headersText, put('headersText'), { mono: true, rows: 3 }), { id: `${id}-headers`, hint: t('One per line'), error: E('headers') })));
  },
  test({ step, put, change, E, suggestions, id }, current) {
    const others = state.tests.tests.filter((test) => test.id !== current.id);
    const target = others.find((test) => test.name === step.test);
    return h('div', { class: 'stack' },
      others.length ? field(t('Test'), select(step.test, [...(target || !step.test ? [] : [[step.test, step.test]]), ...others.map((test) => ({ id: test.name, label: test.name, hint: test.suite || undefined }))], put('test')), { id: `${id}-test`, error: E('test'), hint: target ? h('a', { class: 'link', href: href('test', { test: target.id, part: '' }) }, t('Open it')) : t('Its steps run here, and what it saves can be used afterwards.') }) : note('', t('There is no other test in this workspace yet.')),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('Values for its variables')), pairsEditor(step.values, (work) => change((s) => work(s.values)), { id: `${id}-values`, add: t('Add value'), suggestions })));
  },
  group({ step, put, E, text, id }) {
    return h('div', { class: 'stack' },
      segmented(t('How often'), step.repeat, [['once', t('Once')], ['times', t('Several times')], ['each', t('For each item of a list')]], put('repeat')),
      step.repeat === 'times' && field(t('Times'), input(step.times, put('times', numeric), { type: 'number', min: 1, max: 1000 }), { id: `${id}-times`, error: E('times') }),
      step.repeat === 'each' && h('div', { class: 'grid2' }, field(t('List'), text(step.each, put('each'), { placeholder: 'red, green or {{items}}' }), { id: `${id}-each`, hint: t('Separated by commas, a JSON list, or a variable with one.'), error: E('each') }), field(t('Call the item'), input(step.as, put('as'), { mono: true, placeholder: 'item' }), { id: `${id}-as`, error: E('as'), hint: t('Used as {{item}} inside, with {{index}} for its position.') })),
      toggle(t('At the same time'), step.parallel, () => put('parallel')(!step.parallel), { hint: step.repeat === 'once' ? t('All steps inside start together.') : t('All rounds start together; the steps of each one keep their order.') }),
      h('p', { class: 'small muted' }, t('Add its steps in the list on the left.')));
  },
};
