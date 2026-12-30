// Runs user-written patterns with a time limit. A pathological pattern would
// otherwise block every listener; V8 can only interrupt it from a vm script.
import vm from 'node:vm';

const TIMEOUT_MS = 50;
const MAX_INPUT = 64 * 1024;
const script = new vm.Script('new RegExp(pattern).test(input)');
let context = null;

export function regexProblem(pattern) {
  if (String(pattern).length > 1000) return 'Pattern is too long';
  try { new RegExp(String(pattern)); return null; } catch (error) { return error.message; }
}

export function regexTest(pattern, input) {
  context ||= vm.createContext(Object.create(null));
  context.pattern = String(pattern);
  context.input = String(input).slice(0, MAX_INPUT);
  try { return script.runInContext(context, { timeout: TIMEOUT_MS }); }
  catch { return false; }
}
