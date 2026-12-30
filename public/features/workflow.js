// A workflow on its canvas: tests from top to bottom in the order they run, beside them
// what they call, and arrows between. Everything can also be done without a mouse: each
// card is a button, the keys are listed under "Shortcuts", and the panel beside the
// canvas changes what dragging changes.
import { h, memo } from '../core/vdom.js';
import * as api from '../core/api.js';
import { number, plural, relative, stamp, t } from '../core/i18n.js';
import { mutate, openDialog, state, toast, update } from '../core/store.js';
import { go, href } from '../core/data.js';
import { finished, loadTests, stopRun } from '../core/tests.js';
import { SIZE, heightOf, lineAt, linesOf, widthOf } from '../core/board-layout.js';
import { addAndShow, addCards, bounds, canLink, cardOf, change, connect, contentOf, editCard, editLink, edges, isApp, isMissing, loadWorkflows, nameOf, order, pick, pickLink, picked, pickedLink, placed, redo, reloadBoard, removeCards, resultOf, runWorkflow, save, saveTests, saveWorkflowNow, statusOf, stepStatus, testsChanged, tidy, trouble, undo } from '../core/workflows.js';
import { STEP_TYPES } from '../core/test-drafts.js';
import { asTyped, button, code, confirm, dialogView, empty, icon, loading, menu, methodTone, moreMenu, note, openMenu, segmented, statusTone } from '../components/base.js';
import { statusBadge, statusSign, statusText } from './test-result.js';
import { agentNote, environmentSelect, newTestBody } from './tests.js';
import { chooseThings } from './workflow-picker.js';
import { side } from './workflow-side.js';

const MIN = 0.2;
const MAX = 2;
const ROOM = 48; // left free around the cards when all of them are shown
export const WHEN = () => ({ passed: t('if it passes'), failed: t('if it fails'), always: t('either way') });

// ---------------- the page ----------------
export function workflowScreen() {
  const { board, workflow, tests } = state;
  if (!board || !workflow || !tests || board.id !== state.route.params.workflow) return loading();
  const list = (state.boardMode || (window.innerWidth <= 640 ? 'list' : 'canvas')) === 'list';
  const problem = trouble(board);
  return h('div', { class: 'board-page' }, head(board, workflow, list),
    workflow.limits && h('div', { class: 'board-note', key: 'limits' }, agentNote(workflow.limits, 'workflow', `/workflows/${workflow.id}`)),
    problem && h('div', { class: 'board-note', key: 'problem' }, note('danger', h('div', { class: 'row wrap' }, h('span', { class: 'grow' }, t('Not saved. {reason}', { reason: problem })), board.failed && button(t('Try again'), () => save(), { small: true, waiting: !!board.saving })))),
    h('div', { key: 'area', class: `board-area ${board.side ? 'with-side' : ''} ${list ? 'as-list' : ''}` }, list ? listView(board) : canvas(board), side()));
}
function head(board, workflow, list) {
  const { run } = board;
  const busy = !!run && !finished(run);
  const changed = testsChanged().length;
  const chosen = picked().filter((id) => (cardOf(id) || {}).kind === 'test');
  const tests = board.draft.nodes.some((node) => node.kind === 'test');
  const done = run ? run.passed + run.failed : 0;
  return h('div', { class: 'board-head', key: 'head' },
    h('div', { class: 'grow' }, titleOf(board), h('div', { class: 'row wrap small muted', role: 'status' }, run ? [statusBadge(run.status), busy ? h('span', {}, t('{done} of {total}', { done, total: run.total })) : h('span', { title: stamp(run.startedAt) }, relative(run.startedAt)), h('a', { class: 'link', href: href('test-run', { run: run.id }) }, t('Open this run'))] : h('span', {}, t('Never run')), board.saving && h('span', {}, t('Saving…')))),
    h('div', { class: 'row wrap board-actions' },
      segmented(t('View'), list ? 'list' : 'canvas', [['canvas', t('Canvas')], ['list', t('List')]], (mode) => { state.boardMode = mode; update(); }),
      environmentSelect(),
      button(busy ? t('Stop') : changed ? t('Save and run') : t('Run'), busy ? () => stopRun(run.id) : () => runWorkflow(), { kind: busy ? '' : 'primary', icon: busy ? 'stop' : 'play', waiting: !busy && (!tests || !!state.busy['flow-run']), 'aria-keyshortcuts': 'Control+Enter' }),
      moreMenu(t('More for this workflow'), [
        ...(chosen.length ? [{ label: plural(chosen.length, 'Run only this card', 'Run only these {n} cards'), icon: 'play', run: () => runWorkflow(chosen) }] : []),
        { label: t('Run, and stop at the first failure'), icon: 'play', run: () => runWorkflow(null, { bail: true }) }, null,
        { label: t('Duplicate'), icon: 'copy', run: () => duplicateWorkflow(workflow) }, { label: t('See as text'), icon: 'eye', run: () => viewWorkflowSource(workflow) }, null,
        { label: t('Delete…'), icon: 'trash', danger: true, run: () => deleteWorkflow(workflow) },
      ])));
}
function titleOf(board) {
  const key = `flow-${board.id}`;
  if (state.busy.rename !== key) return h('div', { class: 'row title-row' }, h('h1', { class: 'ellipsis' }, board.draft.name || t('Untitled')), button('', () => { state.busy.rename = key; update(); }, { small: true, kind: 'ghost', icon: 'edit', label: t('Rename') }));
  const finish = () => { if (state.busy.rename === key) { state.busy.rename = null; update(); } };
  const [shown, put, more] = asTyped(key, board.draft.name, (value) => { if (value.trim()) change((draft) => { draft.name = value; }, { together: 'name' }); });
  return h('h1', {}, h('input', { class: 'input title-input', value: shown, maxlength: 200, 'aria-label': t('Name of the workflow'), oninput: (event) => put(event.target.value), onblur: () => { more.onblur(); finish(); }, onkeydown: (event) => { if (['Enter', 'Escape'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); finish(); } }, mount: (el) => { more.mount(); el.focus(); el.select(); } }));
}

// ---------------- what one does with a workflow as a whole ----------------
export const duplicateWorkflow = async (workflow) => { await saveWorkflowNow(); const made = await mutate(() => api.post(`/workflows/${workflow.id}/duplicate`)); if (made) { await loadWorkflows(); go('workflow', { workflow: made.id }); } };
export function deleteWorkflow(workflow) {
  confirm({ title: t('Delete {name}?', { name: workflow.name }), text: t('The canvas is deleted. Its tests, webhooks and mocks stay, and so do earlier runs. This cannot be undone.'), action: t('Delete workflow'), danger: true, run: async () => {
    if (state.board && state.board.id === workflow.id) { clearTimeout(state.board.timer); state.board.base = JSON.stringify(state.board.draft); }
    if (await mutate(() => api.del(`/workflows/${workflow.id}`), { done: t('Workflow deleted') })) { await loadWorkflows(); if (state.route.name === 'workflow') go('workflows'); }
  } });
}
export async function viewWorkflowSource(workflow) {
  await saveWorkflowNow();
  const found = await mutate(() => api.get(`/workflows/${workflow.id}/source`));
  if (found) openDialog({ render: (id) => dialogView({ id, size: 'wide', title: workflow.name, body: [h('p', { class: 'small muted' }, t('This is how the workflow is written in sidegate.yaml, under “workflows”. Run it with: sidegate test --workflow “{name}”', { name: workflow.name })), code(found.text, { language: 'yaml', id: 'source', raw: true })], footer: (close) => [button(t('Close'), close, { kind: 'primary' })] }) });
}

// ---------------- moving about ----------------
const boardEl = () => document.getElementById('board');
// What had the focus is gone: the keys go on working on the canvas.
const hold = () => { if (boardEl() && boardEl().contains(document.activeElement)) boardEl().focus(); };
const world = (event) => { const box = boardEl().getBoundingClientRect(); const { x, y, z } = state.board.view; return { x: (event.clientX - box.left - x) / z, y: (event.clientY - box.top - y) / z }; };
const groundOf = ({ x, y, z }) => `background-size:${24 * z}px ${24 * z}px;background-position:${x}px ${y}px`;
const worldOf = ({ x, y, z }) => `transform:translate(${x}px,${y}px) scale(${z})`;
// While only the view moves, nothing on the canvas is drawn anew: with hundreds of cards
// that is the difference between smooth and not. The rest of the screen follows after it.
let still = null;
function look() {
  const el = boardEl();
  if (!el || !state.board.view) return;
  el.style.cssText = groundOf(state.board.view);
  el.querySelector('.board-world').style.cssText = worldOf(state.board.view);
  clearTimeout(still);
  still = setTimeout(update, 90);
}
function zoomTo(z, at = null) {
  const { view } = state.board;
  const el = boardEl();
  const next = Math.min(MAX, Math.max(MIN, z));
  const point = at || { x: el.clientWidth / 2, y: el.clientHeight / 2 };
  Object.assign(view, { x: point.x - ((point.x - view.x) / view.z) * next, y: point.y - ((point.y - view.y) / view.z) * next, z: next });
  if (at) look(); else update();
}
// When it is opened, small print is not what anybody wants to see first.
export function fit({ least = MIN } = {}) {
  const el = boardEl();
  if (!el || !el.clientWidth) return;
  const box = bounds();
  const z = box.w ? Math.min(1, Math.max(least, Math.min((el.clientWidth - 2 * ROOM) / box.w, (el.clientHeight - 2 * ROOM - 40) / box.h))) : 1;
  // Nearer to the top when it is not full: a workflow is read from there.
  state.board.view = { z, x: Math.max(16, (el.clientWidth - box.w * z) / 2) - box.x * z, y: Math.max(ROOM + 16, (el.clientHeight - box.h * z) / 3) - box.y * z };
  update();
}
// Brings what was reached with the keyboard into view, clear of the tools.
function show({ x, y, w, h: tall }) {
  const el = boardEl();
  const { view } = state.board;
  if (!el || !view || gesture) return;
  const box = { x: x * view.z + view.x, y: y * view.z + view.y, w: w * view.z, h: Math.min(tall * view.z, el.clientHeight - 130) };
  if (box.x < 20) view.x += 20 - box.x; else if (box.x + box.w > el.clientWidth - 20) view.x -= box.x + box.w - el.clientWidth + 20;
  if (box.y < 60) view.y += 60 - box.y; else if (box.y + box.h > el.clientHeight - 66) view.y -= box.y + box.h - el.clientHeight + 66;
  update();
}
const reveal = (id) => { const node = cardOf(id); if (node) show({ x: node.x, y: node.y, w: widthOf(node), h: heightOf(node, contentOf(node)) }); };
const revealHandle = (id) => { const node = cardOf(id); if (node) show({ x: node.x, y: node.y + heightOf(node, contentOf(node)) - 20, w: widthOf(node), h: 36 }); };

// ---------------- gestures ----------------
// One at a time: { type: 'pan' | 'move' | 'link' | 'frame' | 'size' | 'pinch', … }
let gesture = null;
let quiet = false; // the click that ends a drag means nothing
const touches = new Map();
const FAR = 4;
const between = () => { const [a, b] = [...touches.values()]; return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }; };
// Nothing is held any more: its card was taken away elsewhere, or the button let go where
// the canvas could not hear of it.
function release() { gesture = null; touches.clear(); }
const isGone = ({ card, from }) => [card, from].some((id) => typeof id === 'string' && !cardOf(id));
function down(event) {
  if (event.target.closest('.board-tools, textarea, .board-start')) return;
  quiet = false;
  touches.set(event.pointerId, event);
  if (touches.size === 2) { const { x, y, d } = between(); gesture = { type: 'pinch', x, y, d, view: { ...state.board.view } }; return; }
  if (event.button > 1) return;
  const { board } = state;
  const card = event.button === 0 && event.target.closest('[data-card]');
  const start = { x: event.clientX, y: event.clientY, id: event.pointerId, moved: false };
  const handle = event.target.closest('[data-handle]');
  if (handle) { gesture = { ...start, type: 'link', from: handle.dataset.handle, at: world(event), over: null }; return; }
  if (event.target.closest('[data-size]')) { const node = cardOf(card.dataset.card); gesture = { ...start, type: 'size', card: node.id, w: widthOf(node), h: heightOf(node) }; return; }
  if (card) {
    const id = card.dataset.card;
    const ids = picked().includes(id) ? picked() : event.shiftKey ? [...picked(), id] : [id];
    gesture = { ...start, type: 'move', card: id, ids, dx: 0, dy: 0 };
    return;
  }
  if (event.target.closest('[data-line]')) return;
  gesture = event.shiftKey && event.button === 0 ? { ...start, type: 'frame', from: world(event), at: world(event) } : { ...start, type: 'pan', view: { ...board.view } };
}
function move(event) {
  if (touches.has(event.pointerId)) touches.set(event.pointerId, event);
  if (!gesture) return;
  const { board } = state;
  if (gesture.type === 'pinch') {
    if (touches.size < 2) return;
    const now = between();
    const box = boardEl().getBoundingClientRect();
    const z = Math.min(MAX, Math.max(MIN, gesture.view.z * (now.d / Math.max(1, gesture.d))));
    const point = { x: (gesture.x - box.left - gesture.view.x) / gesture.view.z, y: (gesture.y - box.top - gesture.view.y) / gesture.view.z };
    board.view = { z, x: now.x - box.left - point.x * z, y: now.y - box.top - point.y * z };
    look();
    return;
  }
  if (event.pointerId !== gesture.id) return;
  if (event.pointerType === 'mouse' && !event.buttons) { release(); update(); return; }
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  if (!gesture.moved) {
    if (Math.hypot(dx, dy) < FAR) return;
    gesture.moved = true;
    // From here on the pointer may leave the canvas.
    try { boardEl().setPointerCapture(event.pointerId); } catch { /* it has been lifted */ }
    if (gesture.type === 'move' && gesture.ids.join() !== picked().join()) pick(gesture.ids, { quiet: true });
    update();
  }
  const { z } = board.view;
  if (gesture.type === 'pan') { board.view = { z, x: gesture.view.x + dx, y: gesture.view.y + dy }; look(); return; }
  if (gesture.type === 'move') Object.assign(gesture, { dx: Math.round(dx / z / SIZE.grid) * SIZE.grid, dy: Math.round(dy / z / SIZE.grid) * SIZE.grid });
  if (gesture.type === 'frame') gesture.at = world(event);
  if (gesture.type === 'size') gesture.size = { w: Math.min(800, Math.max(120, Math.round((gesture.w + dx / z) / 8) * 8)), h: Math.min(800, Math.max(56, Math.round((gesture.h + dy / z) / 8) * 8)) };
  if (gesture.type === 'link') { const under = document.elementsFromPoint(event.clientX, event.clientY).map((el) => el.closest('[data-card]')).find(Boolean); Object.assign(gesture, { at: world(event), over: under && under.dataset.card !== gesture.from ? under.dataset.card : null }); }
  update();
}
function up(event) {
  touches.delete(event.pointerId);
  const done = gesture;
  if (!done || (done.id !== undefined && done.id !== event.pointerId)) return;
  gesture = null;
  if (done.type === 'pinch') { quiet = true; return; }
  if (!done.moved || isGone(done)) return;
  quiet = true;
  if (event.type === 'pointercancel') { update(); return; }
  if (done.type === 'move' && (done.dx || done.dy)) change((draft) => { for (const node of draft.nodes) if (done.ids.includes(node.id)) Object.assign(node, { x: node.x + done.dx, y: node.y + done.dy }); });
  if (done.type === 'frame') { const box = frameOf(done); pick(state.board.draft.nodes.filter((node) => node.x < box.x + box.w && node.x + widthOf(node) > box.x && node.y < box.y + box.h && node.y + heightOf(node, contentOf(node)) > box.y).map((node) => node.id)); }
  if (done.type === 'size' && done.size) editCard(done.card, (node) => { Object.assign(node, done.size); });
  if (done.type === 'link') dropLink(done, event);
  update();
}
const frameOf = ({ from, at }) => ({ x: Math.min(from.x, at.x), y: Math.min(from.y, at.y), w: Math.abs(from.x - at.x), h: Math.abs(from.y - at.y) });
function wheel(event) {
  if (event.target.closest('textarea, .board-start')) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : 1;
  const { view } = state.board;
  if (event.ctrlKey || event.metaKey) { const box = boardEl().getBoundingClientRect(); zoomTo(view.z * Math.exp(-Math.max(-30, Math.min(30, event.deltaY * unit)) * 0.01), { x: event.clientX - box.left, y: event.clientY - box.top }); return; }
  const [x, y] = event.shiftKey && !event.deltaX ? [event.deltaY, 0] : [event.deltaX, event.deltaY];
  Object.assign(view, { x: view.x - x * unit, y: view.y - y * unit });
  look();
}
function click(event) {
  if (quiet) { quiet = false; return; }
  if (event.target.closest('.board-tools, textarea, .board-start')) return;
  const handle = event.target.closest('[data-handle]');
  if (handle) { openMenu(handle, afterItems(handle.dataset.handle)); return; }
  const line = event.target.closest('[data-line]');
  if (line) { const [from, to] = line.dataset.line.split('~'); pickLink({ from, to }); return; }
  const edge = event.target.closest('[data-edge]');
  if (edge) { const [from, row] = edge.dataset.edge.split('~'); pick([from], { line: row || undefined }); return; }
  const card = event.target.closest('[data-card]');
  if (!card) { if (!event.shiftKey) pick([]); return; }
  const id = card.dataset.card;
  if (event.shiftKey || event.ctrlKey || event.metaKey) { pick(picked().includes(id) ? picked().filter((other) => other !== id) : [...picked(), id]); return; }
  const row = event.target.closest('[data-row]');
  pick([id], { line: row ? row.dataset.row : undefined });
}
function twice(event) {
  if (event.target.closest('.board-tools, .board-start, textarea')) return;
  const card = event.target.closest('[data-card]');
  const node = card && cardOf(card.dataset.card);
  if (node && node.kind === 'note') { state.board.writing = node.id; update(); return; }
  if (!card) openAt(event, addItems(world(event)));
}
// A menu at the place that was pointed at.
function openAt(event, items) { const box = boardEl().getBoundingClientRect(); const point = document.getElementById('board-point'); Object.assign(point.style, { left: `${event.clientX - box.left}px`, top: `${event.clientY - box.top}px` }); openMenu(point, items); }

// ---------------- the keyboard ----------------
let nudged = 0;
function keys(event) {
  const { board } = state;
  if (state.route.name !== 'workflow' || !board || state.dialogs.length || event.defaultPrevented || event.altKey) return;
  const here = event.target.closest && event.target.closest('#board');
  if (event.target.closest && event.target.closest('input, textarea, [role=combobox], [role=menu], [role=listbox], [contenteditable]')) return;
  const command = event.ctrlKey || event.metaKey;
  const stop = () => event.preventDefault();
  if (command && event.key === 'Enter') { stop(); if (!board.run || finished(board.run)) runWorkflow(); return; }
  if (command && event.key.toLowerCase() === 'z') { stop(); if (event.shiftKey) redo(); else undo(); return; }
  if (command && event.key.toLowerCase() === 'y') { stop(); redo(); return; }
  if (!here) return;
  if (command && event.key.toLowerCase() === 'a') { stop(); pick(board.draft.nodes.map((node) => node.id)); return; }
  if (command) return;
  const ids = picked();
  const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
  if (by) {
    stop();
    const step = SIZE.grid * (event.shiftKey ? 5 : 1);
    if (!ids.length) { Object.assign(board.view, { x: board.view.x - by[0] * 60, y: board.view.y - by[1] * 60 }); update(); return; }
    if (!event.repeat && Date.now() - nudged > 1500) board.together = null;
    nudged = Date.now();
    change((draft) => { for (const node of draft.nodes) if (ids.includes(node.id)) Object.assign(node, { x: node.x + by[0] * step, y: node.y + by[1] * step }); }, { together: 'nudge' });
    reveal(ids[0]);
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    const link = pickedLink();
    if (ids.length) { stop(); takeAway(ids); } else if (link) { stop(); editLink(link, null); pick([]); hold(); }
  } else if (event.key === 'Escape') { if (gesture) { gesture = null; update(); } else if (ids.length || pickedLink()) { stop(); pick([]); boardEl().focus(); } }
  else if (event.key === '+' || event.key === '=') { stop(); zoomTo(board.view.z * 1.2); }
  else if (event.key === '-') { stop(); zoomTo(board.view.z / 1.2); }
  else if (event.key === '0') { stop(); zoomTo(1); }
  else if (event.key === '1') { stop(); fit(); }
}
document.addEventListener('keydown', keys);
// What is done before and after one goes somewhere else is not one thing to undo.
document.addEventListener('focusin', () => { if (state.board) state.board.together = null; });
export function takeAway(ids) {
  const names = ids.map((id) => nameOf(cardOf(id)));
  const back = removeCards(ids);
  hold();
  toast(ids.length === 1 ? t('“{name}” was taken off the canvas.', { name: names[0] }) : t('{n} cards were taken off the canvas.', { n: ids.length }), { action: { label: t('Undo'), run: back } });
}

// ---------------- adding ----------------
// From this test on: a new one, or one that exists.
export async function addNewTest(options = {}) {
  const made = await mutate(() => api.post('/tests', { workspaceId: state.workspace, ...newTestBody() }));
  if (!made) return;
  await loadTests();
  await addAndShow([{ kind: 'test', ref: made.id, name: made.name }], options);
}
const chooseTests = (options = {}) => chooseThings('test', (cards, uses) => addAndShow(cards, { ...options, uses }));
const newNote = (at) => { const [id] = addCards([{ kind: 'note', text: '', color: 'yellow' }], { at: at || middle() }); state.board.writing = id; pick([id]); };
function middle() { const el = boardEl(); const { view } = state.board; return el && view ? { x: (el.clientWidth / 2 - view.x) / view.z - 112, y: (el.clientHeight / 2 - view.y) / view.z - 60 } : { x: 40, y: 40 }; }
export const addItems = (at = null, from = null) => [
  { label: t('New test'), hint: from ? t('It runs after this one') : t('Opens beside the canvas'), icon: 'plus', run: () => addNewTest({ at, from }) },
  { label: t('Tests…'), hint: t('Choose from those that exist'), icon: 'flask', run: () => chooseTests({ at, from }) },
  ...(from ? [] : [
    { label: t('Webhooks and mocks…'), hint: t('What receives, and what answers'), icon: 'mock', run: () => chooseThings('endpoint', (cards) => addAndShow(cards, { at })) },
    { label: t('Your app, or another server'), hint: t('Whatever the tests call'), icon: 'app', run: () => { const taken = state.board.draft.nodes.some((node) => node.kind === 'place' && isApp(node)); addAndShow([{ kind: 'place', ref: taken ? 'https://api.example.com' : '{{baseUrl}}', name: 'app' }], { at: at || middle() }); } },
    { label: t('Note'), hint: t('For whoever reads this next'), icon: 'note', run: () => newNote(at) },
  ]),
];
// What may come after a test: what the dot below it opens.
function afterItems(from) {
  const others = state.board.draft.nodes.filter((node) => node.kind === 'test' && canLink(from, node.id)).slice(0, 12);
  return [...addItems(null, from), ...(others.length ? [null, ...others.map((node) => ({ label: t('Then run {name}', { name: nameOf(node) }), icon: 'link', run: () => connect(from, node.id) }))] : [])];
}
function dropLink({ from, at, over }, event) {
  // Let go outside of the canvas: never mind.
  if (!boardEl().contains(document.elementFromPoint(event.clientX, event.clientY))) return;
  const target = over && cardOf(over);
  if (!target) { openAt(event, addItems({ x: at.x - SIZE.test / 2, y: at.y }, from)); return; }
  if (target.kind === 'test') { if (!connect(from, target.id)) toast(state.board.draft.links.some((link) => link.from === from && link.to === target.id) ? t('These two are connected already.') : t('That would go in a circle: “{name}” already runs before it.', { name: nameOf(target) }), { kind: 'error' }); else pickLink({ from, to: target.id }); return; }
  if (target.kind !== 'note' && !isMissing(target)) openAt(event, stepItems(from, target));
}
// A line from a test to what it calls is a step of the test.
export function stepItems(from, target) {
  const content = contentOf(target);
  const add = (step) => () => addStep(cardOf(from), step);
  if (target.kind === 'place') return [{ label: t('Call it'), hint: t('Adds a request to the test'), icon: 'send', run: add({ request: `GET ${target.ref}/`, checks: [{ status: 200 }] }) }];
  const http = content.type === 'mock' && content.protocol === 'http';
  const [route] = http ? content.routes : [];
  return [
    ...(content.type === 'inspector' ? [{ label: t('Send it an event'), hint: t('As a provider would'), icon: 'webhook', run: add({ event: 'stripe payment_intent.succeeded', to: content.slug }) }] : []),
    { label: http ? t('Expect a call to it') : t('Expect something to arrive'), hint: t('Waits, and checks what came'), icon: 'inbox', run: add({ expect: content.slug, exactly: 1 }) },
    ...(http ? [{ label: t('Call it'), hint: t('Adds a request to the test'), icon: 'send', run: add({ request: `${(route.methods[0] || 'GET')} {{sidegate}}/${content.slug}${route.path === '/' ? '' : route.path}`, checks: [{ status: { '<': 400 } }] }) }] : []),
    ...(http && route.responses.length ? [{ label: t('Change its answer'), hint: t('For the steps after it'), icon: 'mock', run: add({ mock: content.slug, respond: (route.responses.find((item) => !item.active) || route.responses[0]).name }) }] : []),
  ];
}
async function addStep(card, step) {
  // What is being changed beside the canvas goes first.
  if (testsChanged().includes(`test-${card.ref}-edit`) && !await saveTests([`test-${card.ref}-edit`])) return;
  const made = await mutate(async () => { const test = await api.get(`/tests/${card.ref}`); return api.patch(`/tests/${card.ref}`, { steps: [...test.steps, step], baseVersion: test.version }); });
  if (!made) return;
  if (state.test && state.test.id === made.id) state.test = made;
  loadTests().catch(() => {});
  await reloadBoard();
  pick([card.id], { line: made.steps.at(-1).id });
}

// ---------------- the canvas ----------------
const WHAT = { test: 'Test', endpoint: 'Endpoint', place: 'Server', note: 'Note' };
// Where a card is right now: a drag is not a change before it ends.
const placeOf = (node) => (gesture && gesture.type === 'move' && gesture.moved && gesture.ids.includes(node.id) ? { x: node.x + gesture.dx, y: node.y + gesture.dy } : node);
function canvas(board) {
  if (gesture && isGone(gesture)) release();
  const { view } = board;
  const nodes = placed();
  const links = board.draft.links.filter((item) => [item.from, item.to].every((id) => nodes.some((node) => node.id === id)));
  const draft = { nodes, links };
  const ids = picked();
  const chosen = ids.length === 1 ? cardOf(ids[0]) : null;
  const link = pickedLink();
  const all = edges();
  // With one card chosen, what it has nothing to do with steps back.
  const near = chosen && chosen.kind !== 'note' ? new Set([chosen.id, ...all.flatMap((edge) => (edge.from === chosen.id ? [edge.to] : edge.to === chosen.id ? [edge.from] : [])), ...draft.links.flatMap((item) => (item.from === chosen.id ? [item.to] : item.to === chosen.id ? [item.from] : []))]) : null;
  const shown = view || { x: 0, y: 0, z: 1 };
  const row = state.route.query.step || null;
  return h('div', {
    key: 'canvas', id: 'board', class: `board ${gesture && gesture.moved ? `is-${gesture.type}` : ''}`, tabindex: '0', role: 'region', 'aria-label': t('Canvas'), 'aria-describedby': 'board-keys',
    style: groundOf(shown),
    mount: () => { release(); if (!state.board.view) fit({ least: 0.6 }); }, unmount: release, onpointerdown: down, onpointermove: move, onpointerup: up, onpointercancel: up, onwheel: wheel, onclick: click, ondblclick: twice,
  },
  h('p', { id: 'board-keys', class: 'sr-only' }, t('Tab goes from card to card and Enter chooses one. Arrow keys move the chosen card, Delete takes it away.')),
  h('div', { class: `board-world ${board.glide ? 'gliding' : ''}`, style: `${worldOf(shown)}${view ? '' : ';visibility:hidden'}` },
    lines(draft, all, { chosen, row, link }),
    draft.nodes.map((node) => (gesture && gesture.type === 'size' && gesture.size && gesture.card === node.id ? { ...node, ...gesture.size } : node)).map((node, i) => cardView(node, i, { ids, near, row: chosen && chosen.id === node.id ? row : null })),
    draft.links.map((item) => linkLabel(item, draft.links, link, near && !(chosen && (item.from === chosen.id || item.to === chosen.id)))),
    gesture && gesture.type === 'frame' && gesture.moved && h('div', { class: 'board-frame', style: (({ x, y, w, h: tall }) => `left:${x}px;top:${y}px;width:${w}px;height:${tall}px`)(frameOf(gesture)) })),
  h('span', { id: 'board-point', class: 'board-point', tabindex: '-1', 'aria-label': t('Add') }),
  tools(board), !board.draft.nodes.length && nothingYet());
}
function nothingYet() {
  const tests = state.tests.tests.length;
  return h('div', { class: 'board-start' }, h('div', { class: 'card' }, empty(t('This canvas is empty'), t('Put tests on it and connect them in the order they should run. What they call appears beside them.'),
    tests > 0 && button(t('Choose tests'), () => chooseTests(), { kind: 'primary', icon: 'flask' }), button(t('New test'), () => addNewTest(), { icon: 'plus', kind: tests ? '' : 'primary' }))));
}
function tools(board) {
  const { view } = board;
  const tool = (name, label, onclick, more = {}) => button('', onclick, { kind: 'ghost', small: true, icon: name, label, ...more });
  return [
    h('div', { class: 'board-tools top', key: 'top' }, menu((props) => h('button', { type: 'button', class: 'btn sm', ...props }, icon('plus', { w: 14 }), t('Add')), addItems()),
      !board.side && tool('panel', t('Show the panel'), () => { board.side = true; update(); })),
    h('div', { class: 'board-tools bottom', key: 'bottom', role: 'toolbar', 'aria-label': t('Canvas') },
      tool('minus', t('Zoom out'), () => zoomTo(view.z / 1.2)), h('button', { type: 'button', class: 'btn sm ghost zoom', title: t('Actual size'), onclick: () => zoomTo(1) }, `${Math.round((view ? view.z : 1) * 100)}%`), tool('plus', t('Zoom in'), () => zoomTo(view.z * 1.2)), tool('fit', t('Show everything'), () => fit()), h('span', { class: 'gap' }),
      tool('undo', t('Undo'), undo, { disabled: !board.past.length }), tool('redo', t('Redo'), redo, { disabled: !board.future.length }), h('span', { class: 'gap' }),
      tool('tidy', t('Put everything in order'), () => { tidy(); requestAnimationFrame(() => fit()); }, { disabled: board.draft.nodes.length < 2 })),
  ];
}

// ---------------- cards ----------------
const says = (node, content) => {
  if (node.kind === 'place') { const found = state.workflow.places[node.id]; return found && found.addresses.length ? found.addresses.join(', ') : /\{\{/.test(node.ref) ? t('has no value yet') : t('Another server'); }
  if (!content) return '';
  if (node.kind === 'endpoint') return `/${content.slug}`;
  return [plural(content.steps.length, '{n} step', '{n} steps'), content.rows > 0 && plural(content.rows, '{n} row', '{n} rows'), node.waitMs > 0 && t('waits {n} s', { n: number(node.waitMs / 1000) }), node.values && Object.keys(node.values).length > 0 && plural(Object.keys(node.values).length, '{n} own value', '{n} own values')].filter(Boolean).join(' · ');
};
const iconOf = (node, content) => (node.kind === 'place' ? 'app' : node.kind === 'endpoint' ? (content && content.type === 'inspector' ? 'webhook' : 'mock') : 'flask');
function rowView(node, item, chosen) {
  if (node.kind === 'endpoint') {
    const active = item.responses.find((response) => response.active) || item.responses[0];
    return h('button', { key: item.id, type: 'button', tabindex: '-1', class: `board-row ${chosen ? 'on' : ''} ${item.off ? 'off' : ''}`, 'data-row': item.id }, h('span', { class: `mono strong ${methodTone(item.methods[0])}` }, item.methods[0] || t('ANY')), h('span', { class: 'grow ellipsis mono' }, item.path), active && h('span', { class: `mono ${statusTone(active.status)}`, title: active.name }, active.status));
  }
  const status = stepStatus(node, item.id);
  return h('button', { key: item.id, type: 'button', tabindex: '-1', class: `board-row ${chosen ? 'on' : ''} ${item.off ? 'off' : ''} ${status === 'running' ? 'now' : ''}`, 'data-row': item.id, 'data-beside': item.beside, style: item.depth ? `--in:${12 + Math.min(item.depth, 4) * 12}px` : undefined, title: item.name }, h('span', { class: 'sign muted' }, icon(item.runs || (STEP_TYPES[item.type] || STEP_TYPES.check).icon, { w: 14 })), h('span', { class: 'grow ellipsis' }, item.name), status && !['not_run', 'queued'].includes(status) && statusSign(status, { size: 13 }));
}
// The lines that have no room. One that failed among them is the one to know of.
function moreRow(node, content, from, left) {
  const bad = node.kind === 'test' && content.steps.slice(from).find((step) => stepStatus(node, step.id) === 'failed');
  if (!bad) return h('div', { key: 'more', class: 'board-row muted' }, t('and {n} more', { n: left }));
  return h('button', { key: 'more', type: 'button', tabindex: '-1', class: 'board-row', 'data-row': bad.id, title: bad.name }, h('span', { class: 'grow ellipsis' }, bad.name), h('span', { class: 'muted nowrap' }, t('+ {n} more', { n: left - 1 })), statusSign('failed', { size: 13 }));
}
function cardView(node, i, { ids, near, row }) {
  const content = contentOf(node);
  const at = placeOf(node);
  const on = ids.includes(node.id);
  const status = node.kind === 'test' ? statusOf(node) : null;
  const gone = isMissing(node);
  const hit = node.kind === 'endpoint' ? state.board.hits.get(node.ref) : null;
  const place = node.kind === 'test' ? order().indexOf(node.id) + 1 : 0;
  const target = gesture && gesture.type === 'link' && gesture.over === node.id;
  const steps = content && node.kind === 'test' ? content.steps.map((step) => stepStatus(node, step.id) || '').join() : '';
  const writing = state.board.writing === node.id;
  const deps = [JSON.stringify(node), at.x, at.y, content, on, near ? near.has(node.id) : true, row, status, steps, gone, hit ? hit.n : 0, place, target, writing, node.kind === 'place' ? says(node) : '', i];
  return memo(node.id, deps, () => {
    const classes = ['board-card', node.kind === 'note' ? 'sticky' : node.kind, on && 'picked', near && !near.has(node.id) && node.kind !== 'note' && 'far', gone && 'gone', status, target && 'target', node.kind === 'note' && (node.color || 'yellow')].filter(Boolean).join(' ');
    const base = { key: node.id, id: `card-${node.id}`, 'data-card': node.id, class: classes, style: `transform:translate(${at.x}px,${at.y}px);width:${widthOf(node)}px;height:${heightOf(node, content)}px` };
    if (node.kind === 'note') return noteCard(node, base, writing, on);
    const { shown, left } = linesOf(node, content);
    const result = node.kind === 'test' ? resultOf(node) : null;
    const bad = status === 'failed' && result && result.message;
    const name = nameOf(node);
    return h('div', base,
      h('button', { type: 'button', class: 'board-title', 'aria-pressed': String(on), 'aria-label': [t(WHAT[node.kind]), place > 0 && t('number {n}', { n: place }), name, status && statusText(status)].filter(Boolean).join(', '), onfocus: () => reveal(node.id) },
        node.kind === 'test' ? h('span', { class: 'board-number' }, place) : h('span', { class: 'board-icon' }, icon(iconOf(node, content), { w: 16 })),
        h('span', { class: 'grow' }, h('span', { class: `board-name ellipsis ${node.kind === 'place' && !isApp(node) ? 'mono' : ''}` }, name), h('span', { class: `board-says ellipsis ${bad ? 't-danger' : ''} ${node.kind === 'endpoint' ? 'mono' : ''}` }, gone ? t('This was deleted') : bad ? result.message : status === 'not_run' && result && result.message ? result.message : says(node, content))),
        status && statusSign(status, { size: 17 }), hit && h('span', { class: `mono small ${statusTone(hit.request.status)}`, title: t('Latest request since you opened this canvas') }, hit.request.status)),
      shown.length > 0 && h('div', { class: 'board-rows' }, shown.map((item) => rowView(node, item, row === item.id)), left > 0 && moreRow(node, content, shown.length, left)),
      hit && h('span', { key: `hit-${hit.n}`, class: 'board-ping' }),
      node.kind === 'test' && !gone && h('button', { type: 'button', class: 'board-handle', 'data-handle': node.id, onfocus: () => revealHandle(node.id), 'aria-haspopup': 'menu', 'aria-label': t('What runs after {name}', { name }), title: t('Drag to what comes next, or click') }, icon('plus', { w: 12 })));
  });
}
function noteCard(node, base, writing, on) {
  const done = () => { if (state.board && state.board.writing === node.id) { state.board.writing = null; update(); } };
  return h('div', base,
    writing ? h('textarea', { class: 'board-write', value: node.text, maxlength: 5000, 'aria-label': t('Text of the note'), placeholder: t('Write something…'), oninput: (event) => editCard(node.id, (item) => { item.text = event.target.value; }, { together: `note-${node.id}` }), onblur: done, onkeydown: (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done(); const card = document.querySelector(`[data-card="${CSS.escape(node.id)}"] .board-title`); if (card) card.focus(); } }, mount: (el) => { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); reveal(node.id); } })
      : h('button', { type: 'button', class: 'board-title board-text', 'aria-pressed': String(on), 'aria-label': `${t('Note')}: ${node.text || t('empty')}`, title: t('Double-click to write'), onfocus: () => reveal(node.id) }, node.text || h('span', { class: 'muted' }, t('Double-click to write'))),
    on && h('span', { class: 'board-size', 'data-size': '', 'aria-hidden': 'true' }));
}

// ---------------- lines ----------------
const middleOf = (node) => { const at = placeOf(node); return at.x + widthOf(node) / 2; };
// Several arrows below one card start beside each other, in the order of where they go.
function spread(link, links, end) {
  const own = end === 'from' ? 'from' : 'to';
  const other = own === 'from' ? 'to' : 'from';
  const list = links.filter((item) => item[own] === link[own]).sort((a, b) => middleOf(cardOf(a[other])) - middleOf(cardOf(b[other])));
  return (list.indexOf(link) - (list.length - 1) / 2) * Math.min(36, 160 / list.length);
}
function linkPath(link, links) {
  const [a, b] = [cardOf(link.from), cardOf(link.to)];
  if (!a || !b) return null;
  const [p, q] = [placeOf(a), placeOf(b)];
  const from = { x: middleOf(a) + spread(link, links, 'from'), y: p.y + heightOf(a, contentOf(a)) };
  const to = { x: middleOf(b) + spread(link, links, 'to'), y: q.y - 7 };
  const bend = Math.min(180, Math.max(40, Math.abs(to.y - from.y) / 2));
  return { d: `M${from.x} ${from.y}C${from.x} ${from.y + bend} ${to.x} ${to.y - bend} ${to.x} ${to.y}`, tip: `M${to.x - 6} ${to.y - 2}L${to.x} ${to.y + 7}L${to.x + 6} ${to.y - 2}Z`, x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
}
function edgePath(edge) {
  const [a, b] = [cardOf(edge.from), cardOf(edge.to)];
  const [p, q] = [placeOf(a), placeOf(b)];
  const right = middleOf(b) >= middleOf(a);
  const from = { x: right ? p.x + widthOf(a) : p.x, y: p.y + lineAt(a, contentOf(a), edge.row) };
  const to = { x: right ? q.x : q.x + widthOf(b), y: q.y + lineAt(b, contentOf(b), edge.toRow) };
  const out = right ? 1 : -1;
  // What a test waits for comes to it, so the tip is on its side.
  const back = edge.how === 'expect';
  const [start, end, way] = back ? [to, from, -out] : [from, to, out];
  const tip = { x: end.x - way * 7, y: end.y };
  const bend = Math.min(160, Math.max(36, Math.abs(end.x - start.x) / 2));
  return { d: `M${start.x} ${start.y}C${start.x + way * bend} ${start.y} ${tip.x - way * bend} ${tip.y} ${tip.x} ${tip.y}`, tip: `M${tip.x} ${tip.y - 5}L${end.x - way} ${end.y}L${tip.x} ${tip.y + 5}Z` };
}
function lines(draft, all, { chosen, row, link }) {
  const drawn = new Set();
  const out = [];
  for (const edge of all) {
    const path = edgePath(edge);
    const key = `${path.d}${edge.how}`;
    if (drawn.has(key)) continue; // of a card that is folded
    drawn.add(key);
    const from = cardOf(edge.from);
    const status = from.kind === 'test' ? stepStatus(from, edge.row) : null;
    const on = chosen && (edge.from === chosen.id || edge.to === chosen.id) && (!row || edge.row === row || edge.toRow === row);
    out.push(h('g', { key: `${edge.from}-${edge.row}-${edge.to}-${edge.toRow}-${edge.how}`, class: `line ${edge.how} ${on ? 'on' : chosen && chosen.kind !== 'note' ? 'far' : ''} ${status === 'running' ? 'now' : status === 'failed' ? 'bad' : ''}` }, h('path', { class: 'line-hit', d: path.d, 'data-edge': `${edge.from}~${from.kind === 'test' ? edge.row : edge.row || ''}` }), h('path', { class: 'line-path', d: path.d }), h('path', { class: 'line-tip', d: path.tip })));
  }
  for (const item of draft.links) {
    const path = linkPath(item, draft.links);
    if (!path) continue;
    const from = statusOf(cardOf(item.from));
    const taken = from && (item.when === 'always' ? ['passed', 'failed'].includes(from) : from === item.when);
    out.push(h('g', { key: `then-${item.from}-${item.to}`, class: `line then ${item.when} ${link === item ? 'on' : chosen && chosen.kind !== 'note' && item.from !== chosen.id && item.to !== chosen.id ? 'far' : ''} ${from && !['running', 'queued'].includes(from) ? (taken ? 'taken' : 'untaken') : ''}` }, h('path', { class: 'line-hit', d: path.d, 'data-line': `${item.from}~${item.to}` }), h('path', { class: 'line-path', d: path.d }), h('path', { class: 'line-tip', d: path.tip })));
  }
  if (gesture && gesture.type === 'link' && gesture.moved) {
    const from = cardOf(gesture.from);
    const start = { x: middleOf(from), y: placeOf(from).y + heightOf(from, contentOf(from)) };
    const bend = Math.max(30, Math.abs(gesture.at.y - start.y) / 2);
    out.push(h('g', { key: 'new', class: 'line then new' }, h('path', { class: 'line-path', d: `M${start.x} ${start.y}C${start.x} ${start.y + bend} ${gesture.at.x} ${gesture.at.y - bend} ${gesture.at.x} ${gesture.at.y}` })));
  }
  return h('svg', { class: 'board-lines', 'aria-hidden': 'true', width: 1, height: 1 }, out);
}
// The condition of an arrow is a button on it, so that it can be reached and read.
function linkLabel(link, links, chosen, far) {
  const path = linkPath(link, links);
  if (!path) return null;
  const text = WHEN()[link.when];
  const names = { from: nameOf(cardOf(link.from)), to: nameOf(cardOf(link.to)) };
  return h('button', { key: `label-${link.from}-${link.to}`, type: 'button', class: `board-when ${link.when} ${chosen === link ? 'picked' : ''} ${far ? 'far' : ''}`, 'data-line': `${link.from}~${link.to}`, style: `transform:translate(${path.x}px,${path.y}px) translate(-50%,-50%)`, onfocus: () => show({ x: path.x - 50, y: path.y - 12, w: 100, h: 24 }), 'aria-label': t('After {from}, {when}: {to}', { ...names, when: text }), title: text }, link.when === 'passed' ? icon('check', { w: 11 }) : text);
}

// ---------------- the same as a list ----------------
function listView(board) {
  const { draft } = board;
  const ids = picked();
  const all = edges();
  const tests = order().map(cardOf);
  const others = draft.nodes.filter((node) => node.kind !== 'test');
  const item = (node, sign, lines_) => h('li', { key: node.id }, h('button', { type: 'button', class: 'list-row board-item', 'aria-current': ids.includes(node.id) ? 'true' : undefined, onclick: () => pick([node.id]) }, sign, h('span', { class: 'grow' }, h('span', { class: 'title break' }, nameOf(node)), lines_.filter(Boolean).map((text, i) => h('span', { key: i, class: 'small muted break', style: 'display:block' }, text)))));
  const uses = (node) => { const names = [...new Set(all.filter((edge) => edge.from === node.id).map((edge) => nameOf(cardOf(edge.to))))]; return names.length ? t('Uses {names}', { names: names.join(', ') }) : null; };
  const comes = (node) => { const into = draft.links.filter((link) => link.to === node.id); return into.length ? into.map((link) => t('After {from}, {when}', { from: nameOf(cardOf(link.from)), when: WHEN()[link.when] })).join('; ') : t('Runs first'); };
  return h('div', { key: 'list', class: 'board-list' },
    h('div', { class: 'row wrap' }, h('h2', { class: 'grow' }, t('In this order')), menu((props) => h('button', { type: 'button', class: 'btn sm', ...props }, icon('plus', { w: 14 }), t('Add')), addItems())),
    tests.length ? h('ol', { class: 'card flush' }, tests.map((node, i) => item(node, statusOf(node) ? statusSign(statusOf(node)) : h('span', { class: 'board-number small' }, i + 1), [comes(node), uses(node), statusOf(node) === 'failed' && (resultOf(node) || {}).message]))) : h('div', { class: 'card' }, empty(t('No tests yet'), t('Add the tests that belong together.'), button(t('New test'), () => addNewTest(), { kind: 'primary', icon: 'plus' }))),
    others.length > 0 && [h('h2', {}, t('What they use, and notes')), h('ul', { class: 'card flush' }, others.map((node) => item(node, h('span', { class: 'sign muted' }, icon(node.kind === 'note' ? 'note' : iconOf(node, contentOf(node)))), [node.kind === 'note' ? null : says(node, contentOf(node))])))]);
}
