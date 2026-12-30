// What tests would call and which secrets they would use, told beforehand so that a
// person can decide. What turns out differently is stopped during the run (see
// service.js), so nothing depends on this being complete.
// api: { ctx, inside(workspaceId) }
import { ownAddress, reaches } from '../api/reach.js';
import { withScheme } from '../lib/target.js';
import { inOrder } from '../../public/core/board-plan.js';
import { hasCredentials } from './credentials.js';
import { allSteps, shortTest } from './definition.js';

export const UNKNOWN = 'an address that is only known during the run';
const MAX_LOOKS = 10_000;
const HOST = /^(?:[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3}|\[[\da-f:]+\])(?::\d+)?(?:\/\S*)?$/i;

const wordsOf = (expression) => String(expression).match(/[A-Za-z_][\w-]*/g) || [];
// Every word used in a template, anywhere in a value.
const inside = (value) => (typeof value === 'string' ? [...value.matchAll(/\{\{([^{}]*)\}\}/g)].flatMap(([, expression]) => wordsOf(expression)) : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => [...inside(key), ...inside(item)]) : []);
// Fills in what is a plain value. The rest stays a template.
const filler = (known, fixed = () => true) => function fill(value, depth = 0) {
  return String(value ?? '').replace(/\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g, (all, name) => (depth < 8 && Object.hasOwn(known, name) && typeof known[name] !== 'object' && fixed(name) ? fill(known[name], depth + 1) : all));
};
// Where an address leads once its host is known, or null while it is not.
function placesOf(text, api) {
  if (/\{\{/.test(text) && !/^(https?|wss?):\/\/[^/\\{}?#]+[/?#]/i.test(text)) return null;
  const url = text.replace(/^ws/i, 'http');
  try { if (!/^https?:$/.test(new URL(url).protocol)) return []; } catch { return []; } // refused before anything is sent
  return reaches(url, api);
}

// What a test leaves behind for the one that uses it: names, or '*' for anything.
function leaves(definition, resolve, seen = new Set()) {
  if (seen.has(definition.name)) return [];
  seen.add(definition.name);
  return [...allSteps(definition)].flatMap((step) => {
    const other = step.type === 'test' ? resolve(step.test) : null;
    return [...(step.save || []).map((item) => item.name), ...(step.type === 'set' ? Object.keys(step.values || {}) : []), ...(step.type === 'test' ? (other ? leaves(other, resolve, seen) : ['*']) : [])];
  });
}

// → { places, secrets, unset }: origins outside this computer, names of stored secrets,
// and variables an address needs that have no value.
// around: definition → { values, later } for a test on a card of a workflow: what the
// card gives it, and the names that tests before it may leave.
export function outlook(api, workspaceId, definitions, env, given = {}, around = new Map()) {
  const { store } = api.ctx.tests;
  const places = new Set();
  const used = new Set();
  const unset = new Set();
  const items = env ? env.variables : [];
  const secrets = new Set(items.filter((item) => item.secret).map((item) => item.name));
  const everySecret = () => { for (const name of secrets) used.add(name); };
  const home = `http://127.0.0.1:${api.ctx.ingestPort}`;
  const resolve = (name) => { if (/\{\{/.test(name)) return null; const found = store.get(name) || store.byName(workspaceId, name); return found && found.workspaceId === workspaceId ? found : null; };
  const endpoint = api.ctx.store.db.prepare('SELECT slug FROM endpoints WHERE workspace_id=? AND (slug=? OR id=? OR name=? COLLATE NOCASE)');
  let budget = MAX_LOOKS;

  // outer: what was there before this test; its own variables are only defaults.
  const look = (definition, { outer, values = {}, from: before, later: open }, stack) => {
    if (stack.includes(definition.name)) return;
    if (budget-- <= 0) { places.add(UNKNOWN); everySecret(); return; }
    const steps = [...allSteps(definition)].filter((step) => step.enabled !== false);
    const rows = definition.data && definition.data.length ? definition.data : [{}];

    // Which words lead to which. A name may have several values, so all of them count.
    const from = new Map([...before].map(([name, list]) => [name, new Set(list)]));
    const link = (object) => { for (const [name, value] of Object.entries(object)) { const list = inside(value); if (!list.length) continue; if (!from.has(name)) from.set(name, new Set()); for (const word of list) from.get(name).add(word); } };
    for (const object of [definition.variables, ...rows, values, given]) link(object);
    const reach = (name, seen = new Set()) => { if (secrets.has(name)) used.add(name); if (seen.has(name)) return; seen.add(name); for (const next of from.get(name) || []) reach(next, seen); };
    for (const name of inside(steps)) reach(name);

    // Whatever is saved on the way could be anything.
    const later = new Set([...open].filter((name) => !Object.hasOwn(values, name)));
    for (const name of leaves({ ...definition, steps, cleanup: [] }, resolve)) later.add(name);
    for (const step of steps) if (step.type === 'group' && (step.each || step.times)) for (const name of ['index', 'number', step.as || 'item']) later.add(name);
    for (const row of rows) {
      const known = { sidegate: home, ...definition.variables, ...Object.fromEntries(Object.entries(outer).filter(([name, value]) => value !== '' || !Object.hasOwn(definition.variables, name))), ...row, ...values, ...given };
      const fill = filler(known, (name) => Object.hasOwn(given, name) || !(later.has(name) || later.has('*')));
      const add = (address) => {
        let text = withScheme(fill(address).trim());
        if (text.startsWith('/')) { if (!known.baseUrl && !later.has('baseUrl')) { unset.add('baseUrl'); return; } text = fill('{{baseUrl}}').replace(/\/$/, '') + text; }
        const found = placesOf(text, api);
        if (found) { for (const place of found) places.add(place); return; }
        const missing = [...text.matchAll(/\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g)].map((match) => match[1]).find((name) => !later.has(name) && !later.has('*') && !Object.hasOwn(known, name));
        if (missing) unset.add(missing); else places.add(UNKNOWN);
      };
      // An address, or the name of an endpoint.
      const target = (value) => {
        const wanted = withScheme(fill(value).trim());
        if (/^(https?|wss?):|\{\{/i.test(wanted) || (/^\/./.test(wanted) && (known.baseUrl || later.has('baseUrl')))) return add(wanted);
        const name = wanted.replace(/^\//, '');
        const found = endpoint.get(workspaceId, name, name, name);
        if (found) add(`${home}/${found.slug}`);
      };
      for (const step of steps) {
        // The name of a variable may itself be put together.
        for (const item of [...(step.checks || []), ...(step.save || []), ...(step.when ? [step.when] : [])]) if (item.on === 'variable') { const path = fill(item.path); if (/\{\{/.test(path)) everySecret(); else for (const name of wordsOf(path)) reach(name); }
        if (step.type === 'request') add(step.url);
        if (step.type === 'event') target(step.to);
        if (step.type === 'websocket') target(step.url);
        if (step.type !== 'test') continue;
        const other = resolve(fill(step.test));
        if (!other) { if (/\{\{/.test(fill(step.test))) { places.add(UNKNOWN); everySecret(); } continue; }
        const passed = Object.fromEntries(Object.entries(step.values || {}).map(([name, value]) => [name, typeof value === 'string' ? fill(value) : value]));
        const loose = Object.keys(passed).filter((name) => typeof passed[name] === 'string' && /\{\{/.test(passed[name]));
        look(other, { outer: known, values: passed, from, later: new Set([...later, ...loose]) }, [...stack, definition.name]);
      }
    }
  };
  const base = new Map(items.filter((item) => !item.secret).map((item) => [item.name, inside(item.value)]));
  const outer = Object.fromEntries(items.map((item) => [item.name, item.value]));
  for (const definition of definitions) look(definition, { outer, from: base, later: [], ...around.get(definition) }, []);
  return { places: [...places], secrets: [...used], unset: [...unset] };
}

// The same for a workflow. alone: what its tests would do by themselves; more: what the
// values on its cards and the values handed on add to that, by card. A test that an agent
// wrote and that is given what another one made with a secret counts as using it.
export function workflowOutlook(api, { workspaceId, nodes, links }, env, given = {}, nodeIds = null) {
  const { store } = api.ctx.tests;
  const resolve = (name) => { const found = /\{\{/.test(name) ? null : store.byName(workspaceId, name); return found && found.workspaceId === workspaceId ? found : null; };
  const cards = inOrder(nodes, links).filter((node) => !nodeIds || nodeIds.includes(node.id)).map((node) => ({ node, test: store.get(node.ref) })).filter(({ test }) => test && test.workspaceId === workspaceId);
  const left = new Map();
  const made = new Map();
  const out = { places: new Set(), secrets: new Set(), unset: new Set(), more: {} };
  for (const { node, test } of cards) {
    const before = new Set(links.filter((link) => link.to === node.id).flatMap((link) => [...(left.get(link.from) || [])]));
    left.set(node.id, new Set([...before, ...leaves(test, resolve)]));
    const alone = outlook(api, workspaceId, [test], env, given);
    const from = links.filter((link) => link.to === node.id).map((link) => made.get(link.from)).filter(Boolean);
    const before_ = { secrets: new Set(from.flatMap((item) => [...item.secrets])), written: from.some((item) => item.written) };
    made.set(node.id, { secrets: new Set([...before_.secrets, ...alone.secrets]), written: before_.written || (!test.limits && hasCredentials(shortTest(test))) });
    const values = node.values || {};
    const whole = before.size || Object.keys(values).length ? outlook(api, workspaceId, [test], env, given, new Map([[test, { values, later: [...before] }]])) : alone;
    for (const key of ['places', 'secrets', 'unset']) for (const item of whole[key]) out[key].add(item);
    const more = { places: whole.places.filter((place) => !alone.places.includes(place)), secrets: whole.secrets.filter((name) => !alone.secrets.includes(name)) };
    if (test.limits) { for (const name of before_.secrets) if (!test.limits.secrets.includes(name) && !more.secrets.includes(name)) more.secrets.push(name); if (before_.written && !test.limits.credentials) more.written = true; }
    if (more.places.length || more.secrets.length || more.written) out.more[node.id] = more;
  }
  return { definitions: cards.map(({ test }) => test), places: [...out.places], secrets: [...out.secrets], unset: [...out.unset], more: out.more };
}

// Places outside this computer that stand in values, as addresses or names of hosts.
export function placesIn(values, api) {
  const known = Object.fromEntries(values.map((item) => [item.name, item.value]));
  const fill = filler(known);
  const out = new Set();
  const visit = (value) => {
    if (value && typeof value === 'object') { for (const item of Object.values(value)) visit(item); return; }
    const text = withScheme(fill(value).trim());
    const url = /^(https?|wss?):/i.test(text) || /^\{\{[^{}]*\}\}:\/\//.test(text) ? text : HOST.test(text) ? `http://${text}` : null;
    if (!url) return;
    // The address of all endpoints here says nothing yet: the steps do.
    const own = ownAddress(url.replace(/^ws/i, 'http'), api);
    if (own && !own.endpoint && /^[^:]+:\/*[^/]+\/?$/.test(url)) return;
    for (const place of placesOf(url, api) || [UNKNOWN]) out.add(place);
  };
  for (const item of values) visit(item.value);
  return [...out];
}
