// Mocks and webhooks as a file that can be kept in Git. Items are matched by
// slug, name and path, never by internal ids, so applying a file twice changes
// nothing. Credentials are written as ${VARIABLE} and read from the environment.
import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { slugify } from './ids.js';
import { parseDocument, ImportError } from './importers.js';
import { defaultAuth, defaultHmac, defaultRate, defaultForwardOptions } from '../store.js';
import { defaultRealtimeConfig } from './realtime.js';
import { defaultScenarioEvent } from './eventConfig.js';
import { exportTests, planTestChanges } from '../tests/config.js';
import { exportWorkflows, planWorkflowChanges } from '../workflows/config.js';

export const FORMAT = 1;
const SECRETS = { auth: ['token', 'pass'], signature: ['secret', 'previousSecret'] };

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Only what differs from the defaults is written.
const changed = (value, base) => Object.fromEntries(Object.entries(value || {}).filter(([k, v]) => v !== undefined && !same(v, base[k]) && String(v) !== String(base[k] ?? '')));
const compact = (value) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)));
// Marks a reference until the text around it has been escaped.
const REF = '\u0001';
const variableFor = (slug, ...parts) => `${REF}{SIDEGATE_${[slug, ...parts].join('_').replace(/[^a-z0-9]+/gi, '_').toUpperCase()}}`;

function hideSecrets(values, section, slug, extra = '') {
  const out = { ...values };
  for (const key of SECRETS[section]) if (out[key]) out[key] = variableFor(slug, extra, section, key).replace(/_{2,}/g, '_');
  return out;
}
const asJson = (text) => { try { const v = JSON.parse(text); return v && typeof v === 'object' && !/\d{16,}|\.\d*0[,}\]\s]/.test(text) ? v : text; } catch { return text; } };

function exportScenario(scenario, slug) {
  const defaultHeaders = { 'Content-Type': scenario.contentType };
  return compact({
    name: scenario.name, status: scenario.status, active: scenario.active || undefined, delay: scenario.delay || undefined,
    contentType: scenario.contentType === 'application/json' ? undefined : scenario.contentType, headers: same(scenario.headers, defaultHeaders) ? undefined : scenario.headers,
    body: asJson(scenario.body), behavior: scenario.behavior,
    callbacks: scenario.events.map((event) => {
      const base = defaultScenarioEvent();
      const { auth, hmac, origin, ...request } = event.request;
      return compact({
        name: event.name, enabled: event.enabled ? undefined : false, request: compact({ ...changed(request, base.request), url: request.url, auth: auth.enabled ? hideSecrets(changed(auth, base.request.auth), 'auth', slug, event.name) : undefined, signature: hmac.enabled ? hideSecrets(changed(hmac, base.request.hmac), 'signature', slug, event.name) : undefined }),
        schedule: changed(event.schedule, base.schedule),
      });
    }),
  });
}
// Rules name their scenario, so names must differ within a route.
function distinct(scenarios) {
  const seen = new Set();
  return scenarios.map((s) => { let { name } = s; for (let n = 2; seen.has(name); n++) name = `${s.name} (${n})`; seen.add(name); return { ...s, name }; });
}
const exportRule = (rule, scenarios) => compact({ when: rule.when, key: rule.key, op: rule.op, value: rule.value, then: (scenarios.find((s) => s.id === rule.then) || {}).name, enabled: rule.enabled ? undefined : false, conditions: rule.conditions });

export function exportConfig(store, workspaceId, only = null) {
  const endpoints = store.listEndpoints({ workspaceId }).reverse().filter((ep) => !only || ep.slug === only).map((ep) => {
    const { auth, hmac, rate, realtime, rules, ruleMatch } = ep.config;
    const route = (r) => compact({ name: r.name, methods: r.methods, path: r.path, pathMode: r.pathMode === 'exact' ? undefined : r.pathMode, mode: r.mode === 'single' ? undefined : r.mode, selection: Object.fromEntries(Object.entries(r.selection || {}).filter(([, v]) => v)), validation: r.validation, enabled: r.enabled ? undefined : false, scenarios: distinct(r.scenarios).map((s) => exportScenario(s, ep.slug)), rules: r.matchRules.map((m) => exportRule(m, distinct(r.scenarios))) });
    const out = {
      slug: ep.slug, name: ep.name, type: ep.type, protocol: ep.protocol === 'http' ? undefined : ep.protocol, project: ep.project ? ep.project.name : undefined,
      auth: auth.enabled ? hideSecrets(changed(auth, defaultAuth()), 'auth', ep.slug) : undefined, signature: hmac.enabled ? hideSecrets(changed(hmac, defaultHmac()), 'signature', ep.slug) : undefined,
      rate: rate.enabled ? changed(rate, defaultRate()) : undefined, retention: ep.retention || undefined,
    };
    if (ep.type === 'inspector' && ep.protocol === 'http') Object.assign(out, { validation: ep.validation || undefined, forwardTarget: ep.forward_target || undefined, forwardOptions: changed(ep.forwardOptions, defaultForwardOptions()), rules, ruleMatch: rules.length ? ruleMatch : undefined, answer: ep.answer ? { ...ep.answer, verifyToken: ep.answer.verifyToken ? variableFor(ep.slug, 'verify_token') : undefined } : undefined });
    if (ep.type === 'mock' && ep.protocol === 'http') {
      out.record = ep.record || undefined;
      out.routes = [route({ methods: ep.allowed_methods ? JSON.parse(ep.allowed_methods) : [ep.method], path: ep.path, pathMode: ep.path_mode, mode: ep.mode, selection: ep.selection, validation: ep.validation, enabled: true, scenarios: ep.scenarios, matchRules: ep.matchRules }), ...ep.routes.map(route)];
    }
    if (ep.protocol !== 'http') out.realtime = changed(realtime, defaultRealtimeConfig());
    if (ep.protocol === 'graphql') {
      out.sdl = store.getGraphqlSchema(ep.id).sdl;
      out.fixtures = store.listGraphqlFixtures(ep.id).map(({ name, operationName, operationType, variablesMatch, response, subscriptionEvents, delayMs, enabled }) => compact({ name, operationName, operationType: operationType === 'query' ? undefined : operationType, variablesMatch, response, subscriptionEvents, delayMs: delayMs || undefined, enabled: enabled ? undefined : false }));
    } else if (ep.protocol !== 'http' && ep.type === 'mock') {
      out.scripts = store.listRealtimeScripts(ep.id).map((s) => compact({ name: s.name, enabled: s.enabled ? undefined : false, connectActions: s.connectActions, steps: s.steps.map(({ match, actions }) => ({ match: compact(match), actions })) }));
    }
    return compact(out);
  });
  const variable = (...names) => variableFor(...names).replace(/_{2,}/g, '_').replace(/_\}$/, '}');
  const { environments, tests } = only ? {} : exportTests(store, workspaceId, variable);
  const workflows = only ? [] : exportWorkflows(store, workspaceId, variable);
  return { sidegate: FORMAT, endpoints: escapeReferences(endpoints), ...(environments ? { environments: escapeReferences(environments) } : {}), ...(tests ? { tests: escapeReferences(tests) } : {}), ...(workflows.length ? { workflows: escapeReferences(workflows) } : {}) };
}

// "${NAME}" in a body is text, not a reference: it is written as "$${NAME}".
function escapeReferences(value) {
  if (typeof value === 'string') return value.replace(/\$(?=\{[A-Z0-9_]+\})/g, '$$$$').replaceAll(`${REF}{`, '${');
  if (Array.isArray(value)) return value.map(escapeReferences);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, escapeReferences(v)]));
  return value;
}

export const toYaml = (doc) => YAML.stringify(doc, { lineWidth: 0 });

export function readConfig(text) {
  const doc = typeof text === 'string' ? parseDocument(text) : text;
  const format = doc && (doc.sidegate ?? doc.sidedoor);   // files written under the old name
  if (format == null) throw new ImportError('Not a Sidegate file: it must start with "sidegate: 1"');
  if (format !== FORMAT) throw new ImportError(`This file uses format ${format}; this version reads format ${FORMAT}`);
  for (const key of ['endpoints', 'environments', 'tests', 'workflows']) if (doc[key] != null && !Array.isArray(doc[key])) throw new ImportError(`"${key}" must be a list`);
  if (!doc.endpoints && !doc.environments && !doc.tests && !doc.workflows) throw new ImportError('The file has no "endpoints" and no "tests"');
  // Tests alone may be kept in a file of their own.
  doc.hasEndpoints = !!doc.endpoints;
  doc.endpoints ||= [];
  const seen = new Set();
  for (const [i, ep] of doc.endpoints.entries()) {
    if (!ep || typeof ep !== 'object') throw new ImportError(`endpoints[${i}] is not an object`);
    if (!ep.slug || slugify(ep.slug) !== ep.slug) throw new ImportError(`endpoints[${i}] needs a slug of lowercase letters, numbers and hyphens`);
    if (seen.has(ep.slug)) throw new ImportError(`The slug "${ep.slug}" appears twice`);
    seen.add(ep.slug);
    if (!['inspector', 'mock'].includes(ep.type)) throw new ImportError(`${ep.slug}: type must be inspector or mock`);
    if (ep.type === 'mock' && !ep.protocol && !(Array.isArray(ep.routes) && ep.routes.length)) throw new ImportError(`${ep.slug}: a mock needs at least one route`);
  }
  return doc;
}

// Replaces ${NAME} from the environment. Names that are not set are reported; a
// value that is nothing but such a name becomes UNSET, so that a stored secret can
// be kept instead of being emptied.
export const UNSET = '\u0002unset';
export function clearUnset(value) {
  if (value === UNSET) return '';
  if (Array.isArray(value)) return value.map(clearUnset);
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clearUnset(v)])) : value;
}
// gap(name): what stands for a missing one, also in the middle of a text.
export function fillVariables(value, env, missing, gap = null) {
  if (typeof value === 'string') {
    const only = /^\$\{([A-Z0-9_]+)\}$/.exec(value);
    if (only && env[only[1]] === undefined) { missing.add(only[1]); return gap ? gap(only[1]) : UNSET; }
    return value.replace(/\$\$(?=\{[A-Z0-9_]+\})|\$\{([A-Z0-9_]+)\}/g, (whole, name) => { if (name === undefined) return '$'; if (env[name] === undefined) { missing.add(name); return gap ? gap(name) : ''; } return env[name]; });
  }
  if (Array.isArray(value)) return value.map((v) => fillVariables(v, env, missing, gap));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillVariables(v, env, missing, gap)]));
  return value;
}

// What applying the file would do, by endpoint.
export function diffConfig(store, workspaceId, doc, { prune = false, env = {} } = {}) {
  const current = new Map(exportConfig(store, workspaceId).endpoints.map((ep) => [ep.slug, ep]));
  const normal = (v) => JSON.stringify(sortKeys(v));
  const missing = new Set();
  const out = { create: [], update: [], unchanged: [], remove: [] };
  for (const ep of doc.endpoints) {
    const now = current.get(ep.slug);
    const filled = fillVariables(ep, env, missing);
    if (!now) out.create.push({ slug: ep.slug, name: ep.name });
    else {
      const keys = [...new Set([...Object.keys(now), ...Object.keys(ep)])].filter((k) => normal(now[k]) !== normal(ep[k]));
      // A file may be written in other words than an export (defaults left out,
      // other variable names). What was applied before, and untouched since, is
      // recognised by fingerprint.
      const row = store.getEndpointBySlug(ep.slug);
      const applied = row && row.applied ? JSON.parse(row.applied) : {};
      const known = applied.file === fingerprint(filled) && applied.current === fingerprint(now);
      if (keys.length && !known) out.update.push({ slug: ep.slug, name: ep.name, changes: keys }); else out.unchanged.push({ slug: ep.slug });
    }
    current.delete(ep.slug);
  }
  if (prune && doc.hasEndpoints !== false) out.remove = [...current.values()].map((ep) => ({ slug: ep.slug, name: ep.name }));
  const tests = testChanges(store, workspaceId, doc, { prune, env, missing });
  const workflows = workflowChanges(store, workspaceId, doc, { prune, env, missing });
  for (const key of ['create', 'update', 'unchanged', 'remove']) out[key].push(...[...tests[key], ...workflows[key]].map(({ apply: _apply, request: _request, ...item }) => item));
  out.problems = [...tests.problems, ...workflows.problems];
  out.missingVariables = [...missing];
  return out;
}
// Marks that JSON leaves as they are, with the name of what is missing.
const GAP = /\ue000\w+\ue000/;
const clearGaps = (value) => (typeof value === 'string' ? value.replace(new RegExp(GAP, 'g'), '') : Array.isArray(value) ? value.map(clearGaps) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clearGaps(v)])) : value);
const filling = (env, missing) => ({ fill: (value) => fillVariables(value, env, missing, (name) => `\ue000${name}\ue000`), gap: GAP, clear: clearGaps });
export const testChanges = (store, workspaceId, doc, { prune = false, env = {}, missing = new Set() } = {}) => planTestChanges(store, workspaceId, doc, filling(env, missing), { prune });
export const workflowChanges = (store, workspaceId, doc, { prune = false, env = {}, missing = new Set() } = {}) => planWorkflowChanges(store, workspaceId, doc, filling(env, missing), { prune });
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(sortKeys(value))).digest('hex');
export function markApplied(store, workspaceId, entries) {
  const current = new Map(exportConfig(store, workspaceId).endpoints.map((ep) => [ep.slug, ep]));
  for (const ep of entries) store.setApplied(ep.slug, { file: fingerprint(ep), current: fingerprint(current.get(ep.slug)) });
}
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  return v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
}
