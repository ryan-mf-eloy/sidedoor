// Checks captured requests against a JSON Schema the person wrote. Patterns go
// through the same time limit as every other user-written expression.
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { regexProblem, regexTest } from './safeRegex.js';

class SlowCheck extends Error {}
// Counted in work, not on the clock, which also passes while the computer does other things.
let begun = null;
const BUDGET_MS = 300;
const spent = () => { const { user, system } = process.threadCpuUsage(begun); return (user + system) / 1000; };
const stable = (value) => (Array.isArray(value) ? `[${value.map(stable).join(',')}]` : value && typeof value === 'object' ? `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}` : JSON.stringify(value));
const safeRegExp = Object.assign((pattern) => {
  const problem = regexProblem(pattern);
  if (problem) throw new Error(`Invalid pattern: ${problem}`);
  return { test: (input) => {
    // Many slow patterns add up, so one check has a time limit of its own.
    if (begun && spent() > BUDGET_MS) throw new SlowCheck();
    return regexTest(pattern, input);
  } };
}, { code: 'safeRegExp' });
const make = () => { const ajv = new Ajv2020({ strict: false,  validateFormats: true, code: { regExp: safeRegExp } }); addFormats.default(ajv, { mode: 'fast' });
  // The built-in check compares every pair of items.
  ajv.removeKeyword('uniqueItems');
  ajv.addKeyword({ keyword: 'uniqueItems', type: 'array', schemaType: 'boolean', validate: (on, items) => !on || new Set(items.map(stable)).size === items.length, error: { message: 'must not have repeated items' } });
  return ajv; };

const cache = new Map();
export function compile(schema) {
  const key = JSON.stringify(schema);
  if (!cache.has(key)) {
    // A fresh instance each time: two schemas may use the same $id.
    const validate = make().compile(schema);
    if (cache.size >= 200) cache.delete(cache.keys().next().value);
    cache.set(key, validate);
  }
  return cache.get(key);
}
export function schemaProblem(schema) { try { compile(schema); return null; } catch (error) { return String(error.message).slice(0, 300); } }

// → [] when valid, otherwise readable problems.
export function problemsWith(schema, value) {
  const validate = compile(schema);
  begun = process.threadCpuUsage();
  try { if (validate(value)) return []; }
  catch (error) { if (error instanceof SlowCheck || error instanceof RangeError) return ['the check took too long']; throw error; }
  finally { begun = null; }
  return validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}${e.params && e.params.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
}
