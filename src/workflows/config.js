// Workflows in sidegate.yaml. Matched by name, and written with the names of their
// tests and the slugs of their endpoints.
import { slugify } from '../lib/ids.js';
import { hasGap, hideValues, patched } from '../tests/credentials.js';
import { TestStore } from '../tests/store.js';
import { normalize, short } from './definition.js';
import { WorkflowStore } from './store.js';

const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const canonical = (value) => JSON.stringify(sorted(value));
const endpointsOf = (store, workspaceId) => store.db.prepare('SELECT id, slug, name FROM endpoints WHERE workspace_id=?').all(workspaceId);
// With the names things have today, whatever they were called when it was saved.
const today = (store, workflow) => { const tests = new TestStore(store); return { ...workflow, nodes: workflow.nodes.map((node) => (node.kind === 'test' ? { ...node, name: (tests.get(node.ref) || node).name } : node)) }; };
const written = (store, workspaceId, workflow, hide) => { const slugs = new Map(endpointsOf(store, workspaceId).map((ep) => [ep.id, ep.slug])); return short(today(store, workflow), (id) => slugs.get(id), hide); };

// variable(…names) writes the reference that stands for a credential.
export function exportWorkflows(store, workspaceId, variable) {
  return new WorkflowStore(store).list(workspaceId).map((workflow) => written(store, workspaceId, workflow, (values, card) => hideValues(values, (path) => variable('workflow', workflow.name, card, ...path), [])));
}

export function planWorkflowChanges(store, workspaceId, doc, { fill, gap, clear }, { prune = false } = {}) {
  const out = { create: [], update: [], unchanged: [], remove: [], problems: [] };
  if (!doc.workflows) return out;
  const workflows = new WorkflowStore(store);
  const tests = new TestStore(store);
  const endpoints = endpointsOf(store, workspaceId);
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  // What the same file brings counts as there, before it is.
  const find = {
    test: (name) => { const found = tests.byName(workspaceId, name) || (doc.tests || []).find((test) => test && same(test.name, name)); return found ? { id: found.id || `new:${found.name}`, name: found.name } : null; },
    endpoint: (name) => { const found = endpoints.find((ep) => ep.slug === name) || endpoints.find((ep) => same(ep.name, name)) || doc.endpoints.find((ep) => ep.slug === name); return found ? { id: found.id || `new:${found.slug}`, name: found.name || found.slug, slug: found.slug } : null; },
  };
  const slugs = new Map([...endpoints.map((ep) => [ep.id, ep.slug]), ...doc.endpoints.map((ep) => [`new:${ep.slug}`, ep.slug])]);
  const seen = new Set();
  for (const [i, raw] of doc.workflows.entries()) {
    const slug = `workflow ${raw && raw.name ? `"${raw.name}"` : `number ${i + 1}`}`;
    if (!raw || typeof raw !== 'object') { out.problems.push({ slug, error: 'needs a name' }); continue; }
    const old = typeof raw.name === 'string' ? workflows.byName(workspaceId, raw.name) : null;
    const { value, problems } = normalize(fill(raw), find);
    if (problems) { out.problems.push({ slug, error: Object.entries(problems).slice(0, 5).map(([where, message]) => `${where}: ${message}`).join('; ') }); continue; }
    if (seen.has(slugify(value.name) || value.name)) { out.problems.push({ slug, error: 'This name appears twice in the file' }); continue; }
    seen.add(slugify(value.name) || value.name);
    // A credential whose variable is not set stays as it is stored.
    let torn = null;
    const nodes = value.nodes.map((node) => {
      if (!node.values || !hasGap(node.values, gap)) return node;
      const before = old && old.nodes.find((item) => item.id === node.id);
      const values = before && before.values ? patched(node.values, before.values, gap) : undefined;
      if (before && values === undefined) torn = node.name;
      return { ...node, values: values || clear(node.values) };
    });
    if (torn) { out.problems.push({ slug, error: `The values of “${torn}”: a variable of the file is not set, and what is stored does not fit any more. Set it and apply the file again` }); continue; }
    const next = { ...value, nodes };
    // Where cards stand is no difference when the file does not say it.
    const plain = (workflow) => Object.fromEntries(Object.entries(workflow).map(([key, item]) => [key, key === 'nodes' ? item.map(({ at: _at, ...node }) => node) : item]));
    const placed = next.nodes.every((node) => Number.isFinite(node.x));
    const after = short(next, (id) => slugs.get(id));
    const before = old ? written(store, workspaceId, old) : null;
    const item = { slug, name: next.name, kind: 'workflow' };
    const at = new Map(old ? old.nodes.map((node) => [node.id, node]) : []);
    const body = { ...next, nodes: next.nodes.map((node) => (Number.isFinite(node.x) || !at.has(node.id) ? node : { ...node, x: at.get(node.id).x, y: at.get(node.id).y })) };
    if (!old) { out.create.push({ ...item, request: ['POST', '/workflows', { ...body, workspaceId }] }); continue; }
    const [a, b] = placed ? [before, after] : [plain(before), plain(after)];
    const changes = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => canonical(a[key]) !== canonical(b[key]));
    if (changes.length) out.update.push({ ...item, changes, request: ['PATCH', `/workflows/${old.id}`, body] }); else out.unchanged.push(item);
  }
  if (prune) for (const workflow of workflows.list(workspaceId)) if (!seen.has(slugify(workflow.name) || workflow.name)) out.remove.push({ slug: `workflow "${workflow.name}"`, name: workflow.name, kind: 'workflow', request: ['DELETE', `/workflows/${workflow.id}`] });
  return out;
}
