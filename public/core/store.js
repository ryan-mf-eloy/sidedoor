// Shared state and the pieces every feature uses to change it.
import * as api from './api.js';
import { t } from './i18n.js';
import { closePopup } from './popup.js';

export const state = {
  ready: false, signIn: null, bootError: null, connection: 'connecting',
  route: { name: 'dashboard', params: {}, query: {}, workspace: null },
  workspaces: [], workspace: null, sidebarCollapsed: false, menuOpen: false,
  counts: {}, baseUrls: {}, funnel: {}, templates: {}, retention: {},
  endpoints: [], projects: [], activity: [], overview: null, overviewPeriod: '24h', listSearch: '', protocolFilter: 'all',
  endpoint: null, missing: false,
  feed: emptyFeed(), request: null, requestTab: 'body', compare: null, selection: [], replay: null,
  runs: [], run: null, sessions: [], session: null, scripts: [], fixtures: [], schema: null,
  access: null, agents: null, agentOptions: null, approvals: [], audit: [], storage: null, wizard: null,
  forms: {}, hidden: new Set(), dialogs: [], toasts: [], copied: null, busy: {}, conflict: null, captureError: null, savedFilters: null, packs: null,
  workflows: null, links: null, workflow: null, board: null, boardMode: null,
  tests: null, testSearch: '', testFilter: 'all', test: null, testView: null, testRuns: null, testRun: null, testResult: null,
};

export function emptyFeed() {
  return { endpointId: null, items: [], total: 0, cursor: null, loading: false, error: null, paused: false, fresh: 0, filters: { search: '', method: '', status: '', outcome: '' }, preview: null, previewId: null };
}

let paint = () => {};
let scheduled = false;
export function onUpdate(fn) { paint = fn; }

// Any number of changes in one frame are drawn once.
export function update() {
  if (scheduled) return;
  scheduled = true;
  const run = () => { if (!scheduled) return; scheduled = false; paint(); };
  requestAnimationFrame(run);
  setTimeout(run, 100); // hidden tabs get no animation frames
}
// For what must take the keyboard at once: a dialog, a menu.
export function updateNow() { scheduled = false; paint(); }
export function settle() { if (scheduled) updateNow(); }
export function set(patch) { Object.assign(state, patch); update(); }

// ---------------- messages ----------------
let nextId = 1;
export function toast(text, { kind = 'info', action = null, ms = 5000 } = {}) {
  const item = { id: nextId++, text, kind, action };
  // The same words again replace the ones that are still there.
  state.toasts = [...state.toasts.filter((other) => other.text !== text || other.action).slice(-3), item];
  item.timer = setTimeout(() => dismissToast(item.id), kind === 'error' ? 12_000 : ms);
  update();
  return item.id;
}
export function dismissToast(id) { state.toasts = state.toasts.filter((item) => item.id !== id); update(); }

export function describe(error) {
  if (error && error.code === 'offline') return t('No connection to Sidegate. Nothing was changed.');
  const [field] = Object.entries(error && error.fields || {});
  return field ? `${field[0]}: ${t(field[1])}` : t(error && error.message || 'Something went wrong');
}

// Every write goes through here: a failure is always visible and can be retried.
// Returns undefined after a failure. `quiet` leaves reporting to the caller.
export async function mutate(work, { done = null, busy = null, quiet = false } = {}) {
  if (busy) { if (state.busy[busy]) return undefined; state.busy[busy] = true; update(); }
  try {
    const result = await work();
    if (done) toast(done, { kind: 'success' });
    return result === undefined || result === null ? true : result;
  } catch (error) {
    if (quiet) throw error;
    if (error.code !== 'unauthenticated') {
      toast(describe(error), { kind: 'error', action: error.code === 'offline' ? { label: t('Try again'), run: () => mutate(work, { done, busy }) } : null });
    }
    return undefined;
  } finally { if (busy) { delete state.busy[busy]; update(); } }
}

// ---------------- dialogs ----------------
// A dialog is { render(close), dirty?() }. They stack.
export function openDialog(dialog) { state.dialogs = [...state.dialogs, { id: nextId++, ...dialog }]; closePopup(); updateNow(); }
export function closeDialog(id) { state.dialogs = state.dialogs.filter((item) => item.id !== id); update(); }

// ---------------- forms ----------------
// A form keeps its own copy of what it edits. New server data replaces the copy
// only while the user has not touched it; otherwise it is flagged as a conflict.
const plain = (value) => JSON.stringify(value);
export function form(key, source) {
  let entry = state.forms[key];
  const incoming = plain(source);
  if (!entry) return (state.forms[key] = { value: JSON.parse(incoming), base: incoming, seen: incoming, errors: {}, saving: false, savedAt: null, theirs: null });
  // Only a source that changed is news: after a save it can lag behind for a while.
  if (entry.seen !== incoming && !entry.saving) {
    entry.seen = incoming;
    if (incoming === entry.base) entry.theirs = null;
    else if (isDirty(entry)) entry.theirs = incoming;
    else Object.assign(entry, { value: JSON.parse(incoming), base: incoming, theirs: null });
  }
  return entry;
}
export function isDirty(entry) { return !!entry && plain(entry.value) !== entry.base; }
export function edit(entry, change) { change(entry.value); entry.errors = {}; entry.failed = null; update(); }
export function discard(entry) { const source = entry.theirs || entry.base; Object.assign(entry, { value: JSON.parse(source), base: source, theirs: null, errors: {}, failed: null }); if (entry.discarded) entry.discarded(); update(); }
export function keepMine(entry) { entry.base = entry.theirs; entry.theirs = null; update(); }
export function forgetForms(prefix) { for (const key of Object.keys(state.forms)) if (key.startsWith(prefix)) delete state.forms[key]; }
export function anyDirty() { return Object.values(state.forms).some(isDirty); }

// save(value) sends it and returns the fresh source, or undefined to keep value.
export async function submit(entry, save) {
  if (entry.saving) return false;
  Object.assign(entry, { saving: true, errors: {}, failed: null });
  update();
  const sent = plain(entry.value);
  try {
    const fresh = await save(JSON.parse(sent));
    const untouched = plain(entry.value) === sent;
    const base = fresh === undefined ? sent : plain(fresh);
    Object.assign(entry, { base, theirs: null, savedAt: Date.now() });
    if (untouched) entry.value = JSON.parse(base);
    return true;
  } catch (error) {
    entry.errors = error.fields || {};
    entry.failed = describe(error);
    return false;
  } finally { entry.saving = false; update(); }
}

// ---------------- undo ----------------
// Small items disappear at once and are deleted when the offer to undo ends.
const pendingDeletes = new Map();
export function removeWithUndo(id, path, label, after = () => {}) {
  state.hidden.add(id);
  const finish = async (options) => {
    if (!pendingDeletes.delete(id)) return;
    try { await api.del(path, options); }
    catch (error) { if (error.status !== 404) toast(describe(error), { kind: 'error' }); }
    await after();
    state.hidden.delete(id);
    update();
  };
  const timer = setTimeout(finish, 8000);
  pendingDeletes.set(id, () => { clearTimeout(timer); return finish({ keepalive: true }); });
  const message = toast(label, { ms: 8000, action: { label: t('Undo'), run: () => { clearTimeout(timer); pendingDeletes.delete(id); state.hidden.delete(id); dismissToast(message); } } });
}
export function flushDeletes() { return Promise.all([...pendingDeletes.values()].map((finish) => finish())); }
export const visible = (items) => (items || []).filter((item) => !state.hidden.has(item.id));

// ---------------- clipboard ----------------
let copiedTimer;
export async function copyText(text, id) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const area = document.createElement('textarea');
    area.value = text;
    (document.querySelector('dialog[open]') || document.body).append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  state.copied = id;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => set({ copied: null }), 1600);
  update();
}

// Runs at most once per interval, always ending with the latest state.
export function throttle(work, ms) {
  let timer = null, again = false, running = false;
  const run = async () => {
    timer = null; again = false; running = true;
    try { await work(); } catch { /* the connection state already shows it */ }
    running = false;
    if (again) timer = setTimeout(run, ms);
  };
  return () => { if (running || timer) { again = true; if (!running && !timer) timer = setTimeout(run, ms); } else timer = setTimeout(run, 60); };
}
