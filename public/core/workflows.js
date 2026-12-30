// The workflow that is open: what stands on its canvas, the changes to it, and its runs.
// Every change is kept at once and can be undone. What a card shows comes from the
// server, so it is always what the test or the endpoint is now.
import * as api from './api.js';
import { t } from './i18n.js';
import { describe, isDirty, mutate, set, state, throttle, toast, update } from './store.js';
import { followWorkspace, go, replaceQuery } from './data.js';
import { finished, lookAt } from './tests.js';
import { arrange, boundsOf } from './board-layout.js';
import { after, combine, inOrder } from './board-plan.js';

const SAVE_AFTER = 350;
const UNDO = 100;
const copy = (value) => JSON.parse(JSON.stringify(value));
const draftOf = ({ name, description, everyMinutes, parallel, nodes, links }) => copy({ name, description, everyMinutes, parallel: !!parallel, nodes: nodes.map(({ missing: _missing, ...node }) => node), links });

// ---------------- the list ----------------
export async function loadWorkflows() {
  const { workspace } = state;
  const workflows = await api.get(`/workflows?workspace=${workspace}`);
  if (workspace === state.workspace) set({ workflows });
}
export const refreshWorkflows = throttle(loadWorkflows, 400);
export async function createWorkflow(fields, path = '') {
  const made = await mutate(() => api.post(`/workflows${path}`, { workspaceId: state.workspace, ...fields }));
  if (made) { await loadWorkflows(); go('workflow', { workflow: made.id }); }
  return made;
}
export const freeWorkflowName = (base) => { const taken = new Set((state.workflows || []).map((item) => item.name.toLowerCase())); let name = base; for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`; return name; };

// ---------------- opening ----------------
const cameras = new Map(); // where each canvas was left
const freshBoard = (workflow) => ({ id: workflow.id, workspaceId: workflow.workspaceId, draft: draftOf(workflow), base: '', version: workflow.version, past: [], future: [], together: null, timer: null, saving: null, failed: null, refused: null, run: null, runs: null, live: new Map(), hits: new Map(), view: cameras.get(workflow.id) || null, side: window.innerWidth > 900, glide: false });
export async function openWorkflow(id) {
  const workflow = await api.get(`/workflows/${id}`);
  if (state.route.params.workflow !== id) return;
  await followWorkspace(workflow.workspaceId);
  const board = freshBoard(workflow);
  board.base = JSON.stringify(board.draft);
  set({ workflow, board });
  loadBoardRuns().catch(() => {});
  if (workflow.last && !state.route.query.run) await showRun(workflow.last.id);
}
export function closeWorkflow() {
  const { board } = state;
  if (!board) return;
  save().then(() => { if (board.failed) toast(t('“{name}” was not saved. {reason}', { name: board.draft.name, reason: board.failed }), { kind: 'error' }); }, () => {});
  if (board.view) cameras.set(board.id, board.view);
  Object.assign(state, { board: null, workflow: null, test: null, testView: null });
}
export async function loadBoardRuns() { const { board } = state; const runs = await api.get(`/test-runs?workspace=${board.workspaceId}&workflow=${board.id}&limit=8`); if (state.board === board) { board.runs = runs; update(); } }

// ---------------- what is on it ----------------
export const contentOf = (node) => (node.kind === 'test' ? state.workflow.tests[node.ref] : node.kind === 'endpoint' ? state.workflow.endpoints[node.ref] : null);
export const cardOf = (id) => (state.board ? state.board.draft.nodes.find((node) => node.id === id) : null) || null;
export const isMissing = (node) => ['test', 'endpoint'].includes(node.kind) && !contentOf(node) && state.workflow.nodes.some((item) => item.id === node.id && item.missing);
export const isApp = (node) => /^\{\{\s*baseUrl\s*\}\}\/*$/.test(node.ref);
export const nameOf = (node) => (node.kind === 'note' ? node.text.split('\n')[0].slice(0, 60) || t('Note') : node.kind === 'place' ? (isApp(node) ? t('Your app') : node.ref) : (contentOf(node) || node).name || t('Untitled'));
// A card that was just added has no place before the server gave it one.
export const placed = () => state.board.draft.nodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y));
// Lines between cards that are both still there.
export const edges = () => { const ids = new Set(placed().map((node) => node.id)); return state.workflow.edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to)); };
export const order = () => { const { board } = state; const key = JSON.stringify([board.draft.nodes.map(({ id, x, y }) => [id, x, y]), board.draft.links]); if (board.orderOf !== key) Object.assign(board, { orderOf: key, order: inOrder(board.draft.nodes, board.draft.links).map((node) => node.id) }); return board.order; };
export function freeCardId(name) {
  const base = String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'card';
  let id = base;
  for (let n = 2; cardOf(id) || id in {}; n++) id = `${base}-${n}`;
  return id;
}

// ---------------- what is chosen: in the address, so that it is there on return ----------------
export const picked = () => String(state.route.query.card || '').split(',').filter((id) => id && cardOf(id));
export const pickedLink = () => { const [from, to] = String(state.route.query.link || '').split('~'); return (state.board && state.board.draft.links.find((link) => link.from === from && link.to === to)) || null; };
// One card that was chosen opens the panel; what was only moved does not.
export function pick(ids, { line, quiet = false } = {}) {
  const { card: _card, step: _step, link: _link, ...rest } = state.route.query;
  replaceQuery({ ...rest, ...(ids.length ? { card: ids.join(',') } : {}), ...(line ? { step: line } : {}) });
  if (ids.length === 1 && !quiet) state.board.side = true;
  inspect().catch(() => {});
  update();
}
export function pickLink(link) { const { card: _card, step: _step, link: _link, ...rest } = state.route.query; replaceQuery({ ...rest, link: `${link.from}~${link.to}` }); state.board.side = true; update(); }
// The test on the chosen card in full, with what happened to it in the run that is shown.
export async function inspect() {
  const { board } = state;
  const ids = board ? picked() : [];
  const node = ids.length === 1 ? cardOf(ids[0]) : null;
  if (!node || node.kind !== 'test' || isMissing(node)) return;
  if (!state.test || state.test.id !== node.ref) {
    Object.assign(state, { test: null, testView: null });
    update();
    const test = await api.get(`/tests/${node.ref}`);
    if (state.board !== board || picked()[0] !== node.id) return;
    state.test = test;
  }
  const runId = board.run ? board.run.id : null;
  if (!state.testView || state.testView.nodeId !== node.id || state.testView.of !== runId) await lookAt(state.test, runId, node.id);
}

// ---------------- changing ----------------
export function change(work, { together = null } = {}) {
  const { board } = state;
  const before = JSON.stringify(board.draft);
  work(board.draft);
  if (JSON.stringify(board.draft) === before) return;
  // What is typed into one field is one thing to undo.
  if (!together || board.together !== together) { board.past.push(before); if (board.past.length > UNDO) board.past.shift(); }
  Object.assign(board, { together, future: [], failed: null });
  later();
  update();
}
function later() { const { board } = state; clearTimeout(board.timer); board.timer = setTimeout(() => save().catch(() => {}), SAVE_AFTER); }
function travel(from, to) {
  const { board } = state;
  if (!board[from].length) return;
  board[to].push(JSON.stringify(board.draft));
  board.draft = JSON.parse(board[from].pop());
  Object.assign(board, { together: null, failed: null });
  glide();
  later();
  update();
}
export const undo = () => travel('past', 'future');
export const redo = () => travel('future', 'past');
// Cards that are moved by something else than the hand go there visibly.
export function glide() { const { board } = state; board.glide = true; clearTimeout(board.gliding); board.gliding = setTimeout(() => { board.glide = false; update(); }, 350); }

// What the server has now, with what changed here since `sent`.
function take(board, fresh, sent) {
  const theirs = draftOf(fresh);
  board.draft = combine(JSON.parse(sent), board.draft, theirs);
  board.version = fresh.version;
  board.base = JSON.stringify(theirs);
  if (state.board === board) state.workflow = fresh;
}
// A name that another workflow has is not sent again: everything else is kept meanwhile.
const toSend = (board) => (board.refused && board.refused.name === board.draft.name ? { ...board.draft, name: JSON.parse(board.base).name } : board.draft);
const isSaved = (board) => JSON.stringify(toSend(board)) === board.base;
// What could not be saved, in words, or null.
export const trouble = (board) => board.failed || (board.refused && board.refused.name === board.draft.name ? board.refused.reason : null);
export function dropChanges() { const { board } = state; clearTimeout(board.timer); Object.assign(board, { timer: null, base: JSON.stringify(board.draft), failed: null, refused: null }); }
// The server finds something wrong with what was sent. → true when the rest can be saved now.
function refusal(board, sent, error) {
  const wrong = Object.entries(error.fields || {});
  if (!wrong.length) return false;
  if (error.fields.name && sent.name !== JSON.parse(board.base).name) { board.refused = { name: sent.name, reason: error.message }; return true; }
  // A card that was brought back, or put there, while its test was deleted.
  const gone = wrong.map(([path, text]) => /^nodes\.\d+\.(test|endpoint)$/.test(path) && text !== 'Required' && sent.nodes[path.split('.')[1]]).filter(Boolean);
  if (!gone.length) return false;
  const ids = gone.map((node) => node.id);
  board.draft.nodes = board.draft.nodes.filter((node) => !ids.includes(node.id));
  board.draft.links = board.draft.links.filter((link) => !ids.includes(link.from) && !ids.includes(link.to));
  for (const node of gone) toast(t('“{name}” does not exist any more, so it is not on the canvas either.', { name: node.name || node.ref }));
  return true;
}
function reasonOf(board, sent, error) {
  const [path, text] = Object.entries(error.fields || {})[0] || [];
  const node = path && state.board === board && sent.nodes[(/^nodes\.(\d+)/.exec(path) || [])[1]];
  return node ? t('{name}: {reason}', { name: nameOf(node), reason: t(text) }) : describe(error);
}
// One after another, each with what is there by then.
export async function save(options) {
  const { board } = state;
  if (!board) return;
  clearTimeout(board.timer);
  board.timer = null;
  while (board.saving) await board.saving;
  if (isSaved(board)) return;
  let again = false;
  let sent;
  board.saving = (async () => {
    try {
      // Somebody else was faster: both changes are kept.
      for (let tries = 0; !isSaved(board); tries++) {
        sent = JSON.stringify(toSend(board));
        try { take(board, await api.request('PATCH', `/workflows/${board.id}`, { ...JSON.parse(sent), baseVersion: board.version }, options), sent); break; }
        catch (error) { if (error.status !== 409 || Object.keys(error.fields).length || tries > 4) throw error; adopt(board, await api.get(`/workflows/${board.id}`)); }
      }
      board.failed = null;
      if (state.workflows) refreshWorkflows();
    } catch (error) {
      if (error.status === 404) { if (state.board === board) set({ missing: true }); }
      else if (refusal(board, JSON.parse(sent), error)) again = true;
      // Changed there all the time: it has its turn in a moment.
      else if (error.status === 409 && state.board === board) later();
      else board.failed = reasonOf(board, JSON.parse(sent), error);
    } finally { board.saving = null; update(); }
  })();
  await board.saving;
  if (again && state.board === board) await save(options);
}
// What was changed somewhere else can be undone here like a change of one's own.
function adopt(board, fresh) {
  const before = JSON.stringify(board.draft);
  const watched = state.board === board ? [...new Set([...picked(), board.writing])].map(cardOf).filter(Boolean).map((node) => ({ ...node, title: nameOf(node) })) : [];
  take(board, fresh, board.base);
  if (JSON.stringify(board.draft) === before) return false;
  for (const { title, ...node } of watched) if (!cardOf(node.id)) toast(t('“{name}” was taken off the canvas somewhere else.', { name: title }), { action: { label: t('Undo'), run: () => putBack(board, [node], JSON.parse(before).links) } });
  board.past.push(before);
  if (board.past.length > UNDO) board.past.shift();
  Object.assign(board, { together: null, future: [] });
  if (state.board === board) glide();
  return true;
}
// Something only the server can do: it knows what the tests use.
export async function ask(body) {
  await save();
  const { board } = state;
  const fresh = await mutate(() => api.patch(`/workflows/${board.id}`, { ...body, baseVersion: board.version }));
  if (!fresh || state.board !== board) return null;
  adopt(board, fresh);
  update();
  return fresh;
}
export async function reloadBoard() {
  const { board } = state;
  if (!board) return;
  try {
    while (board.saving) await board.saving;
    const fresh = await api.get(`/workflows/${board.id}`);
    if (state.board !== board) return;
    // Asked before the last change arrived there.
    if (board.saving || fresh.version < board.version) { await reloadBoard(); return; }
    if (fresh.version === board.version) state.workflow = fresh; else adopt(board, fresh);
    update();
  } catch (error) { if (error.status === 404 && state.board === board) set({ missing: true }); }
}
// What the cards show may have changed; the cards themselves only when nobody moves them.
export const refreshBoard = throttle(async () => { const { board } = state; if (board && !board.timer && !board.saving) await reloadBoard(); }, 300);
export function onWorkflowChange({ id, action, actor }) {
  if (state.workflows) refreshWorkflows();
  const { board } = state;
  if (!board || board.id !== id) return;
  if (action === 'deleted') { set({ missing: true }); return; }
  refreshBoard();
  if (actor && actor.kind === 'agent') toast(t('{name} changed this workflow.', { name: actor.name }));
}
export async function saveWorkflowNow() { await save(); const { board } = state; return !board || !board.failed; }

// ---------------- putting things on it ----------------
// at: { x, y }, or nothing for a free place that the server chooses.
export function addCards(cards, { at = null, from = null } = {}) {
  const ids = [];
  change((draft) => {
    for (const [i, card] of cards.entries()) {
      const id = freeCardId(card.kind === 'note' ? 'note' : card.name || card.ref);
      draft.nodes.push({ id, ...card, ...(at ? { x: Math.round((at.x + i * 40) / 8) * 8, y: Math.round((at.y + i * 40) / 8) * 8 } : {}) });
      ids.push(id);
      if (from && card.kind === 'test') draft.links.push({ from, to: id, when: 'passed' });
    }
  });
  return ids;
}
export async function addAndShow(cards, { uses = true, ...options } = {}) {
  const ids = addCards(cards, options);
  await save();
  if (!state.board || state.board.failed) return ids;
  if (uses && cards.some((card) => card.kind === 'test') && ids.some((id) => state.workflow.absent[id])) await ask({ show: ids });
  pick(ids.length === 1 ? ids : []);
  return ids;
}
// Exactly these cards and their arrows, whatever was done since.
function putBack(board, nodes, links) {
  if (state.board !== board) return;
  change((draft) => {
    draft.nodes.push(...copy(nodes.filter((node) => !cardOf(node.id))));
    for (const link of links) if (nodes.some((node) => node.id === link.from || node.id === link.to) && cardOf(link.from) && cardOf(link.to) && canLink(link.from, link.to)) draft.links.push(copy(link));
  });
}
// → what puts them back.
export function removeCards(ids) {
  const { board } = state;
  const { nodes, links } = copy(board.draft);
  change((draft) => { draft.nodes = draft.nodes.filter((node) => !ids.includes(node.id)); draft.links = draft.links.filter((link) => !ids.includes(link.from) && !ids.includes(link.to)); });
  pick([]);
  return () => putBack(board, nodes.filter((node) => ids.includes(node.id)), links);
}
// Not to itself, not twice, and never in a circle.
export const canLink = (from, to) => from !== to && !state.board.draft.links.some((link) => link.from === from && link.to === to) && !after(to, state.board.draft.links).includes(from);
export function connect(from, to, when = 'passed') { if (!canLink(from, to)) return false; change((draft) => { draft.links.push({ from, to, when }); }); return true; }
export const editLink = (link, when) => change((draft) => { const found = draft.links.findIndex((item) => item.from === link.from && item.to === link.to); if (when) draft.links[found].when = when; else draft.links.splice(found, 1); });
export const editCard = (id, work, options) => change((draft) => { const node = draft.nodes.find((item) => item.id === id); if (node) work(node); }, options);
export function tidy() {
  glide();
  change((draft) => { const places = arrange(draft.nodes, draft.links, edges(), contentOf); for (const node of draft.nodes) Object.assign(node, places.get(node.id)); });
}
export const bounds = () => boundsOf(placed(), contentOf);

// ---------------- running ----------------
export const testsChanged = () => Object.keys(state.forms).filter((key) => /^test-.+-edit$/.test(key) && isDirty(state.forms[key]));
// → false when one of them cannot be saved: it is shown then, with the reason beside it.
export async function saveTests(keys = testsChanged()) {
  for (const key of keys) {
    const entry = state.forms[key];
    if (!entry.save || await entry.save()) continue;
    const node = state.board && state.board.draft.nodes.find((item) => item.kind === 'test' && `test-${item.ref}-edit` === key);
    if (node) pick([node.id], { line: entry.mistake });
    toast(t('Not run: the changes to “{name}” could not be saved.', { name: entry.value.name }), { kind: 'error' });
    return false;
  }
  return true;
}
export async function runWorkflow(nodeIds = null, { bail = false } = {}) {
  if (!await saveWorkflowNow()) { toast(t('Not run: the workflow could not be saved. {reason}', { reason: state.board.failed }), { kind: 'error' }); return null; }
  // What was changed beside the canvas is what is meant to run.
  if (!await saveTests()) return null;
  const run = await mutate(() => api.post('/test-runs', { workspaceId: state.workspace, workflowId: state.board.id, environmentId: (state.tests && state.tests.environmentId) || null, ...(nodeIds ? { nodeIds } : {}), ...(bail ? { bail } : {}) }), { busy: 'flow-run' });
  if (run && state.board) await showRun(run.id);
  return run;
}
export async function showRun(id) {
  const { board } = state;
  // The address names the run that was asked for, not one from before.
  const { run: named, ...query } = state.route.query;
  if (named && named !== id) replaceQuery(query);
  const run = id ? await api.get(`/test-runs/${id}?steps=1`) : null;
  if (state.board !== board || (board.run && run && board.run.id === run.id && finished(board.run) && !finished(run))) return;
  if (!board.run || !run || board.run.id !== run.id || finished(run)) board.live = new Map();
  board.run = run && { ...run, byNode: Map.groupBy(run.results, (item) => item.nodeId) };
  update();
  await inspect();
}
const refreshRun = throttle(async () => { const { board } = state; if (board && board.run) await showRun(board.run.id); }, 120);
export function onBoardRun(run) {
  const { board } = state;
  if (!board || run.workflowId !== board.id) return;
  if (finished(run) || !(board.runs || []).some((item) => item.id === run.id)) loadBoardRuns().catch(() => {});
  if (board.run && board.run.id === run.id) { refreshRun(); return; }
  // One that was started elsewhere is followed too, unless there is one to watch.
  if (!board.run || finished(board.run)) showRun(run.id).catch(() => {});
}
export function onBoardProgress({ runId, resultId, steps }) {
  const { board } = state;
  if (!board || !board.run || board.run.id !== runId) return;
  const result = board.run.results.find((item) => item.id === resultId);
  if (!result) { refreshRun(); return; }
  if (result.status === 'queued') result.status = 'running';
  let live = board.live.get(result.nodeId);
  if (!live || live.resultId !== resultId) board.live.set(result.nodeId, live = { resultId, steps: new Map() });
  for (const step of steps) if (step.id) live.steps.set(step.id, step.status);
}
// → 'passed', 'failed', 'running', … of a card, or null when the run says nothing of it.
export function statusOf(node) {
  const { run } = state.board;
  const results = run && run.byNode.get(node.id);
  if (!results) return null;
  const all = results.map((item) => item.status);
  return ['running', 'failed', 'queued', 'canceled', 'not_run', 'passed'].find((status) => all.includes(status)) || null;
}
// With rows of data, the one that failed is the one to look at.
export const resultOf = (node) => { const results = (state.board.run && state.board.run.byNode.get(node.id)) || []; return results.find((item) => item.status === 'failed') || results.find((item) => item.status === 'running') || results.at(-1) || null; };
export function stepStatus(node, id) {
  const live = state.board.live.get(node.id);
  if (live && live.steps.has(id)) return live.steps.get(id);
  const result = resultOf(node);
  if (live && result && result.status === 'running') return null;
  const found = result && (result.steps || []).find((step) => step.id === id);
  return found ? (found.excused ? 'excused' : found.status) : null;
}

// ---------------- requests that arrive while one watches ----------------
export function onHit(request) {
  const { hits } = state.board;
  const before = hits.get(request.endpointId);
  hits.set(request.endpointId, { n: (before ? before.n : 0) + 1, request });
}
