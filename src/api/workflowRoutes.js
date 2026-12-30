// Workflows over the admin API.
import YAML from 'yaml';
import { arrange, heightOf, placeNew, widthOf } from '../../public/core/board-layout.js';
import { ApiError } from './router.js';
import { callRoute } from './call.js';
import { inOrder } from '../../public/core/board-plan.js';
import { MAX, normalize, short } from '../workflows/definition.js';
import { example } from '../workflows/example.js';
import { Connections, connect, uses, withUses } from '../workflows/map.js';
import { slugify } from '../lib/ids.js';
import { workflowOutlook } from '../tests/outlook.js';

const freeId = (nodes, name, kind) => { const base = (slugify(name) || kind).slice(0, 60); let id = base; for (let n = 2; nodes.some((node) => node.id === id); n++) id = `${base}-${n}`; return id; };

// How references in a workflow are looked up in a workspace.
export function finder(ctx, workspaceId) {
  const map = new Connections(ctx, workspaceId);
  return {
    test: (reference) => { const { store } = ctx.tests; const found = store.get(reference) || store.byName(workspaceId, reference); return found && found.workspaceId === workspaceId ? { id: found.id, name: found.name } : null; },
    endpoint: (reference) => { const found = map.find(reference); return found ? { id: found.id, name: found.name } : null; },
  };
}
export function checkedWorkflow(ctx, workspaceId, input, old = null) {
  const { value, problems } = normalize(input, finder(ctx, workspaceId), old);
  if (problems) { const [where, message] = Object.entries(problems)[0]; throw new ApiError(400, `${where}: ${message}`, problems); }
  return value;
}
// A card by its id, or by the test on it.
export function cardIn(nodes, reference, where) {
  const name = String(reference).toLowerCase();
  const found = nodes.find((node) => node.id === reference) || nodes.find((node) => node.kind === 'test' && (node.ref === reference || String(node.name).toLowerCase() === name));
  if (!found) throw new ApiError(400, `There is no card "${reference}"`, { [where]: 'Not found' });
  return found;
}
const contentIn = (map) => (node) => (node.kind === 'test' ? map.test(node.ref) : node.kind === 'endpoint' ? map.endpoint(node.ref) : null);
// Cards that were added get a place; the content decides how much room they need.
export function laidOut(value, map, { all = false, show = [] } = {}) {
  let { nodes } = value;
  if (show.length) nodes = withUses(nodes, show.map((reference) => cardIn(nodes, reference, 'show').id), map, freeId);
  if (nodes.length > MAX.nodes) throw new ApiError(400, `A workflow has at most ${MAX.nodes} cards`, { nodes: 'Too many' });
  if (!all && nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))) return { ...value, nodes };
  const { edges } = connect(nodes, map);
  const contentOf = contentIn(map);
  const at = all ? arrange(nodes, value.links, edges, contentOf) : null;
  return { ...value, nodes: at ? nodes.map((node) => ({ ...node, ...at.get(node.id) })) : placeNew(nodes, value.links, edges, contentOf) };
}
// The stored workflow with everything its cards show.
export function viewOf(ctx, workflow, map = new Connections(ctx, workflow.workspaceId)) {
  const { store } = ctx.tests;
  const tests = {};
  const endpoints = {};
  const latest = store.latest(workflow.workspaceId);
  const nodes = workflow.nodes.map((node) => {
    if (node.kind !== 'test' && node.kind !== 'endpoint') return node;
    const content = node.kind === 'test' ? map.test(node.ref) : map.endpoint(node.ref);
    if (!content) return { ...node, missing: true };
    if (node.kind === 'test') tests[node.ref] = { ...content, last: latest.get(node.ref) || null }; else endpoints[node.ref] = content;
    return { ...node, name: content.name };
  });
  const [last] = store.runs(workflow.workspaceId, { workflowId: workflow.id, limit: 1 });
  return { ...workflow, nodes, order: inOrder(nodes, workflow.links).map((node) => node.id), tests, endpoints, ...connect(nodes, map), last: last || null };
}

export function addWorkflowRoutes(r) {
  const workspaceOf = (ctx, id) => { const chosen = id || ctx.store.getActiveWorkspace(); if (!ctx.store.getWorkspace(chosen)) throw new ApiError(400, 'Unknown workspace', { workspaceId: 'Not found' }); return chosen; };
  const workflowOf = (ctx, id) => ctx.tests.workflows.get(id) || (() => { throw new ApiError(404, 'Workflow not found'); })();
  const limitsFor = (actor, limits) => (actor && actor.kind === 'agent' ? (limits === undefined ? { places: [], secrets: [] } : limits) : null);

  r.get('/workflows', ({ ctx, query }) => {
    const workspaceId = workspaceOf(ctx, query.workspace);
    const { workflows, store } = ctx.tests;
    const map = new Connections(ctx, workspaceId);
    return workflows.list(workspaceId).map(({ nodes, links, ...workflow }) => {
      const count = (kind) => nodes.filter((node) => node.kind === kind).length;
      const boxes = nodes.map((node) => ({ id: node.id, kind: node.kind, x: node.x, y: node.y, w: widthOf(node), h: heightOf(node, contentIn(map)(node)) }));
      const lines = [...new Map(connect(nodes, map).edges.map((edge) => [`${edge.from} ${edge.to}`, [edge.from, edge.to, edge.how]])).values()];
      return { ...workflow, tests: count('test'), endpoints: count('endpoint'), last: store.runs(workspaceId, { workflowId: workflow.id, limit: 1 })[0] || null, picture: { boxes, links: [...lines, ...links.map((link) => [link.from, link.to, 'then'])] } };
    });
  });
  r.get('/workflows/:id', ({ ctx, params }) => viewOf(ctx, workflowOf(ctx, params.id)));
  r.get('/workflows/:id/source', ({ ctx, params }) => { const workflow = workflowOf(ctx, params.id); const map = new Connections(ctx, workflow.workspaceId); return { text: YAML.stringify(short(viewOf(ctx, workflow, map), (id) => (map.endpoint(id) || {}).slug), { lineWidth: 0 }) }; });
  r.post('/workflows', ({ ctx, body, actor, limits }) => {
    const { workspaceId: wanted, testIds = [], everything, show = [], arrange: arranged, ...input } = body;
    const workspaceId = workspaceOf(ctx, wanted);
    const map = new Connections(ctx, workspaceId);
    const { store, workflows } = ctx.tests;
    const all = everything ? [...store.list(workspaceId).map((test) => ({ test: test.id })), ...map.names.map((ep) => ({ endpoint: ep.id }))].slice(0, MAX.nodes) : [];
    const value = checkedWorkflow(ctx, workspaceId, { ...input, nodes: [...(input.nodes || []), ...testIds.map((id) => ({ test: id })), ...all] });
    if (workflows.byName(workspaceId, value.name)) throw new ApiError(409, `There is already a workflow called "${value.name}"`, { name: 'Already used' });
    const made = laidOut(value, map, { all: arranged, show: testIds.length || everything ? value.nodes.map((node) => node.id) : show });
    return viewOf(ctx, workflows.create(workspaceId, made, limitsFor(actor, limits)), map);
  });
  // Slugs are unique in all workspaces, names of tests in one.
  r.post('/workflows/example', async ({ ctx, body, actor }) => {
    const workspaceId = workspaceOf(ctx, body.workspaceId);
    const { store, workflows } = ctx.tests;
    const free = (slug) => { let name = slug; for (let n = 2; ctx.store.getEndpointBySlug(name); n++) name = `${slug}-${n}`; return name; };
    const [shop, events] = ['example-shop', 'example-events'].map(free);
    const made = example(shop, events);
    const call = (path, input) => callRoute(ctx, 'POST', path, { body: input, actor });
    const [mock] = [await call('/endpoints', { ...made.endpoints[0], workspaceId }), await call('/endpoints', { ...made.endpoints[1], workspaceId })];
    for (const route of made.routes) await call(`/endpoints/${mock.id}/routes`, route);
    const ids = {};
    for (const { key, ...test } of made.tests) ids[key] = (await call('/tests', { ...test, workspaceId, name: store.freeName(workspaceId, test.name) })).id;
    const nodes = made.nodes.map((node) => (node.test ? { ...node, id: node.test, test: ids[node.test] } : node));
    return call('/workflows', { workspaceId, name: workflows.freeName(workspaceId, 'Example: an order and its refund'), description: 'Shows how tests follow each other, hand values on and take another way when one fails.', nodes, links: made.links });
  });
  r.patch('/workflows/:id', ({ ctx, params, body, actor, limits }) => {
    const { workflows } = ctx.tests;
    const old = workflowOf(ctx, params.id);
    const { baseVersion, show, arrange: all, ...input } = body;
    if (baseVersion !== undefined && baseVersion !== old.version) throw new ApiError(409, 'This workflow was changed somewhere else in the meantime. Load it again before saving');
    const fields = { name: old.name, description: old.description, everyMinutes: old.everyMinutes, parallel: old.parallel, nodes: old.nodes, links: old.links };
    // Arrows to cards that are gone go with them.
    if (input.nodes && !input.links) { const ids = new Set(input.nodes.map((node) => node && node.id)); fields.links = old.links.filter((link) => ids.has(link.from) && ids.has(link.to)); }
    const value = checkedWorkflow(ctx, old.workspaceId, { ...fields, ...input }, old);
    const other = workflows.byName(old.workspaceId, value.name);
    if (other && other.id !== old.id) throw new ApiError(409, `There is already a workflow called "${value.name}"`, { name: 'Already used' });
    const map = new Connections(ctx, old.workspaceId);
    const next = laidOut(value, map, { all, show });
    return viewOf(ctx, workflows.update(old.id, next, actor.kind === 'agent' ? limitsFor(actor, limits) : widened(ctx, old, next)), map);
  });
  // The person may give a card other values. What an agent put on the others stays held.
  function widened(ctx, old, next) {
    if (!old.limits) return null;
    const before = new Map(old.nodes.map((node) => [node.id, JSON.stringify(node.values || {})]));
    const changed = next.nodes.filter((node) => node.values && before.get(node.id) !== JSON.stringify(node.values));
    if (!changed.length) return old.limits;
    const { store } = ctx.tests;
    const { more } = workflowOutlook({ ctx, inside: (id) => id === old.workspaceId }, { ...next, workspaceId: old.workspaceId }, store.activeEnvironment(old.workspaceId));
    const add = (key) => [...new Set([...old.limits[key], ...changed.flatMap((node) => (more[node.id] || { [key]: [] })[key])])];
    return { ...old.limits, places: add('places'), secrets: add('secrets') };
  }
  r.post('/workflows/:id/allow', ({ ctx, params }) => { workflowOf(ctx, params.id); return viewOf(ctx, ctx.tests.workflows.allow(params.id)); });
  r.post('/workflows/:id/duplicate', ({ ctx, params }) => { const old = workflowOf(ctx, params.id); const { workflows } = ctx.tests; return viewOf(ctx, workflows.create(old.workspaceId, { ...old, name: workflows.freeName(old.workspaceId, `${old.name.slice(0, 190)} copy`), everyMinutes: null }, old.limits)); });
  r.delete('/workflows/:id', ({ ctx, params }) => { workflowOf(ctx, params.id); ctx.tests.workflows.remove(params.id); return { ok: true }; });

  r.get('/connections', ({ ctx, query }) => {
    const workspaceId = workspaceOf(ctx, query.workspace);
    const map = new Connections(ctx, workspaceId);
    const workflows = ctx.tests.workflows.list(workspaceId);
    const inside = (kind, id) => workflows.filter((workflow) => workflow.nodes.some((node) => node.kind === kind && node.ref === id)).map(({ id: own, name }) => ({ id: own, name }));
    const tests = ctx.tests.store.list(workspaceId).map((test) => ({ id: test.id, name: test.name, uses: uses(map.test(test.id)), workflows: inside('test', test.id) }));
    const by = (kind, id) => tests.filter((test) => test.uses.some((item) => item.kind === kind && item.id === id)).map(({ id: own, name }) => ({ id: own, name }));
    return {
      tests: tests.map((test) => ({ ...test, usedBy: by('test', test.id) })),
      endpoints: map.names.map((ep) => ({ ...ep, usedBy: by('endpoint', ep.id), workflows: inside('endpoint', ep.id), leadsTo: map.leads(ep.id).map(({ how, to }) => ({ how, ...(to.endpoint ? { endpoint: to.endpoint } : { place: to.address || to.place }) })) })),
    };
  });
}
