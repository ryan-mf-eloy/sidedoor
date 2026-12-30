// The steps of a test as a picture: cards on a line, side by side where they run at the
// same time, in a frame where they repeat. Cards are carried to their place: above and
// below a card is before and after it, at its sides is together with it. The same places
// can be clicked after “Move…”, for those who do not drag.
import { h } from '../core/vdom.js';
import { duration, plural, t } from '../core/i18n.js';
import { edit, state, update, updateNow } from '../core/store.js';
import { replaceQuery } from '../core/data.js';
import { carry } from '../core/carry.js';
import { environmentOf, stepOutcome } from '../core/tests.js';
import { ADDABLE, STEP_TYPES, at, findStep, freshStep, stepTitle, walkSteps } from '../core/test-drafts.js';
import { appendStep, clashes, isLane, isTogether, moveTo, nudge, placeStep, putStep, sendTo } from '../core/step-tree.js';
import { badge, button, icon, method, openMenu } from '../components/base.js';
import { statusSign, timeBar } from './test-result.js';

// Below the list on a small screen, so it is brought into view.
export const choose = (id) => { state.busy.moving = null; replaceQuery({ ...state.route.query, step: id }); update(); if (window.innerWidth <= 900 && state.route.name === 'test') requestAnimationFrame(() => requestAnimationFrame(() => { const panel = document.getElementById('step-panel'); if (panel) panel.scrollIntoView({ block: 'start' }); })); };
export const iconOf = (step) => (isTogether(step) ? 'together' : step.type === 'group' && step.repeat === 'once' ? 'inorder' : STEP_TYPES[step.type].icon);
export const kindOf = (step) => (isTogether(step) ? t('At the same time') : step.type === 'group' && step.repeat === 'once' ? t('In order') : t(STEP_TYPES[step.type].label));

const cardOf = (id) => document.getElementById(`step-${id}`);
// Moves what scrolls around the card, and not the page, until all of it can be seen.
export function reveal(id) {
  const el = cardOf(id);
  for (let box = el && el.parentElement; box && box.id !== 'main'; box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) continue;
    if (!/auto|scroll/.test(getComputedStyle(box).overflow)) continue;
    const [inner, outer] = [el.getBoundingClientRect(), box.getBoundingClientRect()];
    const by = (from, to, start, end) => (from < start ? from - start : to > end ? Math.min(to - end, from - start) : 0);
    box.scrollLeft += by(inner.left - 8, inner.right + 8, outer.left, outer.right);
    // The box may reach below the window, where the bar with “Save changes” stands.
    box.scrollTop += by(inner.top - 8, inner.bottom + 8, Math.max(outer.top, 0), Math.min(outer.bottom, innerHeight - 90));
  }
}
// What had the focus may be gone with what was done: then the card of the step has it.
export const keepFocus = (id) => requestAnimationFrame(() => requestAnimationFrame(() => { const el = cardOf(id) || document.querySelector('.step-more button'); if (el && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true }); }));

// ---------------- adding ----------------
// put(draft, step) says where the new one goes. The first of two is the one to fill in.
export function addStep(anchor, entry, put) {
  openMenu(anchor, Object.entries(ADDABLE).map(([type, { label, hint, icon: name }]) => ({
    label: t(label), hint: t(hint), icon: name,
    run: () => { const step = freshStep(type); edit(entry, (draft) => { put(draft, step); }); const { id } = type === 'together' ? step.steps[0] : step; choose(id); keepFocus(id); },
  })), { tiles: true });
}
// A place where a new step can go, or the one that is being moved.
function plus(label, { entry, moving }, put, { className, text = null, beside = false, ...props }) {
  if (moving) { const here = beside ? t('Run it at the same time') : t('Put it here'); return h('button', { type: 'button', class: `${className} goes-here`, 'aria-label': here, title: here, onclick: () => settle(entry, moving, put) }, icon(beside ? 'together' : 'down', { w: 13 }), text && here); }
  return h('button', { type: 'button', class: className, 'aria-label': text ? undefined : label, title: text ? undefined : label, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (event) => addStep(event.currentTarget, entry, put), ...props }, icon('plus', { w: 13 }), text);
}

// ---------------- moving ----------------
const back = (id) => { state.busy.moving = null; updateNow(); const el = cardOf(id); if (el) { el.focus({ preventScroll: true }); reveal(id); } };
function settle(entry, id, put) { edit(entry, (draft) => { moveTo(draft, id, put); }); back(id); }
// Every place it can go to shows itself; the first one after it has the focus.
export function startMove(id) {
  state.busy.moving = id;
  updateNow();
  // Beside the canvas a step takes the place of the list it is in.
  if (!cardOf(id)) { replaceQuery({ ...state.route.query, step: undefined }); updateNow(); }
  const card = cardOf(id);
  if (!card) return;
  if (window.innerWidth <= 900) card.scrollIntoView({ block: 'center' }); else reveal(id);
  const places = [...document.querySelectorAll('.goes-here')];
  const next = places.find((el) => card.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) || places[0];
  if (next) next.focus({ preventScroll: true });
}
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && state.busy.moving && !state.dialogs.length) { event.preventDefault(); back(state.busy.moving); } });
// Where a step can go is written on the page: `on` a card, `before` one, `below` the only
// one of a lane, or at the end of a `list`.
const land = (kind, value) => ({ 'data-land': `${kind} ${value}` });
const readLand = (el) => { const [kind, ...rest] = el.dataset.land.split(' '); return { kind, value: rest.join(' ') }; };
function sideOf(place, clientX, clientY) {
  const { kind, value } = readLand(place);
  if (kind !== 'on') return 'into';
  const box = place.getBoundingClientRect();
  const x = (clientX - box.left) / box.width;
  if (x < 0.22) return 'left';
  if (x > 0.78) return 'right';
  // Below the head of a group is inside it.
  return clientY < box.top + box.height / 2 ? 'before' : 'group' in cardOf(value).dataset ? 'into' : 'after';
}
function drop(entry, id, place, side) {
  const { kind, value } = readLand(place);
  edit(entry, (draft) => {
    if (kind === 'list') sendTo(draft, id, value);
    else if (side === 'into' && kind === 'on') sendTo(draft, id, `${findStep(draft, value).path}.steps`, 0);
    else placeStep(draft, id, value, kind === 'below' ? 'after' : kind === 'before' ? 'before' : side);
  });
}
const movable = (entry, step) => ({
  ...land('on', step.id),
  onpointerdown: (event) => { if (!event.target.closest('.step-beside')) carry(event, { label: stepTitle(step), picture: event.currentTarget.querySelector('.step-icon svg'), root: event.currentTarget.closest('li'), sideOf, drop: (place, side) => drop(entry, step.id, place, side) }); },
});

// ---------------- a card ----------------
// What it does besides, as signs with a number: the words come when they are asked for.
const seconds = (ms) => `${ms / 1000} s`;
function facts(step) {
  const names = step.save.map((item) => item.name.trim()).filter(Boolean);
  const count = { exactly: [`${step.number}×`, step.number === 1 ? t('exactly once') : t('exactly {n} times', { n: step.number })], atMost: [`≤ ${step.number}×`, t('at most {n} times', { n: step.number })], atLeast: step.number > 1 ? [`≥ ${step.number}×`, t('at least {n} times', { n: step.number })] : null, between: [`${step.number}–${step.most}×`, t('{n} to {most} times', { n: step.number, most: step.most })] }[step.count];
  return [
    step.type === 'expect' && count && ['inbox', ...count],
    step.type === 'request' && step.times > 1 && ['loop', `${step.times}×`, step.concurrency > 1 ? t('sent {n} times, {many} at once', { n: step.times, many: step.concurrency }) : t('sent {n} times', { n: step.times })],
    // A title that was given says nothing about the rounds.
    step.type === 'group' && step.name.trim() && step.repeat === 'times' && ['loop', `${step.times}×`, t('{n} times', { n: step.times })],
    step.type === 'group' && step.name.trim() && step.repeat === 'each' && ['rows', step.each, t('once for each of {list}', { list: step.each })],
    step.parallel && step.repeat !== 'once' && ['together', '', t('all rounds at the same time')],
    step.parallel && step.passes !== 'all' && ['target', step.passes === 'any' ? t('any') : isTogether(step) ? t('{n} of {all}', { n: step.passes, all: step.steps.length }) : String(step.passes), step.passes === 'any' ? t('one that passes is enough') : t('exactly {n} must pass', { n: step.passes })],
    step.parallel && step.until !== 'all' && ['flag', step.until === 'first' ? t('first') : t('failure'), step.until === 'first' ? t('ends when the first is done') : t('ends when one fails')],
    step.parallel && step.concurrency && ['layers', `≤ ${step.concurrency}`, t('at most {n} at once', { n: step.concurrency })],
    step.parallel && step.staggerMs > 0 && ['clock', `+${seconds(step.staggerMs)}`, t('each {n} s after the one before', { n: step.staggerMs / 1000 })],
    step.delayMs > 0 && ['clock', seconds(step.delayMs), t('waits {n} s first', { n: step.delayMs / 1000 })],
    step.when && ['branch', '', t('only under a condition')], step.retry && ['replay', seconds(step.retry.withinMs), t('tries again for {n} s', { n: step.retry.withinMs / 1000 })], step.continueOnFailure && ['skip', '', t('the test goes on when it fails')],
    step.checks.length > 0 && ['checks', String(step.checks.length), plural(step.checks.length, '{n} check', '{n} checks')], names.length > 0 && ['tag', names.join(', '), t('saves {names}', { names: names.join(', ') })],
  ].filter(Boolean);
}
const factRow = (step) => { const list = facts(step); return list.length > 0 && h('span', { class: 'facts' }, list.map(([name, text, title]) => h('span', { key: title, class: 'fact', title }, icon(name, { w: 12 }), h('span', { class: 'ellipsis', 'aria-hidden': 'true' }, text), h('span', { class: 'sr-only' }, `${title},`)))); };
const automatic = (step) => stepTitle({ ...step, name: '' });
const title = (step, text = stepTitle(step)) => (step.type === 'request' && text.startsWith(`${step.method} `) ? [method(step.method), ` ${text.slice(step.method.length + 1)}`] : text);
function keys(event, step, entry) {
  const key = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[event.key];
  if (!key) return;
  event.preventDefault();
  const focus = (id, click) => { const el = cardOf(id); if (el) { el.focus(); if (click) el.click(); reveal(id); } };
  // Drawn at once: a card that moves loses the focus, and the next key may be on its way.
  if (event.altKey) { edit(entry, (draft) => { nudge(draft, step.id, key); }); updateNow(); focus(step.id); return; }
  const lane = event.currentTarget.closest('.lane');
  if (key === 'left' || key === 'right') { const next = lane && (key === 'left' ? lane.previousElementSibling : lane.nextElementSibling); const to = next && next.querySelector('.step-row'); if (to) focus(to.id.slice(5), true); return; }
  const all = [...document.querySelectorAll('.step-row')];
  const to = all[all.indexOf(event.currentTarget) + (key === 'up' ? -1 : 1)];
  if (to) focus(to.id.slice(5), true);
}
function row(item, ctx, { pill = false } = {}) {
  const { step, path } = item;
  const { entry, chosen, clash } = ctx;
  const outcome = stepOutcome(step.id);
  const wrong = Object.keys(entry.errors).some((key) => key.startsWith(`${path}.`) && !key.startsWith(`${path}.steps.`));
  const named = !!step.name.trim() && step.type !== 'group';
  const early = clash.get(step.id);
  return h('button', {
    type: 'button', id: `step-${step.id}`, 'data-group': step.type === 'group' ? 'yes' : undefined, class: `step-row ${pill ? 'pill' : ''} ${step.enabled ? '' : 'off'} ${outcome && !outcome.excused ? outcome.status : ''}`, 'aria-current': chosen === step.id ? 'true' : undefined, onclick: () => choose(step.id), onkeydown: (event) => keys(event, step, entry),
  }, h('span', { class: 'sign step-icon' }, icon(iconOf(step), { w: pill ? 14 : 16 })),
  h('span', { class: 'grow step-words' }, h('span', { class: 'step-name' }, title(step)), named && h('span', { class: 'step-what ellipsis' }, title(step, automatic(step))), factRow(step)),
  early && h('span', { class: 'sign t-warning', title: t('Uses {name}, which “{step}” saves at the same time', { name: `{{${early.name}}}`, step: early.by ? stepTitle(early.by) : '' }) }, icon('warning', { w: 15 }), h('span', { class: 'sr-only' }, t('Uses {name}, which another step saves at the same time', { name: early.name }))),
  wrong && badge(t('Fix'), 'danger'), !step.enabled ? badge(t('Off')) : outcome && [outcome.durationMs != null && !pill && h('span', { class: 'took' }, duration(outcome.durationMs)), statusSign(outcome.excused ? 'excused' : outcome.status)]);
}
function card(item, ctx, block) {
  const { step } = item;
  const { entry, chosen } = ctx;
  // A bar only for what ran in this block, and not for what was carried into it since.
  return h('div', { class: 'step-card', ...movable(entry, step) }, row(item, ctx),
    plus(t('Add a step at the same time'), ctx, (draft, fresh) => putStep(draft, fresh, step.id, 'right'), { className: 'step-beside', beside: true, tabindex: chosen === step.id ? undefined : '-1' }), block && block.ran.has(step.id) && timeBar(stepOutcome(step.id), block));
}

// ---------------- the picture ----------------
const itemsOf = (draft, list) => { const steps = at(draft, list); return steps.map((step, index) => ({ step, path: `${list}.${index}`, list, index, total: steps.length })); };
function column(list, ctx, block = null) {
  const items = itemsOf(ctx.entry.value, list);
  // Where it stands already is no place to go to.
  const idle = (item) => ctx.moving && [item, items[item.index - 1]].some((one) => one && one.step.id === ctx.moving);
  return h('ol', { class: 'flow-steps' }, items.map((item) => h('li', { key: item.step.id, class: ctx.moving === item.step.id ? 'lifted' : undefined },
    (item.index > 0 || (ctx.moving && !idle(item))) && h('div', { class: `gap ${item.index ? '' : 'first'}`, ...land('before', item.step.id) }, !idle(item) && plus(t('Add a step here'), ctx, (draft, step) => putStep(draft, step, item.step.id, 'before'), { className: 'step-insert', tabindex: '-1' })),
    piece(item, ctx, block))));
}
const still = (ctx) => ({ ...ctx, moving: null });
function piece(item, given, block) {
  const { step, path } = item;
  const ctx = given.moving === step.id ? still(given) : given;
  if (isTogether(step)) return together(item, ctx);
  if (step.type !== 'group') return card(item, ctx, block);
  return h('div', { class: 'loop' }, h('div', { class: 'step-card', ...movable(ctx.entry, step) }, row(item, ctx)), h('div', { class: 'loop-body' }, step.steps.length > 0 && [column(`${path}.steps`, ctx), h('div', { class: 'gap', ...land('list', `${path}.steps`) })], tail(ctx, `${path}.steps`, t('Add step inside'))));
}
const tail = (ctx, list, label) => plus(label, ctx, (draft, step) => appendStep(draft, step, list), { className: 'step-insert end', ...land('list', list) });
function together(item, ctx) {
  const { step, path } = item;
  const { entry } = ctx;
  const outcome = stepOutcome(step.id);
  const all = (result) => (result.children || []).flatMap((child) => [child.id, ...all(child)]);
  const block = outcome && outcome.durationMs ? { ...outcome, ran: new Set(all(outcome)) } : null;
  const lane = (draft, fresh) => appendStep(draft, fresh, `${findStep(draft, step.id).path}.steps`);
  return h('div', { class: 'fork' },
    h('div', { class: 'fork-head' }, h('div', { class: 'step-card', ...movable(entry, step) }, row(item, ctx, { pill: true })), plus(t('Add another lane'), ctx, lane, { className: 'step-insert lane-add', beside: true, ...land('list', `${path}.steps`) })),
    h('ol', { class: 'lanes', tabindex: '-1' }, itemsOf(entry.value, `${path}.steps`).map((own) => {
      const several = isLane(own.step);
      return h('li', { key: own.step.id, class: `lane ${ctx.moving === own.step.id ? 'lifted' : ''}` }, h('i', { class: 'line in' }), several ? column(`${own.path}.steps`, ctx, block) : piece(own, ctx, block),
        // Dropped or added below one step, that lane has two from then on.
        ctx.moving !== own.step.id && plus(t('Add a step below'), ctx, (draft, fresh) => (several ? appendStep(draft, fresh, `${own.path}.steps`) : putStep(draft, fresh, own.step.id, 'after')), { className: 'step-insert below', tabindex: '-1', ...(several ? land('list', `${own.path}.steps`) : land('below', own.step.id)) }), h('i', { class: 'line out' }));
    })));
}
export function stepFlow(entry, name, chosen, { add = null } = {}) {
  const environment = environmentOf();
  const { value } = entry;
  const known = [...value.variables, ...(environment ? environment.variables : [])].map((item) => item.name.trim());
  const moved = state.busy.moving && findStep(value, state.busy.moving);
  const ctx = { entry, chosen: chosen ? chosen.step.id : null, clash: clashes(value, known), moving: moved ? moved.step.id : null };
  return h('div', { class: `step-list ${moved ? 'placing' : ''}` },
    moved && name === 'steps' && h('div', { class: 'row placing-bar', role: 'status' }, icon('move', { w: 15 }), h('span', { class: 'grow break' }, t('Where should “{step}” go?', { step: stepTitle(moved.step) })), button(t('Cancel'), () => back(moved.step.id), { small: true })),
    value[name].length > 0 && column(name, ctx), add && [value[name].length > 0 && h('div', { class: 'gap', ...land('list', name) }), plus(add, ctx, (draft, step) => appendStep(draft, step, name), { className: 'btn step-add', text: add, ...land('list', name) })]);
}
export const anyFailed = (draft) => { const failed = [...walkSteps(draft)].filter(({ step }) => { const found = stepOutcome(step.id); return found && found.status === 'failed' && !found.excused; }); return failed.find((item) => !failed.some((other) => other.path.startsWith(`${item.path}.`))) || null; };
