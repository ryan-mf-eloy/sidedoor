// Tests and environments in sidegate.yaml. Matched by name; applying a file twice
// changes nothing.
import { normalize, shortTest } from './definition.js';
import { readEnvironment } from './importers.js';
import { TestStore } from './store.js';
import { hideCredentials } from './credentials.js';

const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const canonical = (value) => JSON.stringify(sorted(value));
const describe = (problems) => Object.entries(problems).slice(0, 5).map(([where, message]) => `${where}: ${message}`).join('; ');

// variable(…names) writes the reference that stands for a secret.
export function exportTests(store, workspaceId, reference) {
  const tests = new TestStore(store);
  // Names in other alphabets may leave nothing to tell two references apart.
  const taken = new Map();
  const variable = (...names) => { const text = reference(...names); const n = (taken.get(text) || 0) + 1; taken.set(text, n); return n === 1 ? text : text.replace(/\}$/, `_${n}}`); };
  const environments = tests.environments(workspaceId).map((env) => {
    const pick = (secret) => env.variables.filter((item) => !!item.secret === secret);
    const secrets = Object.fromEntries(pick(true).map((item) => [item.name, variable('env', env.name, item.name)]));
    return { name: env.name, variables: Object.fromEntries(pick(false).map((item) => [item.name, item.value])), ...(Object.keys(secrets).length ? { secrets } : {}) };
  });
  const list = tests.list(workspaceId).map((test) => hideCredentials(shortTest(test), (path) => variable('test', test.name, ...path)));
  return { ...(environments.length ? { environments } : {}), ...(list.length ? { tests: list } : {}) };
}

// A credential whose variable is not set stays as it is stored.
const keepStored = (value, old, unset) => {
  if (value === unset) return old ?? value;
  if (Array.isArray(value)) return value.map((item, i) => keepStored(item, Array.isArray(old) ? old[i] : undefined, unset));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, keepStored(item, old && typeof old === 'object' ? old[key] : undefined, unset)])) : value;
};

// The file as it would be stored, with everything that is wrong in it.
function wanted(doc, { fill, unset, clear }, tests, workspaceId) {
  const problems = [];
  const environments = [];
  const definitions = [];
  const seen = new Set();
  const once = (kind, name) => { const key = `${kind} ${String(name).toLowerCase()}`; if (seen.has(key)) problems.push({ slug: `${kind} "${name}"`, error: 'This name appears twice in the file' }); seen.add(key); return true; };
  for (const [i, raw] of (doc.environments || []).entries()) {
    if (!raw || typeof raw !== 'object' || !raw.name) { problems.push({ slug: `environments[${i}]`, error: 'needs a name' }); continue; }
    const env = readEnvironment(fill(raw));
    if (env.variables.some((item) => !item || typeof item !== 'object' || typeof item.name !== 'string')) { problems.push({ slug: `environment "${env.name}"`, error: 'Every variable needs a name' }); continue; }
    once('environment', env.name);
    const old = tests.environmentByName(workspaceId, env.name);
    // A secret whose variable is not set stays as it is stored. Where there is none it
    // is left out, so that a test that needs it says so instead of sending nothing.
    env.variables = env.variables.map((item) => (item.value === unset ? { ...item, value: ((old && old.variables.find((v) => v.name === item.name)) || {}).value } : item)).filter((item) => item.value !== undefined);
    const bad = env.variables.find((item) => !/^[A-Za-z_][\w-]*$/.test(item.name));
    if (bad) { problems.push({ slug: `environment "${env.name}"`, error: `"${bad.name}": use letters, numbers, _ and -, starting with a letter` }); continue; }
    environments.push({ env, old });
  }
  for (const [i, raw] of (doc.tests || []).entries()) {
    const before = raw && typeof raw.name === 'string' ? tests.byName(workspaceId, raw.name) : null;
    const { value, problems: found } = normalize(clear(keepStored(fill(raw), before && shortTest(before), unset)));
    if (found) { problems.push({ slug: `test ${raw && raw.name ? `"${raw.name}"` : `number ${i + 1}`}`, error: describe(found) }); continue; }
    once('test', value.name);
    definitions.push({ value, old: tests.byName(workspaceId, value.name) });
  }
  return { environments, definitions, problems };
}

export function planTestChanges(store, workspaceId, doc, tools, { prune = false } = {}) {
  const tests = new TestStore(store);
  const found = wanted(doc, tools, tests, workspaceId);
  const out = { create: [], update: [], unchanged: [], remove: [], problems: found.problems };
  const put = (kind, name, old, before, after, apply) => {
    const item = { slug: `${kind} "${name}"`, name, kind };
    if (!old) out.create.push({ ...item, apply });
    else {
      const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => canonical(before[key]) !== canonical(after[key]));
      if (keys.length) out.update.push({ ...item, changes: keys, apply }); else out.unchanged.push(item);
    }
  };
  const flat = (env) => ({ variables: env.variables.map(({ name, value, secret }) => ({ name, value, ...(secret ? { secret: true } : {}) })) });
  // A file has the secrets in a list of their own; their place says nothing.
  const inOrder = (env) => ({ variables: [...flat(env).variables].sort((a, b) => (a.name < b.name ? -1 : 1)) });
  for (const { env, old } of found.environments) put('environment', env.name, old, old ? inOrder(old) : null, inOrder(env), () => (old ? tests.updateEnvironment(old.id, { name: old.name, ...flat(env) }) : tests.createEnvironment(workspaceId, { name: env.name, ...flat(env) })));
  for (const { value, old } of found.definitions) put('test', value.name, old, old ? shortTest(old) : null, shortTest(value), () => (old ? tests.update(old.id, { ...value, name: value.name }) : tests.create(workspaceId, value)));
  if (prune) {
    // Only of the kinds the file speaks about.
    if (doc.environments) for (const env of tests.environments(workspaceId)) if (!found.environments.some((item) => item.old && item.old.id === env.id)) out.remove.push({ slug: `environment "${env.name}"`, name: env.name, kind: 'environment', apply: () => tests.removeEnvironment(env.id) });
    if (doc.tests) for (const test of tests.list(workspaceId)) if (!found.definitions.some((item) => item.old && item.old.id === test.id)) out.remove.push({ slug: `test "${test.name}"`, name: test.name, kind: 'test', apply: () => tests.remove(test.id) });
  }
  return out;
}
