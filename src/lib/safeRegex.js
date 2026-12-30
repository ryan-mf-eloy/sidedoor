// Runs user-written patterns with a time limit. A pathological pattern would
// otherwise block every listener; V8 can only interrupt it from a vm script.
import vm from 'node:vm';

const TIMEOUT_MS = 50;
const MAX_INPUT = 64 * 1024;
const script = new vm.Script('new RegExp(pattern).test(input)');
const finder = new vm.Script('(() => { const m = new RegExp(pattern).exec(input); return m ? JSON.stringify([m[0], m[1] ?? null]) : ""; })()');
let context = null;
const give = (pattern, input) => { context ||= vm.createContext(Object.create(null)); context.pattern = String(pattern); context.input = String(input).slice(0, MAX_INPUT); return context; };

// The limit is time on the clock, which also passes while the computer is busy with
// something else. A pattern that hardly had its turn is asked again; one that used the
// time up is slow, and is not.
const TRIES = 5;
function ask(question, pattern, input) {
  for (let left = TRIES; ; left--) {
    const before = process.threadCpuUsage();
    try { return question.runInContext(give(pattern, input), { timeout: TIMEOUT_MS }); } catch (error) {
      const { user, system } = process.threadCpuUsage(before);
      if (error.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT' || left <= 1 || (user + system) / 1000 > TIMEOUT_MS / 2) throw error;
    }
  }
}

export function regexProblem(pattern) {
  if (String(pattern).length > 1000) return 'Pattern is too long';
  try { new RegExp(String(pattern)); return null; } catch (error) { return error.message; }
}

export function regexTest(pattern, input) {
  try { return ask(script, pattern, input); }
  catch { return false; }
}

// true, false, or null when the pattern took too long to say.
export function regexAnswer(pattern, input) {
  try { return ask(script, pattern, input); }
  catch { return null; }
}

// The first group, or everything that matched; undefined when nothing did.
export function regexFind(pattern, input) {
  let found = '';
  try { found = ask(finder, pattern, input); } catch { /* too slow counts as no match */ }
  if (!found) return undefined;
  const [all, group] = JSON.parse(found);
  return group ?? all;
}
