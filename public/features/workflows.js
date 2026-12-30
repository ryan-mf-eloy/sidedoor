// All workflows of a workspace, each with a small picture of its canvas.
import { h, memo } from '../core/vdom.js';
import { plural, relative, t } from '../core/i18n.js';
import { state } from '../core/store.js';
import { go, href, loadEndpoints, loadState } from '../core/data.js';
import { loadTests, runTests } from '../core/tests.js';
import { createWorkflow, freeWorkflowName } from '../core/workflows.js';
import { badge, button, icon, loading, menu, moreMenu } from '../components/base.js';
import { flow } from '../components/flow.js';
import { chooseThings } from './workflow-picker.js';
import { deleteWorkflow, duplicateWorkflow, viewWorkflowSource } from './workflow.js';
import { statusSign, statusText } from './test-result.js';
import { every } from './tests.js';

const empty = () => createWorkflow({ name: freeWorkflowName(t('New workflow')) });
const everything = () => createWorkflow({ name: freeWorkflowName(t('Everything')), everything: true });
const chosen = () => chooseThings('test', (cards, uses) => createWorkflow({ name: freeWorkflowName(t('New workflow')), ...(uses ? { testIds: cards.map((card) => card.ref) } : { nodes: cards.map((card) => ({ kind: 'test', ref: card.ref })) }) }), { title: t('Which tests belong together?'), action: t('Create workflow') });
const tryExample = async () => { if (await createWorkflow({}, '/example')) await Promise.all([loadTests(), loadEndpoints(), loadState()]); };
const ways = () => { const some = !!state.tests && state.tests.tests.length > 0; return [
  ...(some ? [{ label: t('From tests I choose'), hint: t('With everything they call'), icon: 'flask', run: chosen }, { label: t('Everything in this workspace'), hint: t('All tests, webhooks and mocks'), icon: 'layers', run: everything }] : []),
  { label: t('Empty canvas'), hint: t('Build it piece by piece'), icon: 'plus', run: empty }, { label: t('A working example'), hint: t('An order and its refund, with its own mock'), icon: 'play', run: tryExample },
]; };

// The canvas in small: only where the cards are and what comes after what.
function picture({ boxes, links }) {
  if (!boxes.length) return h('div', { class: 'flow-picture none' }, icon('flow', { w: 26 }));
  const x = Math.min(...boxes.map((box) => box.x)) - 30;
  const y = Math.min(...boxes.map((box) => box.y)) - 30;
  const w = Math.max(...boxes.map((box) => box.x + box.w)) - x + 30;
  const tall = Math.max(...boxes.map((box) => box.y + box.h)) - y + 30;
  const by = new Map(boxes.map((box) => [box.id, box]));
  const thick = Math.max(w / 300, tall / 130) * 1.6;
  return h('svg', { class: 'flow-picture', viewBox: `${x} ${y} ${w} ${tall}`, preserveAspectRatio: 'xMidYMid meet', 'aria-hidden': 'true' },
    links.map(([from, to, kind], i) => { const [a, b] = [by.get(from), by.get(to)]; if (!a || !b) return null; const [p, q] = kind === 'then' ? [[a.x + a.w / 2, a.y + a.h], [b.x + b.w / 2, b.y]] : [[b.x >= a.x ? a.x + a.w : a.x, a.y + a.h / 2], [b.x >= a.x ? b.x : b.x + b.w, b.y + b.h / 2]]; return h('path', { key: i, class: kind, 'stroke-width': thick * (kind === 'then' ? 1.4 : 0.8), d: `M${p[0]} ${p[1]}L${q[0]} ${q[1]}` }); }),
    boxes.map((box) => h('rect', { key: box.id, class: box.kind === 'note' ? 'sticky' : box.kind, x: box.x, y: box.y, width: box.w, height: box.h, rx: 14, 'stroke-width': thick })));
}
function card(item) {
  const { last } = item;
  return h('li', { key: item.id, class: 'card flow-card' },
    memo('picture', [JSON.stringify(item.picture)], () => picture(item.picture)),
    h('div', { class: 'row top' }, h('div', { class: 'grow' }, h('a', { class: 'title break', href: href('workflow', { workflow: item.id }) }, item.name), item.description && h('p', { class: 'small muted ellipsis' }, item.description)),
      h('span', { class: 'over row' }, button('', () => runTests({ workflowId: item.id }).then((run) => run && go('workflow', { workflow: item.id })), { small: true, icon: 'play', label: t('Run {name}', { name: item.name }), disabled: !item.tests }),
        moreMenu(t('More actions for {name}', { name: item.name }), [{ label: t('Duplicate'), icon: 'copy', run: () => duplicateWorkflow(item) }, { label: t('See as text'), icon: 'eye', run: () => viewWorkflowSource(item) }, null, { label: t('Delete…'), icon: 'trash', danger: true, run: () => deleteWorkflow(item) }], { small: true }))),
    h('div', { class: 'row wrap small muted' }, plural(item.tests, '{n} test', '{n} tests'), item.endpoints > 0 && h('span', {}, plural(item.endpoints, '{n} endpoint', '{n} endpoints')), item.everyMinutes && badge(every(item.everyMinutes), 'info'), h('span', { class: 'grow' }), last ? [statusSign(last.status, { size: 14, silent: true }), h('span', {}, `${statusText(last.status)} ${relative(last.startedAt)}`)] : t('Never run')));
}
function startHere() {
  const items = ways();
  return h('div', { class: 'stack' },
    h('div', { class: 'card stack way-empty' }, h('div', {}, h('h2', {}, t('See the whole flow, and run it in order')), h('p', { class: 'muted' }, t('A workflow is a canvas with your tests in the order they run, the webhooks, mocks and servers they call, and what happened in each run. Each test can wait for another one, and gets the values it saved.'))),
      flow([{ icon: 'flask', title: t('Tests'), text: t('Put them on the canvas') }, { icon: 'link', title: t('Order'), text: t('Connect what runs after what') }, { icon: 'play', title: t('Run'), text: t('Watch every step as it happens') }], { label: t('How a workflow comes about'), plain: true })),
    h('h2', {}, t('Begin with')),
    h('ul', { class: 'cards' }, items.map((item) => h('li', { key: item.label }, h('button', { type: 'button', class: 'choice', style: 'height:100%', onclick: item.run }, h('span', { class: 'sign muted' }, icon(item.icon, { w: 20 })), h('span', {}, h('span', { class: 'strong' }, item.label), h('span', { class: 'small muted', style: 'display:block' }, item.hint)))))));
}
export function workflowsScreen() {
  const { workflows } = state;
  if (!workflows) return loading();
  return h('div', { class: 'page' },
    h('div', { class: 'page-head' }, h('h1', { class: 'grow' }, t('Workflows')), workflows.length > 0 && menu((props) => h('button', { type: 'button', class: 'btn primary', ...props }, icon('plus'), t('New workflow')), ways())),
    workflows.length ? h('ul', { class: 'cards flows' }, workflows.map(card)) : startHere());
}
