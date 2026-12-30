// Field extraction + operator evaluation for mock scenario rules and webhook
// forwarding rules.
import { getHeader } from './hmac.js';
import { getPath } from './json.js';
import { regexTest } from './safeRegex.js';

export const RULE_FIELDS = ['header', 'body', 'query', 'method', 'path', 'params', 'state'];
export const RULE_OPS = ['equals', '≠', 'ne', 'not_equal', 'contains', 'exists', 'regex', 'not_exists', 'not_regex', '>', '<'];

// Extract a value from the request context for a given field/key.
// ctx: { method, path, headers, query, bodyObj }
export function extractField(field, key, ctx) {
  switch (field) {
    case 'header': return getHeader(ctx.headers, key);
    case 'query': return ctx.query ? ctx.query[key] : undefined;
    // items[0].id is the same as items.0.id
    case 'body': return getPath(ctx.bodyObj, key && key.includes('[') ? key.replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '') : key);
    case 'params': return ctx.params ? ctx.params[key] : undefined;
    case 'state': {
      const name = ctx.render && key.includes('{{') ? ctx.render(key) : key;
      return ctx.state && Object.hasOwn(ctx.state, name) ? ctx.state[name] : getPath(ctx.state, name);
    }
    case 'method': return ctx.method;
    case 'path': return ctx.path;
    default: return undefined;
  }
}

// Values come from strangers: an object may even break String() and Number().
const str = (v) => (v && typeof v === 'object' ? JSON.stringify(v) : String(v));
// Only what is really a number can be compared as one: not a missing or empty value.
const num = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN);

export function compareOp(op, actual, expected) {
  // A repeated query or form field matches when any of its values does.
  if (Array.isArray(actual) && !op.endsWith('exists') && actual.every((v) => v == null || typeof v !== 'object')) {
    const negated = op === '≠' || op === 'ne' || op === 'not_equal' || op === 'not_regex';
    return negated ? actual.every((v) => compareOp(op, v, expected)) : actual.some((v) => compareOp(op, v, expected));
  }
  const a = actual;
  const e = expected;
  switch (op) {
    case 'equals': return a !== undefined && str(a) === String(e);
    case '≠':
    case 'ne':
    case 'not_equal': return str(a) !== String(e);
    case 'contains': return a != null && str(a).includes(String(e));
    case 'exists': return a != null && a !== '';
    case 'not_exists': return a == null || a === '';
    case 'not_regex': return !regexTest(e, a == null ? '' : str(a));
    case 'regex':
      return regexTest(e, a == null ? '' : str(a));
    case '>': return num(a) > Number(e);
    case '<': return num(a) < Number(e);
    default: return false;
  }
}

// Evaluate a single rule ({ when|field, key, op, value }) against the context.
const WHOLE = new Set(['equals', '==', '=', '!=', '≠', 'ne', 'not_equal', 'exists', 'not_exists']);
export function matchRule(rule, seen) {
  const ctx = seen.partial && !WHOLE.has(rule.op) ? { ...seen, ...seen.partial } : seen;
  const field = rule.when || rule.field;
  const actual = extractField(field, rule.key, ctx);
  return compareOp(rule.op, actual, rule.value);
}

// Mock scenario resolution: first match_rule (top-to-bottom) whose condition
// holds selects its `then` scenario id. Returns { scenarioId, ruleId } or null.
export function resolveScenarioRule(rules, ctx) {
  for (const r of rules || []) {
    if (r.enabled === false) continue;
    // Further conditions join the first one: all must hold, or any, as chosen.
    const extra = r.conditions && r.conditions.items || [];
    const holds = !extra.length ? matchRule(r, ctx)
      : r.conditions.match === 'any' ? [r, ...extra].some((c) => matchRule(c, ctx)) : [r, ...extra].every((c) => matchRule(c, ctx));
    if (r.then && holds) return { scenarioId: r.then, ruleId: r.id };
  }
  return null;
}

// Webhook forwarding: choose the winning rule.
// mode 'any' -> first enabled rule whose condition matches.
// mode 'all' -> if every enabled rule matches, the first enabled rule wins.
export function evaluateForwarding(rules, mode, ctx) {
  const enabled = (rules || []).filter((r) => r.enabled !== false);
  if (!enabled.length) return null;
  if (mode === 'all') {
    return enabled.every((r) => matchRule(r, ctx)) ? enabled[0] : null;
  }
  for (const r of enabled) {
    if (matchRule(r, ctx)) return r;
  }
  return null;
}
