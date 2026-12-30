// The steps of a test as a picture: cards on a line, side by side where they run at the
// same time, in a frame where they repeat. Cards are carried to their place: above and
// below a card is before and after it, at its sides is together with it.
import { h } from '../core/vdom.js';
import { duration, plural, t } from '../core/i18n.js';
import { edit, state, update, updateNow } from '../core/store.js';
import { replaceQuery } from '../core/data.js';
import { carry } from '../core/carry.js';
import { environmentOf, stepOutcome } from '../core/tests.js';
import { ADDABLE, STEP_TYPES, at, findStep, freshStep, stepTitle, walkSteps } from '../core/test-drafts.js';
import { appendStep, clashes, isLane, isTogether, nudge, placeStep, putStep, sendTo } from '../core/step-tree.js';
import { badge, icon, method, openMenu } from '../components/base.js';
import { statusSign, timeBar } from './test-result.js';

// Below the list on a small screen, so it is brought into view.
export const choose = (id) => { replaceQuery({ ...state.route.query, step: id }); update(); if (window.innerWidth <= 900 && state.route.name === 'test') requestAnimationFrame(() => requestAnimationFrame(() => { const panel = document.getElementById('step-panel'); if (panel) panel.scrollIntoView({ block: 'start' }); })); };
export const iconOf = (step) => (isTogether(step) ? 'together' : step.type === 'group' && step.repeat === 'once' ? 'inorder' : STEP_TYPES[step.type].icon);
export const kindOf = (step) => (isTogether(step) ? t('At the same time') : step.type === 'group' && step.repeat === 'once' ? t('In order') : t(STEP_TYPES[step.type].label));

// ---------------- adding ----------------
// put(draft, step) says where the new one goes. The first of two is the one to fill in.
export function addStep(anchor, entry, put) {
  openMenu(anchor, Object.entries(ADDABLE).map(([type, { label, hint, icon: name }]) => ({
    label: t(label), hint: t(hint), icon: name,
    run: () => { const step = freshStep(type); edit(entry, (draft) => { put(draft, step); }); choose(type === 'together' ? step.steps[0].id : step.id); },
  })), { tiles: true });
}
const plus = (label, entry, put, { className, text = null, ...props }) => h('button', { type: 'button', class: className, 'aria-label': text ? undefined : label, title: text ? undefined : label, 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: (event) => addStep(event.currentTarget, entry, put), ...props }, icon('plus', { w: 13 }), text);
export const addButton = (entry, list, text) => plus(text, entry, (draft, step) => appendStep(draft, step, list), { className: 'btn step-add', text, ...land('list', list) });

// ---------------- moving ----------------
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
  return clientY < box.top + box.height / 2 ? 'before' : document.getElementById(`step-${value}`).dataset.group ? 'into' : 'after';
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
    step.parallel && step.repeat !== 'once' && ['together', '', t('all rounds at the same time')],
    step.parallel && step.passes !== 'all' && ['check', step.passes === 'any' ? '≥ 1' : `= ${step.passes}`, step.passes === 'any' ? t('one that passes is enough') : t('exactly {n} must pass', { n: step.passes })],
    step.parallel && step.until !== 'all' && ['stop', step.until === 'first' ? t('first') : t('failure'), step.until === 'first' ? t('ends when the first is done') : t('ends when one fails')],
    step.parallel && step.concurrency && ['layers', `≤ ${step.concurrency}`, t('at most {n} at once', { n: step.concurrency })],
    step.parallel && step.staggerMs > 0 && ['clock', `+${seconds(step.staggerMs)}`, t('each {n} s after the one before', { n: step.staggerMs / 1000 })],
    step.delayMs > 0 && ['clock', seconds(step.delayMs), t('waits {n} s first', { n: step.delayMs / 1000 })],
    step.when && ['branch', '', t('only under a condition')], step.retry && ['replay', seconds(step.retry.withinMs), t('tries again for {n} s', { n: step.retry.withinMs / 1000 })], step.continueOnFailure && ['skip', '', t('the test goes on when it fails')],
    step.checks.length > 0 && ['check', String(step.checks.length), plural(step.checks.length, '{n} check', '{n} checks')], names.length > 0 && ['tag', names.join(', '), t('saves {names}', { names: names.join(', ') })],
  ].filter(Boolean);
}
const factRow = (step) => { const list = facts(step); return list.length > 0 && h('span', { class: 'facts' }, list.map(([name, text, title]) => h('span', { key: title, class: 'fact', title }, icon(name, { w: 12 }), h('span', { class: 'ellipsis', 'aria-hidden': 'true' }, text), h('span', { class: 'sr-only' }, `${title},`)))); };
const automatic = (step) => stepTitle({ ...step, name: '' });
const title = (step, text = stepTitle(step)) => (step.type === 'request' && text.startsWith(`${step.method} `) ? [method(step.method), ` ${text.slice(step.method.length + 1)}`] : text);
function keys(event, step, entry) {
  const key = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[event.key];
  if (!key) return;
  event.preventDefault();
  const focus = (id, click) => { const el = document.getElementById(`step-${id}`); if (el) { el.focus(); if (click) el.click(); } };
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
    type: 'button', id: `step-${step.id}`, 'data-group': step.type === 'group', class: `step-row ${pill ? 'pill' : ''} ${step.enabled ? '' : 'off'} ${outcome && !outcome.excused ? outcome.status : ''}`, 'aria-current': chosen === step.id ? 'true' : undefined, onclick: () => choose(step.id), onkeydown: (event) => keys(event, step, entry),
  }, h('span', { class: 'sign step-icon' }, icon(iconOf(step), { w: pill ? 14 : 16 })),
  h('span', { class: 'grow step-words' }, h('span', { class: 'step-name' }, title(step)), named && h('span', { class: 'step-what ellipsis' }, title(step, automatic(step))), factRow(step)),
  early && h('span', { class: 'sign t-warning', title: t('Uses {name}, which “{step}” saves at the same time', { name: `{{${early.name}}}`, step: early.by ? stepTitle(early.by) : '' }) }, icon('warning', { w: 15 }), h('span', { class: 'sr-only' }, t('Uses {name}, which another step saves at the same time', { name: early.name }))),
  wrong && badge(t('Fix'), 'danger'), !step.enabled ? badge(t('Off')) : outcome && [outcome.durationMs != null && !pill && h('span', { class: 'took' }, duration(outcome.durationMs)), statusSign(outcome.excused ? 'excused' : outcome.status)]);
}
function card(item, ctx, block) {
  const { step } = item;
  const { entry, chosen } = ctx;
  return h('div', { class: 'step-card', ...movable(entry, step) }, row(item, ctx),
    plus(t('Add a step at the same time'), entry, (draft, fresh) => putStep(draft, fresh, step.id, 'right'), { className: 'step-beside', tabindex: chosen === step.id ? undefined : '-1' }), timeBar(stepOutcome(step.id), block));
}

// ---------------- the picture ----------------
const itemsOf = (draft, list) => { const steps = at(draft, list); return steps.map((step, index) => ({ step, path: `${list}.${index}`, list, index, total: steps.length })); };
function column(list, ctx, block = null) {
  const { entry } = ctx;
  return h('ol', { class: 'flow-steps' }, itemsOf(entry.value, list).map((item) => h('li', { key: item.step.id },
    item.index > 0 && h('div', { class: 'gap' }, plus(t('Add a step here'), entry, (draft, step) => putStep(draft, step, item.step.id, 'before'), { className: 'step-insert', tabindex: '-1', ...land('before', item.step.id) })),
    piece(item, ctx, block))));
}
function piece(item, ctx, block) {
  const { step, path } = item;
  if (isTogether(step)) return together(item, ctx);
  if (step.type !== 'group') return card(item, ctx, block);
  return h('div', { class: 'loop' }, h('div', { class: 'step-card', ...movable(ctx.entry, step) }, row(item, ctx)), h('div', { class: 'loop-body' }, step.steps.length > 0 && [column(`${path}.steps`, ctx), h('div', { class: 'gap' })], tail(ctx, `${path}.steps`, t('Add step inside'))));
}
const tail = ({ entry }, list, label) => plus(label, entry, (draft, step) => appendStep(draft, step, list), { className: 'step-insert end', ...land('list', list) });
function together(item, ctx) {
  const { step, path } = item;
  const { entry } = ctx;
  const outcome = stepOutcome(step.id);
  const block = outcome && outcome.durationMs ? outcome : null;
  const lane = (draft, fresh) => appendStep(draft, fresh, `${findStep(draft, step.id).path}.steps`);
  return h('div', { class: 'fork' },
    h('div', { class: 'fork-head' }, h('div', { class: 'step-card', ...movable(entry, step) }, row(item, ctx, { pill: true })), plus(t('Add another lane'), entry, lane, { className: 'step-insert lane-add', ...land('list', `${path}.steps`) })),
    h('ol', { class: 'lanes', tabindex: '-1' }, itemsOf(entry.value, `${path}.steps`).map((own) => {
      const several = isLane(own.step);
      return h('li', { key: own.step.id, class: 'lane' }, h('i', { class: 'line in' }), several ? column(`${own.path}.steps`, ctx, block) : piece(own, ctx, block),
        // Dropped or added below one step, that lane has two from then on.
        plus(t('Add a step below'), entry, (draft, fresh) => (several ? appendStep(draft, fresh, `${own.path}.steps`) : putStep(draft, fresh, own.step.id, 'after')), { className: 'step-insert below', tabindex: '-1', ...(several ? land('list', `${own.path}.steps`) : land('below', own.step.id)) }), h('i', { class: 'line out' }));
    })));
}
export function stepFlow(entry, name, chosen, { add = null } = {}) {
  const environment = environmentOf();
  const { value } = entry;
  const known = [...value.variables, ...(environment ? environment.variables : [])].map((item) => item.name.trim());
  const ctx = { entry, chosen: chosen ? chosen.step.id : null, clash: clashes(value, known) };
  return h('div', { class: 'step-list' }, value[name].length > 0 && column(name, ctx), add && [value[name].length > 0 && h('div', { class: 'gap' }), addButton(entry, name, add)]);
}
export const anyFailed = (draft) => { const failed = [...walkSteps(draft)].filter(({ step }) => { const found = stepOutcome(step.id); return found && found.status === 'failed' && !found.excused; }); return failed.find((item) => !failed.some((other) => other.path.startsWith(`${item.path}.`))) || null; };
