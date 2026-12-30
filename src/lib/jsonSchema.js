// Checks captured requests against a JSON Schema the person wrote. Patterns go
// through the same time limit as every other user-written expression.
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { regexProblem, regexTest } from './safeRegex.js';

const safeRegExp = Object.assign((pattern) => {
  const problem = regexProblem(pattern);
  if (problem) throw new Error(`Invalid pattern: ${problem}`);
  return { test: (input) => regexTest(pattern, input) };
}, { code: 'safeRegExp' });
const make = () => { const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true, code: { regExp: safeRegExp } }); addFormats.default(ajv, { mode: 'fast' }); return ajv; };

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
  if (validate(value)) return [];
  return validate.errors.slice(0, 20).map((e) => `${e.instancePath || '/'} ${e.message}${e.params && e.params.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
}
