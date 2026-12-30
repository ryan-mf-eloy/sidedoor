// Workflows for agents: see what is connected, put tests in an order, run them.
// What a card adds to its test is a decision of the person, as with a test itself.
import { bool, int, list, obj, str, text } from '../lib/schema.js';
import { ApiError } from '../api/router.js';
import { crosses } from '../api/reach.js';
import { cardIn, checkedWorkflow } from '../api/workflowRoutes.js';
import { MASK } from '../lib/secrets.js';
import { hasGap, hideCredentials, patched } from '../tests/credentials.js';
import { workflowOutlook } from '../tests/outlook.js';
import { WHEN, short } from '../workflows/definition.js';
import { Connections } from '../workflows/map.js';
import { after } from '../../public/core/board-plan.js';
import { WAIT_MS, allowed, effectsOf, environmentOf, literalSecret, need, outcome, theirs } from './testTools.js';

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const OUTSIDE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
const ids = (description) => list(str({ maxLength: 200 }), { maxItems: 300, description });
const link = obj({ from: str({ description: 'Card or name of the test' }), to: str({ description: 'Card or name of the test' }), when: { type: 'string', enum: WHEN } }, ['from', 'to']);
const cards = (description) => list({}, { maxItems: 300, description });

const SYNTAX = `Cards (nodes) are { test: "<name or id>" }, { endpoint: "<slug>" } for a webhook or mock, { place: "{{baseUrl}}" } for the app or another server that is called, and { note: "text", color }. Each may have an id, at: [x, y] (left out, it gets a free place) and open: false. A test card also takes values: { … } for the variables of its test, wait: "2s" before it, and needs: "any" when one of several arrows is enough.
links say which test runs after which: { from, to, when: "passed" | "failed" | "always" }. A test hands on everything it saved, and its cookies, to the ones after it. Tests without an arrow to them run first, from top to bottom. Which step calls which endpoint is drawn by itself.`;

// Its values as an agent may see them, and back again.
const hidden = (values) => hideCredentials({ variables: values }, () => MASK, { numbers: true }).variables;
function own(api, id) { const workflow = api.ctx.tests.workflows.get(id); if (!workflow || !api.inside(workflow.workspaceId)) throw new ApiError(404, 'Workflow not found'); return workflow; }
function chosen(api, { workspaceId, workflowId, name }) {
  if (workflowId) return own(api, workflowId);
  const found = name && api.ctx.tests.workflows.byName(api.workspace(workspaceId), name);
  if (!found) throw new ApiError(name ? 404 : 400, name ? `There is no workflow called "${name}"` : 'Give workflowId or name', { workflowId: 'Not found' });
  return found;
}

// Tests and everything else for a workflow that exists already: what is on it stays as it is.
function extended({ testIds, everything, ...args }, api) {
  if (!args.workflowId || !(testIds || everything)) return args;
  const old = own(api, args.workflowId);
  const map = new Connections(api.ctx, old.workspaceId);
  const { store } = api.ctx.tests;
  const refs = [...(testIds || []).map((reference) => { const test = store.get(reference) || store.byName(old.workspaceId, reference); if (!test || test.workspaceId !== old.workspaceId) throw new ApiError(400, `There is no test "${reference}"`, { testIds: 'Not found' }); return test.id; }), ...(everything ? store.list(old.workspaceId).map((test) => test.id) : [])];
  const tests = [...new Set(refs)];
  const idOf = (node) => (typeof node === 'string' || (node && node.test) ? store.get(node.test || node) || store.byName(old.workspaceId, node.test || node) : node && node.endpoint ? map.find(node.endpoint) : null) || {};
  const present = new Set(args.nodes ? args.nodes.map((node) => idOf(node).id) : old.nodes.map((node) => node.ref));
  const cards_ = [...tests.map((id) => ({ ref: id, card: { test: id } })), ...(everything ? map.names.map((ep) => ({ ref: ep.id, card: { endpoint: ep.id } })) : [])].filter((item) => !present.has(item.ref));
  return { ...args, add: [...(args.add || []), ...cards_.map((item) => item.card)], show: [...(args.show || []), ...tests] };
}
// The workflow as it would be saved, and what that would let it do.
function composed({ workspaceId, workflowId, version, name, description, parallel, nodes, links, add = [], remove = [], change = [], connect = [], disconnect = [] }, api) {
  const old = workflowId ? own(api, workflowId) : null;
  const workspace = old ? old.workspaceId : api.workspace(workspaceId);
  if (!old && !name) throw new ApiError(400, 'Give the workflow a name', { name: 'Required' });
  // Whoever sends all of it has to know all of it: something may have been added since.
  if (old && version === undefined && (nodes || links)) throw new ApiError(400, 'Say which version these nodes or links replace, or change only a part with add, remove, change, connect and disconnect', { version: 'Required' });
  if (version !== undefined && (!old || version !== old.version)) throw new ApiError(old ? 409 : 400, old ? `This workflow was changed in the meantime and is at version ${old.version}. Read it again before you replace it` : 'A new workflow has no version', { version: old ? 'Not the latest' : 'Only with workflowId' });
  const known = old ? old.nodes : [];
  const cardOf = (reference) => known.find((node) => node.id === reference) || known.find((node) => node.kind === 'test' && node.name.toLowerCase() === String(reference).toLowerCase());
  const must = (reference, where) => cardOf(reference) || (() => { throw new ApiError(400, `There is no card "${reference}"`, { [where]: 'Not found' }); })();
  const gone = new Set(remove.map((reference) => must(reference, 'remove').id));
  let all = (nodes || known).filter((node) => !gone.has(node && node.id));
  for (const item of change) {
    if (!item || typeof item !== 'object' || !item.id) throw new ApiError(400, 'Say which card to change with id', { change: 'Required' });
    const { id } = must(item.id, 'change');
    all = all.map((node) => {
      if (node.id !== id) return node;
      const { id: _id, ...fields } = item;
      // Another test does not get the values that were meant for this one.
      const other = fields.test !== undefined || fields.endpoint !== undefined || fields.place !== undefined;
      const { values, kind: _kind, ref: _ref, name: _name, ...rest } = node;
      return { ...(other ? rest : node), id, ...(other || !values ? {} : { values }), ...fields };
    });
  }
  all = [...all, ...add];
  for (const out of disconnect) { const [from, to] = [must(out.from, 'disconnect'), must(out.to, 'disconnect')]; if (!old.links.some((item) => item.from === from.id && item.to === to.id)) throw new ApiError(400, `There is no arrow from "${out.from}" to "${out.to}"`, { disconnect: 'Not found' }); }
  const apart = (item) => disconnect.some((out) => (cardOf(out.from) || {}).id === item.from && (cardOf(out.to) || {}).id === item.to);
  const present = new Set(all.map((node) => node && node.id));
  const arrows = [...(links || (old ? old.links : []).filter((item) => present.has(item.from) && present.has(item.to))).filter((item) => !apart(item)), ...connect];
  const value = checkedWorkflow(api.ctx, workspace, { name: name || old.name, description: description ?? (old ? old.description : ''), everyMinutes: old ? old.everyMinutes : null, parallel: parallel ?? (old ? old.parallel : false), nodes: all, links: arrows }, old);
  const gap = new RegExp(MASK);
  value.nodes = value.nodes.map((node) => {
    if (!node.values || !hasGap(node.values, gap)) return node;
    const before = known.find((item) => item.id === node.id && item.ref === node.ref);
    const values = before && before.values ? patched(node.values, before.values, gap) : undefined;
    if (values === undefined) throw new ApiError(400, `${MASK} stands for a value that is not shown to you, and nothing stored fits it on the card "${node.id}". Leave that card as it was, or use a variable such as {{token}}`, { nodes: 'Has a hidden value' });
    return { ...node, values };
  });
  const { more } = workflowOutlook(api, { ...value, workspaceId: workspace }, environmentOf(api, workspace));
  // What the person wrote or agreed to before is no question again.
  const settled = (node) => old && known.some((item) => item.id === node && JSON.stringify([item.ref, item.values || {}]) === JSON.stringify((({ ref, values }) => [ref, values || {}])(value.nodes.find((other) => other.id === node))));
  const extra = { places: new Set(), secrets: new Set(), written: false };
  for (const [node, { places, secrets, written }] of Object.entries(more)) {
    if (settled(node) && !old.limits && !handsOnMore(old, value, node)) continue;
    for (const place of places) extra.places.add(place);
    for (const secret of secrets) extra.secrets.add(secret);
    if (written) extra.written = true;
  }
  const agreed = old && old.limits;
  const fresh = { places: [...extra.places].filter((place) => !agreed || !(agreed.places.includes('*') || agreed.places.includes(place))), secrets: [...extra.secrets].filter((secret) => !agreed || !agreed.secrets.includes(secret)), written: extra.written && !(agreed && agreed.credentials) };
  const touched = !old || value.nodes.some((node) => { const was = known.find((item) => item.id === node.id); return node.kind === 'test' && (!was || was.ref !== node.ref || JSON.stringify(was.values || {}) !== JSON.stringify(node.values || {})); }) || JSON.stringify(value.links) !== JSON.stringify(old.links);
  return { old, workspace, value, touched, extra: { places: [...extra.places], secrets: [...extra.secrets], written: extra.written }, fresh, more };
}
// Did anything that leads to this card change?
function handsOnMore(old, next, id) {
  const before = (workflow) => JSON.stringify(workflow.links.filter((item) => after(item.from, workflow.links).includes(id)).map((item) => [item.from, item.to, (workflow.nodes.find((node) => node.id === item.from) || {}).ref]).sort());
  return before(old) !== before(next);
}
// What it is held to from now on: null for one of the person that only looks different.
const limitsOf = ({ old, extra, more, touched }) => {
  if (old && !touched) return old.limits;
  // What the person had put there keeps working.
  if (old && !old.limits) { const all = Object.values(more); return { places: allowed([...new Set(all.flatMap((item) => item.places))]), secrets: [...new Set(all.flatMap((item) => item.secrets))], ...(all.some((item) => item.written) ? { credentials: true } : {}) }; }
  const places = allowed([...new Set([...extra.places, ...((old && old.limits && old.limits.places) || [])])]);
  return { places, secrets: [...new Set([...extra.secrets, ...((old && old.limits && old.limits.secrets) || [])])], ...(extra.written || (old && old.limits && old.limits.credentials) ? { credentials: true } : {}) };
};

const LINE = { call: 'calls', event: 'sends an event to', expect: 'waits for a call to', steer: 'changes the answer of', use: 'uses the test', app: 'calls (seen from what a test expects)', callback: 'calls back', forward: 'passes on to', record: 'asks the real API' };
function described(view, api, last) {
  const slugs = Object.fromEntries(Object.values(view.endpoints).map((ep) => [ep.id, ep.slug]));
  const plain = short(view, (id) => slugs[id]);
  const status = last ? Object.fromEntries(last.results.map((item) => [item.nodeId, item.status])) : {};
  const title = (node, row) => { const card = view.nodes.find((item) => item.id === node); if (!row || !card) return undefined; const content = card.kind === 'test' ? (view.tests[card.ref] || { steps: [] }).steps : (view.endpoints[card.ref] || { routes: [] }).routes; const found = content.find((item) => item.id === row); return found ? found.path !== undefined ? `${found.methods[0] || 'ANY'} ${found.path}` : found.name : undefined; };
  return {
    id: view.id, workspaceId: view.workspaceId, version: view.version, name: view.name, description: view.description, ...(view.everyMinutes ? { everyMinutes: view.everyMinutes } : {}), ...(view.parallel ? { parallel: true } : {}),
    nodes: view.nodes.map((node, i) => ({
      id: node.id, ...plain.nodes[i], ...(node.values ? { values: hidden(node.values) } : {}), at: [node.x, node.y], ...(node.missing ? { missing: `This ${node.kind} was deleted` } : {}),
      ...(node.kind === 'test' ? { runs: view.order.indexOf(node.id) + 1, ...(status[node.id] ? { last: status[node.id] } : {}) } : {}), ...(view.places[node.id] ? { addresses: view.places[node.id].addresses } : {}), ...(view.absent[node.id] ? { usesWithoutCard: view.absent[node.id].map((item) => item.name || item.ref) } : {}),
    })),
    links: view.links, connections: view.edges.map((edge) => ({ from: edge.from, ...(title(edge.from, edge.row) ? { step: title(edge.from, edge.row) } : {}), does: LINE[edge.how], to: edge.to, ...(title(edge.to, edge.toRow) ? { route: title(edge.to, edge.toRow) } : {}) })),
    ...(last ? { lastRun: { id: last.id, status: last.status, passed: last.passed, failed: last.failed, startedAt: last.startedAt } } : {}),
    url: `http://localhost:${api.ctx.adminPort}/#/w/${view.workspaceId}/workflows/${view.id}`,
  };
}
async function show(view, api) { return described(view, api, view.last ? await api.call('GET', `/test-runs/${view.last.id}`) : null); }

function runOutlook(api, args) {
  const workflow = chosen(api, args);
  const { workspaceId } = workflow;
  const env = environmentOf(api, workspaceId, args.environment);
  const cardFor = (reference, where) => { const node = cardIn(workflow.nodes, reference, where); if (node.kind !== 'test') throw new ApiError(400, `There is no test on the card "${reference}"`, { [where]: 'Not a test' }); return node.id; };
  const nodeIds = args.from ? after(cardFor(args.from, 'from'), workflow.links) : args.nodeIds ? args.nodeIds.map((id) => cardFor(id, 'nodeIds')) : null;
  const found = workflowOutlook(api, workflow, env, args.variables, nodeIds);
  const written = (Object.keys(args.variables || {}).length > 0 || !!(env && env.limits) || !!workflow.limits) && found.definitions.some((test) => theirs(test) && literalSecret(test)) || Object.values(found.more).some((item) => item.written);
  return { workflow, env, nodeIds, ...found, written };
}

export const workflowTools = [
  {
    name: 'list_workflows', scopes: ['read'], annotations: READ, title: 'Workflows and what is connected',
    description: 'Workflows of a workspace: tests that run one after another, shown on a canvas with what they call. With workflowId, one of them in full: its cards, arrows, which step calls which endpoint, and the last run. With connections, what uses what in the whole workspace: the endpoints of each test and the tests of each endpoint.',
    routes: ['GET /workflows', 'GET /workflows/:id', 'GET /connections', 'GET /test-runs/:id'], input: obj({ workspaceId: str(), workflowId: str(), search: str(), connections: bool() }),
    async run({ workspaceId, workflowId, search, connections }, api) {
      if (workflowId) return show(await api.call('GET', `/workflows/${workflowId}`), api);
      const query = { workspace: api.workspace(workspaceId) };
      const found = (await api.call('GET', '/workflows', { query })).filter((item) => !search || `${item.name} ${item.description}`.toLowerCase().includes(search.toLowerCase()));
      return { workflows: found.slice(0, 200).map(({ id, name, description, tests, endpoints, everyMinutes, updatedAt, last }) => ({ id, name, description, tests, endpoints, everyMinutes, updatedAt, last: last && { runId: last.id, status: last.status, at: last.startedAt } })), ...(connections ? { connections: await api.call('GET', '/connections', { query }) } : {}) };
    },
  },
  {
    name: 'save_workflow', scopes: ['build'], annotations: WRITE, title: 'Build a workflow',
    description: `Creates a workflow, or changes the one with workflowId. Change a part of it with add, remove, change: [{ id, … }], connect and disconnect, or give nodes and links for all of it, together with the version you have read. testIds puts these tests on it with everything they use; everything takes the whole workspace. show adds a card for whatever these cards use, arrange puts all of them in order. The person sees each change on the canvas at once. ${SYNTAX}`,
    routes: ['POST /workflows', 'PATCH /workflows/:id', 'POST /workflows/:id/duplicate'],
    input: obj({
      workspaceId: str(), workflowId: str(), version: int(1, 1_000_000_000), name: str({ maxLength: 200 }), description: text({ maxLength: 5000 }), nodes: cards('All cards; those that are left out are taken away'), links: list(link, { maxItems: 1000, description: 'All arrows between tests' }),
      add: cards('Cards to add'), remove: ids('Cards to take away; tests and endpoints themselves stay'), change: cards('{ id, … } with the fields to change'), connect: list(link, { maxItems: 300 }), disconnect: list(link, { maxItems: 300 }),
      testIds: ids('Put these tests on it, with what they use'), everything: bool(), show: ids('Cards to complete with what they use'), arrange: bool(), copy: bool({ description: 'Make a copy of workflowId and change that' }),
      parallel: bool({ description: 'Tests that do not wait for each other run at the same time. Leave it off when they use the same mocks' }),
    }),
    needsFor: (args, api) => need(savedOutlook(args, api)),
    guard(args, api) {
      const found = savedOutlook(args, api);
      if (!found.places.length && !found.secrets.length && !found.written) return null;
      const does = [found.places.length && `makes tests send to ${found.places.join(', ')}`, found.secrets.length && `hands on ${found.secrets.join(', ')} or what was made with it`, found.written && 'hands on what was made with credentials written into a test'].filter(Boolean).join(' and ');
      return { title: `Save a workflow that ${does}`.slice(0, 300), summary: `“${found.name}” ${does} whenever it runs`, effects: ['Nothing is sent now'], destination: found.places.join(', ') || null, state: [found.nodes, found.links], always: crosses(found.places) };
    },
    async run({ workspaceId, testIds, everything, show: complete, arrange, copy, ...args }, api) {
      if (copy) { if (!args.workflowId) throw new ApiError(400, 'Say what to copy with workflowId', { workflowId: 'Required' }); own(api, args.workflowId); const made = await api.call('POST', `/workflows/${args.workflowId}/duplicate`); args = { ...args, workflowId: made.id, version: made.version, name: args.name || made.name }; }
      const put = extended({ workspaceId, testIds, everything, show: complete, ...args }, api);
      const found = composed(put, api);
      const { name, description, parallel, nodes, links } = found.value;
      const limits = limitsOf(found);
      const more = { ...(put.show && put.show.length ? { show: put.show } : {}), ...(arrange ? { arrange } : {}) };
      if (!found.old) return show(await api.call('POST', '/workflows', { body: { name, description, parallel, nodes, links, workspaceId: found.workspace, ...more, ...(testIds ? { testIds } : {}), ...(everything ? { everything } : {}) }, limits }), api);
      const saved = await api.call('PATCH', `/workflows/${found.old.id}`, { body: { name, description, parallel, nodes, links, baseVersion: found.old.version, ...more }, limits });
      return show(saved, api);
    },
  },
  {
    name: 'run_workflow', scopes: ['run'], annotations: OUTSIDE, title: 'Run a workflow',
    description: `Runs the tests of a workflow in their order: all of them, only some cards (nodeIds), or one card and everything after it (from). Waits up to ${WAIT_MS / 1000} seconds and returns how each card went with every failed step. A longer run goes on; read it with get_test_run.`,
    routes: ['POST /test-runs', 'GET /test-runs/:id'],
    input: obj({ workspaceId: str(), workflowId: str(), name: str({ description: 'Name of the workflow, in place of workflowId' }), nodeIds: ids('Only these cards, by id or name of the test'), from: str({ description: 'This card, by id or name of its test, and what comes after it' }), environment: str({ description: 'Name of the environment; the active one when left out' }), variables: { type: 'object', description: 'Values that win over all others' }, bail: bool({ description: 'Stop after the first test that fails' }) }),
    needsFor: (args, api) => need(runOutlook(api, args)),
    guard(args, api) {
      const found = runOutlook(api, args);
      if (!found.places.length && !found.secrets.length && !found.written) return null;
      const what = `the workflow “${found.workflow.name}”`;
      const against = found.places.length ? ` against ${found.places.join(', ')}` : '';
      return { title: `Run ${what}${against}`, summary: `Runs ${found.definitions.length} tests of ${what}${found.env ? ` in ${found.env.name}` : ''}${against}`, effects: effectsOf(found), destination: found.places.join(', ') || null, state: [found.workflow.version, found.nodeIds, found.definitions.map((test) => [test.id, test.version]), found.env && [found.env.id, found.env.variables], args.variables], always: crosses(found.places) };
    },
    async run(args, api) {
      const { workflow, places, secrets, nodeIds } = runOutlook(api, args);
      const { environment, variables, bail } = args;
      const run = await api.call('POST', '/test-runs', { body: { workflowId: workflow.id, ...(nodeIds ? { nodeIds } : {}), ...(environment ? { environment } : {}), ...(variables ? { variables } : {}), ...(bail ? { bail } : {}), destinations: allowed(places), secrets } });
      let timer;
      await Promise.race([api.ctx.tests.wait(run.id), new Promise((resolve) => { timer = setTimeout(resolve, WAIT_MS); })]);
      clearTimeout(timer);
      const done = await outcome(api, run.id);
      return ['queued', 'running'].includes(done.status) ? { ...done, next: 'Still running. Call get_test_run with this id' } : done;
    },
  },
];
function savedOutlook({ arrange: _arrange, copy: _copy, ...args }, api) {
  const { fresh, value } = composed(extended(args, api), api);
  return { ...fresh, name: value.name, nodes: value.nodes.map(({ id, ref, values }) => [id, ref, values]), links: value.links };
}
