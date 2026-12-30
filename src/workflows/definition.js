// What a workflow is: cards on a canvas and the arrows between them. People write it
// in sidegate.yaml, agents send it and the canvas edits it; all of them end up in the
// one form that `normalize` returns.
//
//   nodes:
//     - test: Create an order          →  { id: 'create-an-order', kind: 'test', ref: <id of the test>, … }
//     - { endpoint: payments }
//     - { place: "{{baseUrl}}" }       your app, or anything else that is called
//     - { note: Refunds need an order }
//   links:
//     - { from: Create an order, to: Refund it, when: passed }
import { slugify } from '../lib/ids.js';
import { anything, bool, int, list, nullable, obj, oneOf, str, text, validate } from '../lib/schema.js';
import { LIMITS, duration } from '../tests/definition.js';

export const KINDS = ['test', 'endpoint', 'place', 'note'];
export const WHEN = ['passed', 'failed', 'always'];
export const COLORS = ['yellow', 'green', 'blue', 'red', 'purple', 'grey'];
export const MAX = { nodes: 300, links: 1000 };
const FAR = 100_000;

const at = { type: 'integer', minimum: -FAR, maximum: FAR };
const nodeSchema = obj({
  id: str({ minLength: 1, maxLength: 80, pattern: '^[\\w.:-]+$', message: 'Use letters, numbers, - and _' }), kind: oneOf(KINDS), ref: str({ maxLength: 500 }), name: str({ maxLength: 200 }), x: at, y: at, w: int(120, 1200), h: int(56, 1200),
  open: bool(), values: { type: 'object' }, waitMs: int(0, LIMITS.waitMs), needs: oneOf(['all', 'any']), text: text({ maxLength: 5000 }), color: oneOf(COLORS),
});
const linkSchema = obj({ from: str({ minLength: 1, maxLength: 200 }), to: str({ minLength: 1, maxLength: 200 }), when: oneOf(WHEN) }, ['from', 'to']);
export const workflowFields = {
  name: str({ minLength: 1, maxLength: 200 }), description: text({ maxLength: 5000 }), everyMinutes: nullable(int(1, 43_200)), parallel: bool({ description: 'Tests that do not wait for each other run at the same time' }),
  nodes: list(anything(), { maxItems: MAX.nodes, description: 'Cards: the name of a test, or { test }, { endpoint }, { place } or { note }, each with an optional id and at: [x, y]' }),
  links: list(linkSchema, { maxItems: MAX.links, description: 'Which test runs after which: { from, to, when: passed, failed or always }' }),
};
const schema = obj({ ...workflowFields, nodes: list(nodeSchema, { maxItems: MAX.nodes }) }, ['name']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const round = (value) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : value);
// { test: 'Refund it', at: [0, 80], wait: '2s' } → { kind: 'test', ref: 'Refund it', x: 0, y: 80, waitMs: 2000 }
function longNode(raw) {
  if (typeof raw === 'string') return { kind: 'test', ref: raw };
  if (!isObject(raw)) return raw;
  const { at: place, size, wait, missing: _missing, ...node } = raw;
  const kind = KINDS.find((name) => Object.hasOwn(node, name));
  if (kind && (!node.kind || node.kind === kind)) { const value = node[kind]; delete node[kind]; Object.assign(node, { kind }, kind === 'note' ? { text: String(value ?? '') } : { ref: String(value ?? '') }); }
  // [40, 80] or "40, 80"
  const pair = (value) => (typeof value === 'string' ? value.split(/[,\s]+/).map(Number) : Array.isArray(value) ? value : []);
  if (place !== undefined) [node.x, node.y] = pair(place);
  if (size !== undefined) [node.w, node.h] = pair(size);
  if (wait !== undefined) node.waitMs = duration(wait);
  for (const key of ['x', 'y', 'w', 'h']) { if (node[key] == null) delete node[key]; else node[key] = round(node[key]); }
  return node;
}

// Where an address leads, as far as it says so by itself: its variable, or its host.
export function placeOf(address) {
  const value = String(address ?? '').trim();
  const [variable] = /^\{\{\s*[\w-]+\s*\}\}/.exec(value) || [];
  if (variable) return variable.replace(/\s/g, '');
  try { return new URL(value).origin.replace(/^ws/, 'http'); } catch { return value; }
}

// Goes round in a circle? → the names on it, or null.
function circle(nodes, links) {
  const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === 'done') return null;
    if (path.includes(id)) return [...path.slice(path.indexOf(id)), id];
    for (const link of links) if (link.from === id) { const found = visit(link.to, [...path, id]); if (found) return found; }
    state.set(id, 'done');
    return null;
  };
  for (const node of nodes) { const found = visit(node.id, []); if (found) return found.map((id) => nodes.find((item) => item.id === id).name || id); }
  return null;
}

// find: { test(reference), endpoint(reference) } → { id, name } or null. old: how it is
// stored now; a card whose test or endpoint is gone may stay as it was.
// → { value } or { problems: { 'nodes.0.test': '…' } }
export function normalize(input, find, old = null) {
  const problems = {};
  const { every, ...rest } = input;
  const raw = { ...rest, ...(every != null ? { everyMinutes: Math.round(duration(every) / 60_000) || every } : {}), ...(Array.isArray(input.nodes) ? { nodes: input.nodes.map(longNode) } : {}) };
  const { value, fields } = validate(schema, raw);
  if (fields) return { problems: fields };
  const before = new Map((old ? old.nodes : []).map((node) => [node.id, node]));
  // Never what every object has by itself, such as "constructor": much is looked up by id.
  const taken = new Set([...(value.nodes || []).map((node) => node.id).filter(Boolean), ...Object.getOwnPropertyNames(Object.prototype)]);
  const freeId = (base) => { let id = base; for (let n = 2; taken.has(id); n++) id = `${base}-${n}`; taken.add(id); return id; };
  const seen = new Set();
  const nodes = (value.nodes || []).map((node, i) => {
    const where = `nodes.${i}`;
    if (!node.kind) { problems[where] = 'Give one of: test, endpoint, place, note'; return node; }
    const place = Number.isFinite(node.x) && Number.isFinite(node.y) ? { x: node.x, y: node.y } : {};
    const size = node.kind === 'note' ? { ...(node.w ? { w: node.w } : {}), ...(node.h ? { h: node.h } : {}) } : {};
    const common = { kind: node.kind, ...place, ...size, ...(node.open === false ? { open: false } : {}) };
    let out;
    if (node.kind === 'note') out = { ...common, text: node.text || '', ...(node.color && node.color !== 'yellow' ? { color: node.color } : {}) };
    else if (node.kind === 'place') {
      const ref = placeOf(node.ref);
      if (!ref) problems[`${where}.place`] = 'Give an address, or a variable that has one such as {{baseUrl}}';
      out = { ...common, ref, ...(node.name ? { name: node.name } : {}) };
    } else {
      const found = node.ref && find[node.kind](node.ref);
      const kept = before.get(node.id);
      if (found) out = { ...common, ref: found.id, name: found.name };
      else if (kept && kept.kind === node.kind && kept.ref === node.ref) out = { ...common, ref: kept.ref, name: kept.name };
      else { problems[`${where}.${node.kind}`] = node.ref ? `There is no ${node.kind === 'test' ? 'test' : 'webhook or mock'} called "${node.ref}"` : 'Required'; out = { ...common, ref: '', name: '' }; }
      if (node.kind === 'test') Object.assign(out, node.values && Object.keys(node.values).length ? { values: node.values } : {}, node.waitMs ? { waitMs: node.waitMs } : {}, node.needs === 'any' ? { needs: 'any' } : {});
    }
    if (node.id && node.id in {}) problems[`${where}.id`] = 'Use another id';
    if (node.id && seen.has(node.id)) problems[`${where}.id`] = `"${node.id}" is used twice`;
    const id = node.id || freeId((node.kind === 'note' ? 'note' : slugify(out.name || out.ref) || node.kind).slice(0, 60));
    seen.add(id);
    return { id, ...out };
  });
  // Arrows may name a card by its id or by the test on it.
  const card = (reference) => nodes.find((node) => node.id === reference) || nodes.find((node) => node.kind === 'test' && (node.name || '').toLowerCase() === reference.toLowerCase());
  const links = [];
  for (const [i, link] of (value.links || []).entries()) {
    const [from, to] = [card(link.from), card(link.to)];
    for (const [key, node] of [['from', from], ['to', to]]) if (!node) problems[`links.${i}.${key}`] = `There is no card "${link[key]}"`; else if (node.kind !== 'test') problems[`links.${i}.${key}`] = 'Only tests run one after another';
    if (!from || !to) continue;
    const same = links.find((item) => item.from === from.id && item.to === to.id);
    if (same) same.when = link.when || 'passed'; else links.push({ from: from.id, to: to.id, when: link.when || 'passed' });
  }
  if (!Object.keys(problems).length) { const round_ = circle(nodes, links); if (round_) problems.links = `These would wait for each other: ${round_.join(' → ')}`; }
  if (Object.keys(problems).length) return { problems };
  return { value: { name: value.name.trim(), description: value.description || '', everyMinutes: value.everyMinutes ?? null, parallel: !!value.parallel, nodes, links } };
}

const spelled = (ms) => (ms % 60_000 === 0 ? `${ms / 60_000}m` : ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`);
// The way it is written in a file: names in place of ids. slugOf(id) names an endpoint.
export function short(workflow, slugOf, hide = null) {
  const taken = new Set();
  const nodes = workflow.nodes.map((node) => {
    const { id, kind, x, y } = node;
    // The id that would be made up anyway needs no mention.
    const usual = (kind === 'note' ? 'note' : slugify(node.name || node.ref) || kind).slice(0, 60);
    const plain = id === usual && !taken.has(usual);
    taken.add(id);
    return {
      ...(kind === 'note' ? { note: node.text } : kind === 'endpoint' ? { endpoint: slugOf(node.ref) || node.name } : kind === 'place' ? { place: node.ref, ...(node.name ? { name: node.name } : {}) } : { test: node.name }),
      ...(plain ? {} : { id }), ...(node.values ? { values: hide ? hide(node.values, node.name) : node.values } : {}), ...(node.waitMs ? { wait: spelled(node.waitMs) } : {}), ...(node.needs ? { needs: node.needs } : {}), ...(node.color ? { color: node.color } : {}),
      ...(Number.isFinite(x) ? { at: `${x}, ${y}` } : {}), ...(node.w && node.h ? { size: `${node.w}, ${node.h}` } : {}), ...(node.open === false ? { open: false } : {}),
    };
  });
  return {
    name: workflow.name, ...(workflow.description ? { description: workflow.description } : {}), ...(workflow.everyMinutes ? { every: spelled(workflow.everyMinutes * 60_000) } : {}), ...(workflow.parallel ? { parallel: true } : {}),
    nodes, ...(workflow.links.length ? { links: workflow.links.map(({ from, to, when }) => ({ from, to, ...(when === 'passed' ? {} : { when }) })) } : {}),
  };
}
