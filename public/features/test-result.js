// What a test did: its steps, what was expected and what came, and the traffic.
import { h } from '../core/vdom.js';
import { bytes, duration, number, plural, t } from '../core/i18n.js';
import { copyText, state, toast, update } from '../core/store.js';
import { href } from '../core/data.js';
import { badge, button, code, icon, method, note, openMenu, reasonOf, segmented, status as httpStatus, wrapButton } from '../components/base.js';
import { hasTree, treeView } from '../components/tree.js';
import { STEP_TYPES } from '../core/test-drafts.js';

const LOOK = { passed: ['check', 't-success', 'Passed'], failed: ['x', 't-danger', 'Failed'], skipped: ['minus', 'muted', 'Skipped'], not_run: ['minus', 'muted', 'Not run'], canceled: ['stop', 'muted', 'Stopped'], excused: ['x', 'muted', 'Did not pass, which is allowed here'], running: ['clock', 't-info', 'Running'], queued: ['clock', 'muted', 'Waiting'] };
export const statusText = (value) => t((LOOK[value] || LOOK.not_run)[2]);
// A sign that is also said, because a colour alone says nothing to some.
export function statusSign(value, { size = 16, silent = false } = {}) {
  const [name, tone] = LOOK[value] || LOOK.not_run;
  return h('span', { class: `sign ${tone} ${value === 'running' ? 'busy' : ''}`, title: statusText(value) }, icon(name, { w: size }), !silent && h('span', { class: 'sr-only' }, statusText(value)));
}
export const statusBadge = (value) => badge(statusText(value), { passed: 'success', failed: 'danger', running: 'info' }[value] || '');
export function history(list) {
  if (!list || !list.length) return null;
  const failed = list.filter((item) => item === 'failed').length;
  return h('span', { class: 'history', role: 'img', 'aria-label': failed ? t('{failed} of the last {n} runs failed', { failed, n: list.length }) : plural(list.length, 'The last run passed', 'The last {n} runs passed'), title: t('Latest runs, newest on the right') }, list.map((item, i) => h('i', { key: i, class: item })));
}

// ---------------- when it ran ----------------
const lookOf = (step) => (step.excused ? 'excused' : step.status);
// Its part of the time that `whole` took: bars below each other show what overlapped.
export function timeBar(step, whole, className = 'when') {
  if (!whole || !whole.durationMs || !step || !step.startedAt) return null;
  const from = Math.min(0.97, Math.max(0, (step.startedAt - whole.startedAt) / whole.durationMs));
  return h('span', { class: className, 'aria-hidden': 'true' }, h('i', { class: lookOf(step), style: `left:${(from * 100).toFixed(1)}%;width:${(Math.max(0.03, Math.min(1 - from, (step.durationMs || 0) / whole.durationMs)) * 100).toFixed(1)}%` }));
}
// The lanes of a group, or the rounds of a loop, on one scale. onpick opens a step.
function waterfall(group, onpick) {
  const lines = group.children.flatMap((child, lane) => (child.type === 'group' && child.children ? child.children.map((step, i) => ({ step, lane, first: i === 0 })) : [{ step: child, lane, first: true }])).slice(0, 60);
  return h('ol', { class: 'waterfall' }, lines.map(({ step, first }, i) => {
    const inside = [statusSign(lookOf(step), { size: 14 }), h('span', { class: 'ellipsis' }, step.name), timeBar(step, group, 'track'), h('span', { class: 'took' }, step.durationMs == null ? '' : duration(step.durationMs))];
    return h('li', { key: i, class: first && i ? 'first' : '', title: lookOf(step) !== 'passed' && step.message ? step.message : undefined }, onpick && step.id ? h('button', { type: 'button', class: 'waterfall-row', onclick: () => onpick(step.id) }, inside) : h('div', { class: 'waterfall-row' }, inside));
  }));
}

// ---------------- one step ----------------
// Pick a value of an answer to check it, or to use it later.
function valueMenu(path, event, { onCheck, onSave }, on = 'body') {
  openMenu(event.currentTarget, [
    { label: t('Check this value'), icon: 'check', run: () => onCheck(path, 'equals', on) }, { label: t('Check that it is there'), icon: 'eye', run: () => onCheck(path, 'exists', on) },
    { label: t('Save it in a variable'), icon: 'tag', run: () => onSave(path, on) }, null,
    { label: t('Copy path'), icon: 'copy', run: () => copyText(path, 'path').then(() => toast(t('Copied: {text}', { text: path }))) },
  ]);
}
function message(title, id, { status, method: name, url, headers, body, truncated, timeMs, size, redirects }, actions) {
  const tab = state.busy[`tab-${id}`] || 'body';
  const lines = Object.entries(headers || {});
  const tree = hasTree(body, id);
  const mode = state.busy[`mode-${id}`] || (tree && actions ? 'tree' : 'text');
  const choose = (key) => (value) => { state.busy[`${key}-${id}`] = value; update(); };
  const left = tree && [segmented(t('View'), mode, [['tree', t('Tree')], ['text', t('Text')]], choose('mode')), mode === 'tree' && actions && h('span', { class: 'small muted' }, t('Click a name to check it or save it.'))];
  return h('div', { class: 'stack tight' },
    h('div', { class: 'row wrap' }, h('h4', {}, title), name && method(name), url && h('code', { class: 'small break grow' }, url), status !== undefined && httpStatus(status), timeMs !== undefined && h('span', { class: 'small muted' }, duration(timeMs)), size !== undefined && h('span', { class: 'small muted' }, bytes(size)), redirects && badge(plural(redirects.length, '{n} redirect', '{n} redirects')),
      !url && h('span', { class: 'grow' }), lines.length > 0 && segmented(t('What to show'), tab, [['body', t('Body')], ['headers', t('Headers')]], choose('tab'))),
    tab === 'headers' && lines.length ? h('div', { class: 'card flush' }, h('div', { class: 'kv two' }, lines.map(([key, value]) => h('div', { key }, h('span', { class: 'name' }, actions ? h('button', { type: 'button', class: 'key', title: t('Check or save this value'), onclick: (event) => valueMenu(key, event, actions, 'header') }, key) : key), h('span', {}, String(value))))))
      : body ? h('div', { class: 'stack tight' },
        mode === 'tree' && tree ? treeView(body, id, { left, short: true, ...(actions ? { onpick: (path, event) => valueMenu(path, event, actions), hint: t('Check or save this value') } : {}) }) : code(body, { id, short: true, left }),
        truncated && h('p', { class: 'small muted' }, t('Only the first 64 KB are kept.'))) : h('p', { class: 'small muted' }, t('No body.')));
}
const summaryText = {
  sent: (s) => [[t('Sent'), number(s.sent)], [t('Answered'), number(s.answered)], [t('Average'), duration(s.averageMs)], ['p95', duration(s.p95)], [t('Slowest'), duration(s.maxMs)], [t('Statuses'), Object.entries(s.statuses).map(([key, n]) => `${key}: ${n}`).join(', ')]],
  sends: (s) => [[t('Events'), number(s.events)], [t('Accepted'), number(s.delivered)], [t('Deliveries'), number(s.sends)], [t('Tried again'), number(s.retried)], [t('Bad signatures accepted'), number(s.badSignaturesAccepted)], [t('Slowest'), duration(s.slowestMs)]],
};
function summary(value) {
  const read = value && Object.keys(summaryText).find((key) => key in value);
  return read && h('dl', { class: 'meta' }, summaryText[read](value).map(([name, text]) => h('div', { key: name }, h('dt', {}, name), h('dd', {}, text))));
}
// Each delivery of a repeated event, with what the app answered.
function deliveries(attempts, id) {
  const key = `all-${id}`;
  const shown = state.busy[key] ? attempts : attempts.slice(0, 8);
  const marked = attempts.some((item) => item.badSignature || item.duplicate || item.attempt > 1);
  return h('div', { class: 'stack tight' }, h('div', { class: 'scroll-x' }, h('table', { class: 'data' }, h('thead', {}, h('tr', {}, [t('Delivery'), t('Event'), marked && t('Kind'), t('Answer'), t('Time')].filter(Boolean).map((label) => h('th', { key: label, scope: 'col' }, label)))),
    h('tbody', {}, shown.map((item) => h('tr', { key: item.order }, h('td', {}, number(item.order)), h('td', {}, item.badSignature ? '—' : number(item.event)), marked && h('td', {}, item.badSignature ? badge(t('Wrong signature'), 'warning') : item.attempt > 1 ? badge(t('Tried again'), 'info') : item.duplicate ? badge(t('Repeated'), 'purple') : h('span', { class: 'muted' }, t('First'))), h('td', {}, item.status ? httpStatus(item.status) : h('span', { class: 't-danger break' }, reasonOf(item.error))), h('td', {}, duration(item.durationMs))))))),
  attempts.length > shown.length && h('div', {}, button(t('Show all {n}', { n: number(attempts.length) }), () => { state.busy[key] = true; update(); }, { small: true })));
}
export const gotText = (check) => (check.actual === null || check.actual === undefined ? t('Got nothing') : t('Got {value}', { value: typeof check.actual === 'string' ? `“${check.actual}”` : JSON.stringify(check.actual) }));
function checksView(checks) {
  return h('ul', { class: 'checks' }, checks.map((check, i) => h('li', { key: i, class: check.passed ? '' : 'bad' }, statusSign(check.passed ? 'passed' : 'failed', { size: 14 }), h('span', { class: 'grow break' }, check.label,
    !check.passed && h('span', { class: 'got' }, gotText(check), ['matches', 'schema'].includes(check.op) && h('span', { class: 'break' }, ` — ${check.message}`))))));
}
// Is there anything to show about a step besides its name?
const hasMore = (step) => !!(step.checks || step.request || step.response || step.messages || step.summary || step.saved || step.near || (step.message && step.status === 'failed'));
export function stepDetail(step, id, actions) {
  if (!hasMore(step) && !step.message && !step.children) return h('p', { class: 'small muted' }, step.name);
  const failing = (step.checks || []).some((check) => !check.passed);
  const links = (step.requestIds || []).slice(0, 5);
  return h('div', { class: 'stack' },
    // Of a group the step that failed says why, unless it is the number of them that is wrong.
    step.message && !failing && !(step.children || []).some((child) => child.status === 'failed' && !child.excused) && note(step.status === 'failed' && !step.excused ? 'danger' : '', h('span', { class: 'break' }, step.message)),
    step.checks && step.checks.length > 0 && checksView(step.checks),
    step.hint && note('warning', h('span', { class: 'break' }, step.hint)),
    step.near && step.near.length > 0 && note('', h('div', { class: 'stack tight' }, h('strong', {}, t('Closest calls')), step.near.map((item, i) => h('div', { key: i, class: 'small' }, h('code', {}, item.request), ` — ${item.differences.join('; ')}`)))),
    summary(step.summary),
    actions && step.children && step.children.length > 0 && waterfall(step, actions.onStep),
    step.attempts && step.attempts.length > 1 && deliveries(step.attempts, id),
    step.saved && Object.keys(step.saved).length > 0 && h('div', { class: 'row wrap small' }, h('span', { class: 'muted' }, t('Saved')), Object.entries(step.saved).map(([name, value]) => h('code', { key: name, class: 'badge' }, `${name} = ${typeof value === 'object' ? JSON.stringify(value).slice(0, 80) : String(value).slice(0, 80)}`))),
    step.messages && step.messages.length > 0 && h('div', { class: 'stack tight' }, h('div', { class: 'row' }, h('h4', { class: 'grow' }, t('Messages')), wrapButton()), step.messages.map((item, i) => h('div', { key: i, class: `message ${item.from === 'test' ? 'out' : 'in'}` }, h('strong', {}, item.from === 'test' ? t('Sent') : t('Received')), h('pre', { tabindex: '0' }, item.text)))),
    step.response && message(t('Answer'), `${id}-res`, step.response, actions),
    step.request && message(step.type === 'expect' ? t('Last call that matched') : t('Request'), `${id}-req`, step.request, step.type === 'expect' ? actions : null),
    links.length > 0 && step.endpointId && h('p', { class: 'small' }, links.map((request, i) => h('a', { key: request, class: 'link', style: 'margin-right:10px', href: href('request', { id: step.endpointId, request }) }, links.length === 1 ? t('Open the captured request') : t('Captured request {n}', { n: i + 1 })))),
    step.shortened && h('p', { class: 'small muted' }, t('Requests and answers were left out because this result is very large.')));
}

// ---------------- all of it ----------------
const signOf = (step) => (step.type !== 'group' || (step.children || []).some((child) => child.type === 'round') ? STEP_TYPES[step.type].icon : step.parallel ? 'together' : 'inorder');
function stepRow(step, id, whole) {
  const key = `open-${id}`;
  const parent = !!step.children;
  const isOpen = state.busy[key] ?? (parent ? step.status === 'failed' || step.type !== 'round' : step.status === 'failed' && !step.excused);
  const more = parent || hasMore(step);
  const head = [statusSign(lookOf(step)), h('span', { class: 'grow break' }, step.name, step.status === 'skipped' && step.message && h('span', { class: 'small muted' }, ` — ${step.message}`), step.status === 'failed' && !isOpen && step.message && h('span', { class: `small ${step.excused ? 'muted' : 't-danger'}` }, ` — ${step.message}`)), step.tries > 1 && badge(t('{n} tries', { n: step.tries })), timeBar(step, whole, 'track'), h('span', { class: 'took' }, step.durationMs == null ? '' : duration(step.durationMs))];
  return h('li', { key: id }, more ? h('button', { type: 'button', class: 'result-row', 'aria-expanded': String(!!isOpen), onclick: () => { state.busy[key] = !isOpen; update(); } }, icon(isOpen ? 'down' : 'chevRight', { w: 14 }), step.type !== 'round' && STEP_TYPES[step.type] && h('span', { class: 'sign muted' }, icon(signOf(step), { w: 15 })), head) : h('div', { class: 'result-row' }, h('span', { style: 'width:14px' }), STEP_TYPES[step.type] && h('span', { class: 'sign muted' }, icon(signOf(step), { w: 15 })), head),
    isOpen && more && h('div', { class: 'result-body' }, !parent || step.summary || step.checks ? stepDetail(step, id) : null, parent && h('ol', { class: 'results' }, step.children.map((child, i) => stepRow(child, `${id}.${i}`, whole)))));
}
export function resultView(result) {
  if (!result) return null;
  const all = [...(result.steps || []), ...(result.cleanup || [])].filter((step) => step.startedAt);
  const whole = all.length > 1 || (all[0] && all[0].children) ? { startedAt: all[0].startedAt, durationMs: Math.max(1, ...all.map((step) => step.startedAt + step.durationMs)) - all[0].startedAt } : null;
  return h('div', { class: 'stack' },
    result.message && result.status !== 'passed' && !(result.steps && result.steps.length === 1 && !(result.cleanup || []).length) && note(result.status === 'failed' ? 'danger' : '', h('span', { class: 'break' }, result.message)),
    result.flaky && note('warning', t('It failed first and passed when it was tried again. Something is unstable: the app, or the test.')),
    result.steps && result.steps.length > 0 && h('ol', { class: 'results card flush' }, result.steps.map((step, i) => stepRow(step, `${result.id}-s${i}`, whole))),
    result.cleanup && result.cleanup.length > 0 && [h('h3', {}, t('Clean-up')), h('ol', { class: 'results card flush' }, result.cleanup.map((step, i) => stepRow(step, `${result.id}-c${i}`, whole)))]);
}
