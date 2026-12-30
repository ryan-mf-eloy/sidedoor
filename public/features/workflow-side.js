// What stands beside the canvas: the chosen card, step, arrow or note, and without any
// of them the workflow itself. Here everything can be changed with fields and buttons.
import { h } from '../core/vdom.js';
import * as api from '../core/api.js';
import { plural, relative, stamp, t } from '../core/i18n.js';
import { mutate, state, update } from '../core/store.js';
import { href } from '../core/data.js';
import { finished } from '../core/tests.js';
import { after } from '../core/board-plan.js';
import { ask, canLink, cardOf, change, connect, contentOf, editCard, editLink, edges, isApp, isMissing, nameOf, pick, pickLink, picked, pickedLink, reloadBoard, resultOf, runWorkflow, showRun, statusOf } from '../core/workflows.js';
import { asTyped, badge, button, copyIcon, field, icon, input, linkButton, loading, menu, method, note, select, status as httpStatus, statusTone, suggest, textarea, tip, toggle } from '../components/base.js';
import { statusBadge, statusSign, statusText } from './test-result.js';
import { testBeside } from './test-editor.js';
import { every } from './tests.js';
import { WHEN, stepItems, takeAway } from './workflow.js';

// title: a text, or that and what explains it.
const section = (title, ...content) => { const [name, about] = [title].flat(); return h('section', { class: 'side-part', key: name }, name && h('div', { class: 'label-row' }, h('h3', {}, name), tip(about)), content); };
const heading = (name, title, ...more) => h('div', { class: 'row top' }, h('span', { class: 'flow-icon' }, icon(name, { w: 17 })), h('h2', { class: 'grow break' }, title), more);
const close = () => button('', () => { state.board.side = false; update(); }, { small: true, kind: 'ghost', icon: 'x', label: t('Close the panel') });

export function side() {
  const { board } = state;
  if (!board.side) return null;
  const ids = picked();
  const link = pickedLink();
  const node = ids.length === 1 ? cardOf(ids[0]) : null;
  const wide = node && node.kind === 'test' && state.route.query.step && state.test && state.test.id === node.ref;
  // Something else is shown from its beginning, and to a keyboard that was in here as well.
  const held = (el) => requestAnimationFrame(() => { if (document.activeElement === document.body) el.focus({ preventScroll: true }); });
  return h('aside', { id: 'canvas-side', key: link ? `link-${link.from}-${link.to}` : `${ids.join() || 'all'} ${wide ? state.route.query.step : ''}`, class: `board-side ${wide ? 'wide' : ''}`, tabindex: '-1', 'aria-label': t('Details'), mount: held },
    h('div', { class: 'side-body' }, link ? linkSide(link) : ids.length > 1 ? severalSide(ids) : !node ? workflowSide(board) : isMissing(node) ? missingSide(node) : { test: testSide, endpoint: endpointSide, place: placeSide, note: noteSide }[node.kind](node)));
}

// ---------------- the workflow ----------------
const HOW = () => [['call', t('calls, or sends an event')], ['expect', t('waits for something to arrive')], ['steer', t('changes the answer of a mock')], ['app', t('your app calls it, seen from what a test expects')], ['forward', t('passes on, or calls back')], ['use', t('uses another test')]];
const KIND = { event: 'call', callback: 'forward', record: 'forward' };
function workflowSide(board) {
  const { draft } = board;
  const known = [[0, t('Never')], [15, t('Every 15 minutes')], [60, t('Every hour')], [360, t('Every 6 hours')], [1440, t('Every day')]];
  const minutes = draft.everyMinutes || 0;
  const kinds = new Set(edges().map((edge) => KIND[edge.how] || edge.how));
  return [
    h('div', { class: 'row' }, h('h2', {}, t('This workflow')), tip([t('Drag from the dot below a test to what runs next, or to a webhook or mock to add a step.'), t('Double-click on the canvas to add something there.'), t('Hold Shift and drag to choose several cards.'), t('Ctrl and the wheel zooms, the wheel alone moves.')].join('\n')), h('span', { class: 'grow' }), close()),
    field(t('What it is for'), textarea(draft.description, (value) => change((item) => { item.description = value; }, { together: 'about' }), { rows: 2, maxlength: 5000, placeholder: t('Optional') }), { id: 'flow-about' }),
    field(t('Run by itself'), select(minutes, known.some(([n]) => n === minutes) ? known : [...known, [minutes, every(minutes)]], (value) => change((item) => { item.everyMinutes = Number(value) || null; })), { id: 'flow-every', hint: t('While Sidegate is running, in the active environment.') }),
    toggle(t('Branches at the same time'), !!draft.parallel, () => change((item) => { item.parallel = !item.parallel; }), { hint: t('Tests that do not wait for each other run together. Leave it off when they change the same mocks.') }),
    section(t('Latest runs'), !board.runs ? loading() : board.runs.length ? h('ul', { class: 'card flush' }, board.runs.map((run) => h('li', { key: run.id }, h('button', { type: 'button', class: 'list-row side-row', 'aria-current': board.run && board.run.id === run.id ? 'true' : undefined, title: stamp(run.startedAt), onclick: () => showRun(run.id) }, statusSign(run.status), h('span', { class: 'grow' }, relative(run.startedAt)), h('span', { class: 'small muted' }, run.finishedAt ? t('{passed} passed, {failed} failed', { passed: run.passed, failed: run.failed }) : statusText(run.status)))))) : h('p', { class: 'small muted' }, t('It has not run yet.')),
      board.run && finished(board.run) && h('div', {}, button(t('Clear the results from the canvas'), () => showRun(null), { small: true, kind: 'ghost' }))),
    section(t('Lines'), h('ul', { class: 'legend small' }, h('li', {}, h('i', { class: 'swatch then' }), t('runs after; the values it saved go along')), HOW().filter(([kind]) => kinds.has(kind)).map(([kind, text]) => h('li', { key: kind }, h('i', { class: `swatch ${kind}` }), text)))),
  ];
}

// ---------------- a test ----------------
const when = (link, own) => select(link.when, Object.entries(WHEN()), (value) => editLink(link, value), { fit: true, 'aria-label': own })();
function conditions(node) {
  const { links, nodes } = state.board.draft;
  const into = links.filter((link) => link.to === node.id);
  const next = links.filter((link) => link.from === node.id);
  const tests = nodes.filter((item) => item.kind === 'test' && item.id !== node.id);
  const line = (link, other) => h('li', { key: `${link.from}-${link.to}`, class: 'row' }, h('button', { type: 'button', class: 'link grow ellipsis side-name', onclick: () => pick([other]) }, nameOf(cardOf(other))), when(link, t('When')), button('', () => editLink(link, null), { small: true, kind: 'ghost', icon: 'x', label: t('Remove the arrow') }));
  const adder = (label, list, run) => list.length > 0 && h('div', {}, menu((props) => h('button', { type: 'button', class: 'btn sm ghost', ...props }, icon('plus', { w: 14 }), label), list.slice(0, 40).map((other) => ({ label: nameOf(other), icon: 'flask', run: () => run(other.id) }))));
  return [
    section(t('Runs after'), into.length ? h('ul', { class: 'stack tight' }, into.map((link) => line(link, link.from))) : h('p', { class: 'small muted' }, t('It runs at the beginning.')),
      into.length > 1 && field(t('With several arrows'), select(node.needs || 'all', [['all', t('All of them must agree')], ['any', t('One of them is enough')]], (value) => editCard(node.id, (item) => { if (value === 'any') item.needs = 'any'; else delete item.needs; })), { id: 'side-needs' }),
      adder(t('Run it after…'), tests.filter((other) => canLink(other.id, node.id)), (id) => connect(id, node.id))),
    section(t('Then'), next.length > 0 && h('ul', { class: 'stack tight' }, next.map((link) => line(link, link.to))), adder(t('Then run…'), tests.filter((other) => canLink(node.id, other.id)), (id) => connect(node.id, id))),
  ];
}
// Values of the card, for the variables of its test. A row that is being typed has no name
// yet, so the rows are kept as long as they say the same as the card. What was not touched
// stays what it was: a number stays a number.
const textOf = (value) => (typeof value === 'object' ? JSON.stringify(value) : String(value));
const valuesOf = (rows) => Object.fromEntries(rows.filter((row) => row.name.trim()).map(({ name, value, was }) => [name.trim(), was !== undefined && textOf(was) === value ? was : value]));
function values(node, test) {
  const key = `values-${node.id}`;
  // Asked again for each change: two of them can come before the screen is drawn anew.
  const current = () => {
    const typed = state.busy[key];
    const { values: held = {} } = cardOf(node.id) || node;
    return typed && JSON.stringify(valuesOf(typed)) === JSON.stringify(held) ? typed : Object.entries(held).map(([name, value]) => ({ name, value: textOf(value), was: value }));
  };
  const rows = current();
  const put = (next) => {
    state.busy[key] = next;
    editCard(node.id, (item) => { const named = valuesOf(next); if (Object.keys(named).length) item.values = named; else delete item.values; }, { together: key });
    update();
  };
  const names = Object.keys(test.variables || {});
  const list = (work) => { const next = current().map((row) => ({ ...row })); work(next); put(next); };
  return section([t('Values for this card'), t('Used here instead of the test’s own variables. What earlier tests saved is there as {name}.', { name: '{{name}}' })],
    rows.length > 0 && h('div', { class: 'pairs' }, rows.map((row, i) => h('div', { key: i, class: 'row' }, suggest(row.name, (value) => list((next) => { next[i].name = value; }), names, { mono: true, placeholder: t('name'), 'aria-label': t('Name {n}', { n: i + 1 }) })({ id: `side-value-${i}` }), input(row.value, (value) => list((next) => { next[i].value = value; }), { mono: true, placeholder: t('value'), 'aria-label': t('Value {n}', { n: i + 1 }) })({}), button('', () => list((next) => { next.splice(i, 1); }), { small: true, kind: 'ghost', icon: 'x', label: t('Remove {name}', { name: row.name || i + 1 }) })))),
    h('div', {}, button(t('Add value'), () => { list((next) => { next.push({ name: '', value: '' }); }); requestAnimationFrame(() => requestAnimationFrame(() => { const el = document.getElementById(`side-value-${rows.length}`); if (el) el.focus(); })); }, { small: true, kind: 'ghost', icon: 'plus' })));
}
const LONGEST = 600; // seconds
function waitInput(node) {
  const [shown, put, more] = asTyped(`wait-${node.id}`, node.waitMs ? node.waitMs / 1000 : '', (value) => editCard(node.id, (item) => { const ms = Math.round(Math.min(LONGEST, Number(value)) * 1000); if (ms > 0) item.waitMs = ms; else delete item.waitMs; }, { together: `wait-${node.id}` }));
  return input(shown, put, { type: 'number', min: 0, max: LONGEST, step: 'any', placeholder: '0', ...more });
}
function testSide(node) {
  const content = contentOf(node);
  const { test, board } = state;
  if (!content || !test || test.id !== node.ref) return [heading('flask', nameOf(node), close()), loading()];
  const beside = testBeside(test, () => reloadBoard());
  const { query } = state.route;
  const bar = h('div', { class: 'side-dock' }, beside.bar());
  if (query.step && beside.found) return [
    h('div', { class: 'row' }, button(nameOf(node), () => pick([node.id]), { small: true, kind: 'ghost back-link', icon: 'chevLeft' }), h('span', { class: 'grow' }), close()),
    beside.form(h('div', { id: 'step-panel', class: 'stack', key: query.step }, beside.step()), bar),
  ];
  const status = statusOf(node);
  const result = resultOf(node);
  const missing = state.workflow.absent[node.id] || [];
  const several = after(node.id, board.draft.links).length > 1;
  return [
    heading('flask', nameOf(node), close()),
    h('div', { class: 'row wrap' }, status && statusBadge(status), linkButton(t('Open the test'), href('test', { test: test.id, part: '' }), { small: true, icon: 'arrowRight' }), button(t('Run only this'), () => runWorkflow([node.id]), { small: true, icon: 'play' }), several && button(t('Run from here'), () => runWorkflow(after(node.id, board.draft.links)), { small: true, icon: 'play' })),
    result && ['failed', 'not_run'].includes(status) && result.message && note(status === 'failed' ? 'danger' : '', h('span', { class: 'break' }, result.message), status === 'failed' && [' ', h('a', { class: 'link', href: href('test-run', { run: board.run.id }, { result: result.id }) }, t('See everything it sent and got'))]),
    missing.length > 0 && note('', h('div', { class: 'row wrap' }, h('span', { class: 'grow' }, t('It also uses {names}', { names: missing.map((item) => item.name || item.ref).join(', ') })), button(t('Show it'), () => ask({ show: [node.id] }), { small: true }))),
    conditions(node),
    beside.form(section(t('Steps'), beside.steps()), bar),
    values(node, test),
    section('', field(t('Wait before it, in seconds'), waitInput(node), { id: 'side-wait' })),
    cardActions(node),
  ];
}
const cardActions = (node) => h('div', { class: 'row wrap side-end' }, node.kind !== 'note' && node.kind !== 'place' && (contentOf(node) || {}) && button(node.open === false ? t('Show its lines') : t('Fold'), () => editCard(node.id, (item) => { if (item.open === false) delete item.open; else item.open = false; }), { small: true, kind: 'ghost', icon: node.open === false ? 'down' : 'up' }), button(t('Take off the canvas'), () => takeAway([node.id]), { small: true, kind: 'ghost', icon: 'trash' }));

// ---------------- what the tests call ----------------
function usedBy(node) {
  const list = edges().filter((edge) => edge.to === node.id || (edge.from === node.id && cardOf(edge.to).kind !== 'test'));
  if (!list.length) return null;
  const say = (edge) => { const from = cardOf(edge.from); const row = from.kind === 'test' ? contentOf(from).steps.find((step) => step.id === edge.row) : null; return [`${edge.from}-${edge.row}-${edge.to}-${edge.how}`, edge.to === node.id ? from : cardOf(edge.to), edge.to === node.id ? (row ? row.name : (HOW().find(([kind]) => kind === (KIND[edge.how] || edge.how)) || [])[1]) : t('leads here'), row]; };
  return section(t('Connected with'), h('ul', { class: 'card flush' }, list.map(say).map(([key, other, text, row]) => h('li', { key }, h('button', { type: 'button', class: 'list-row side-row', onclick: () => pick([other.id], { line: row ? row.id : undefined }) }, h('span', { class: 'sign muted' }, icon(other.kind === 'test' ? 'flask' : other.kind === 'place' ? 'app' : 'mock')), h('span', { class: 'grow' }, h('span', { class: 'strong ellipsis', style: 'display:block' }, nameOf(other)), h('span', { class: 'small muted ellipsis', style: 'display:block' }, text)))))));
}
let latest = { of: null, list: null };
// The newest requests; read again when one arrives.
function requestsOf(ref) {
  const hit = state.board.hits.get(ref);
  const key = `${ref}-${hit ? hit.request.id : ''}`;
  if (latest.of !== key) { latest = { of: key, ref, list: latest.ref === ref ? latest.list : null }; const mine = latest; api.get(`/endpoints/${ref}/requests/page?limit=6`).then((page) => { mine.list = page.items; update(); }, () => { mine.list = []; update(); }); }
  return latest.list;
}
function endpointSide(node) {
  const content = contentOf(node);
  if (!content) return [heading('mock', nameOf(node), close()), loading()];
  const url = `${state.baseUrls.local}/${content.slug}`;
  const route = content.routes.find((item) => item.id === state.route.query.step) || (content.routes.length === 1 ? content.routes[0] : null);
  const requests = requestsOf(node.ref);
  const activate = (response) => mutate(async () => { await api.post(`/scenarios/${response.id}/activate`); await reloadBoard(); });
  const answers = (item) => h('ul', { class: 'card flush', role: 'radiogroup', 'aria-label': t('Active response') }, item.responses.map((response) => h('li', { key: response.id }, h('button', { type: 'button', role: 'radio', class: 'list-row side-row', 'aria-checked': String(response.active), onclick: () => !response.active && activate(response) }, h('span', { class: `radio ${response.active ? 'on' : ''}` }), h('span', { class: `mono strong ${statusTone(response.status)}` }, response.status), h('span', { class: 'grow break' }, response.name), response.active && badge(t('Active'), 'success')))));
  return [
    heading(content.type === 'inspector' ? 'webhook' : 'mock', content.name, close()),
    h('div', { class: 'row' }, h('code', { class: 'small break grow' }, url), copyIcon(url, `side-${node.id}`, t('Copy the address'))),
    h('div', { class: 'row wrap' }, linkButton(t('Open it'), href('endpoint', { id: node.ref, tab: 'overview' }), { small: true, icon: 'arrowRight' }), linkButton(t('Traffic'), href('endpoint', { id: node.ref, tab: 'traffic' }), { small: true }), testMenu(node)),
    route ? section([t('Answer of {route}', { route: `${route.methods[0] || t('ANY')} ${route.path}` }), route.mode && route.mode !== 'single' ? t('It changes by itself: the responses are used in turn or at random.') : t('The active one is sent, unless a rule or a test decides otherwise.')], answers(route), content.routes.length > 1 && h('div', {}, button(t('All routes'), () => pick([node.id]), { small: true, kind: 'ghost', icon: 'chevLeft' })))
      : content.routes.length > 0 && section(t('Routes'), h('ul', { class: 'card flush' }, content.routes.map((item) => { const active = item.responses.find((response) => response.active) || item.responses[0]; return h('li', { key: item.id }, h('button', { type: 'button', class: 'list-row side-row', onclick: () => pick([node.id], { line: item.id }) }, method(item.methods[0] || t('ANY')), h('span', { class: 'grow mono break' }, item.path), active && h('span', { class: 'small muted ellipsis' }, `${active.status} ${active.name}`), icon('chevRight', { w: 14 }))); }))),
    section(t('Latest requests'), !requests ? loading() : requests.length ? h('ul', { class: 'card flush' }, requests.map((item) => h('li', { key: item.id }, h('a', { class: 'list-row side-row', href: href('request', { id: node.ref, request: item.id }) }, method(item.method), h('span', { class: 'grow ellipsis mono' }, content.type === 'inspector' ? item.event || item.path : item.path), httpStatus(item.status), h('span', { class: 'small muted nowrap' }, relative(item.receivedAt)))))) : h('p', { class: 'small muted' }, t('Nothing has arrived yet.'))),
    usedBy(node), cardActions(node),
  ];
}
// A step for one of the tests on the canvas, without dragging.
function testMenu(node) {
  const tests = state.board.draft.nodes.filter((item) => item.kind === 'test' && !isMissing(item));
  if (!tests.length) return null;
  return menu((props) => h('button', { type: 'button', class: 'btn sm', ...props }, icon('plus', { w: 14 }), t('Use it in a test')), tests.slice(0, 12).flatMap((test, i) => [...(i ? [null] : []), ...stepItems(test.id, node).map((item) => ({ ...item, label: `${nameOf(test)}: ${item.label}`, hint: undefined }))]));
}
function placeSide(node) {
  const { addresses = [] } = state.workflow.places[node.id] || {};
  const app = isApp(node);
  const [shown, put, more] = asTyped(`place-${node.id}`, node.ref, (value) => { if (value.trim()) editCard(node.id, (item) => { item.ref = value; }, { together: `place-${node.id}` }); });
  const variable = (/^\{\{\s*([\w-]+)\s*\}\}/.exec(node.ref) || [])[1];
  return [
    heading('app', app ? t('Your app') : t('A server that is called'), close()),
    field(t('Address'), input(shown, put, { mono: true, maxlength: 500, ...more }), { id: 'side-place', hint: t('A variable such as {name}, or an address such as https://api.example.com', { name: '{{baseUrl}}' }) }),
    addresses.length > 0 && h('p', { class: 'small' }, t('Now at'), ' ', addresses.map((address) => h('code', { key: address, class: 'break', style: 'margin-right:8px' }, address))),
    variable && h('p', { class: 'small' }, h('a', { class: 'link', href: href('test-environments') }, t('Change {name} in the environments', { name: variable }))),
    h('div', {}, testMenu(node)), usedBy(node), cardActions(node),
  ];
}

// ---------------- the rest ----------------
const COLORS = () => [['yellow', t('Yellow')], ['green', t('Green')], ['blue', t('Blue')], ['red', t('Red')], ['purple', t('Purple')], ['grey', t('Grey')]];
const noteSide = (node) => [
  heading('note', t('Note'), close()),
  field(t('Text'), textarea(node.text, (value) => editCard(node.id, (item) => { item.text = value; }, { together: `note-${node.id}` }), { rows: 6, maxlength: 5000 }), { id: 'side-note' }),
  h('div', { class: 'row wrap', role: 'group', 'aria-label': t('Color') }, COLORS().map(([color, label]) => h('button', { key: color, type: 'button', class: `note-color ${color}`, 'aria-label': label, title: label, 'aria-pressed': String((node.color || 'yellow') === color), onclick: () => editCard(node.id, (item) => { item.color = color; }) }))),
  cardActions(node),
];
const linkSide = (link) => [
  heading('link', t('What runs after what'), close()),
  h('p', {}, h('button', { type: 'button', class: 'link', onclick: () => pick([link.to]) }, nameOf(cardOf(link.to))), ` ${t('runs after')} `, h('button', { type: 'button', class: 'link', onclick: () => pick([link.from]) }, nameOf(cardOf(link.from)))),
  field(t('When'), select(link.when, [['passed', t('Only if it passes')], ['failed', t('Only if it fails')], ['always', t('Either way')]], (value) => { editLink(link, value); pickLink(link); }), { id: 'side-when', hint: t('What the first one saved, and its cookies, are handed on.') }),
  h('div', { class: 'side-end' }, button(t('Remove the arrow'), () => { editLink(link, null); pick([]); }, { small: true, kind: 'ghost', icon: 'trash' })),
];
const missingSide = (node) => [heading('warning', node.name || t('Not there any more'), close()), note('warning', node.kind === 'test' ? t('This test was deleted. The workflow cannot run while it is on the canvas.') : t('This endpoint was deleted.')), h('div', {}, button(t('Take off the canvas'), () => takeAway([node.id]), { icon: 'trash' }))];
function severalSide(ids) {
  const tests = ids.filter((id) => cardOf(id).kind === 'test');
  const line = (key) => change((draft) => { const cards = draft.nodes.filter((node) => ids.includes(node.id)); const to = Math.min(...cards.map((node) => node[key])); for (const node of cards) node[key] = to; });
  return [
    heading('layers', plural(ids.length, '{n} card', '{n} cards'), close()),
    h('div', { class: 'row wrap' }, tests.length > 0 && button(plural(tests.length, 'Run this test', 'Run these {n} tests'), () => runWorkflow(tests), { small: true, kind: 'primary', icon: 'play' }), button(t('Line up on the left'), () => line('x'), { small: true }), button(t('Line up at the top'), () => line('y'), { small: true })),
    h('ul', { class: 'card flush' }, ids.map(cardOf).map((node) => h('li', { key: node.id }, h('button', { type: 'button', class: 'list-row side-row', onclick: () => pick([node.id]) }, h('span', { class: 'sign muted' }, icon({ test: 'flask', endpoint: 'mock', place: 'app', note: 'note' }[node.kind])), h('span', { class: 'grow ellipsis' }, nameOf(node)))))),
    h('div', { class: 'side-end' }, button(t('Take off the canvas'), () => takeAway(ids), { small: true, kind: 'ghost', icon: 'trash' })),
  ];
}
