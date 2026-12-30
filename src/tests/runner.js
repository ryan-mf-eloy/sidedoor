// Runs one test from the first step to the last: conditions, delays, retries,
// groups, checks, saved values and the clean-up that always happens.
import { TemplateError } from '../lib/template.js';
import { regexFind, regexProblem } from '../lib/safeRegex.js';
import { release } from '../ingest/forced.js';
import { CookieJar } from './cookies.js';
import { evaluateCheck, nameOf, read } from './checks.js';
import { StepError } from './errors.js';
import { ACTIONS, pause } from './steps.js';
import { MASK, SENSITIVE_NAME, Secrets, Variables } from './variables.js';

const CLEANUP_MS = 30_000;
const MAX_STEPS = 20_000;
const MAX_SHOWN = 300; // repetitions kept in the result of one group
const DEPTH = 8;

class Stopped extends Error {}
export const titleOf = (step) => step.name || {
  request: () => `${step.method} ${step.url}`, event: () => `Send ${[step.provider, step.event].filter(Boolean).join(' ') || 'an event'}`, expect: () => `${step.endpoint} receives ${step.exactly === 0 ? 'nothing' : 'a request'}`,
  mock: () => `${step.endpoint}: ${{ respond: `answer “${step.response}”`, fail: `fail ${step.times || 1}×`, remember: 'remember values', reset: 'start over' }[step.action]}`,
  wait: () => `Wait ${step.ms >= 1000 ? `${step.ms / 1000} s` : `${step.ms} ms`}`, set: () => `Set ${Object.keys(step.values).join(', ') || 'variables'}`, check: () => 'Check values', websocket: () => `WebSocket ${step.url}`, test: () => step.test, group: () => 'Group',
}[step.type]();

const filled = (check, run) => (check.value === undefined ? check : { ...check, path: check.path ? run.variables.text(check.path) : check.path, value: run.variables.value(check.value) });
const explain = (error, run) => {
  if (run.signal.aborted && error === run.signal.reason) return run.signal.reason.message || 'Stopped';
  if (error instanceof StepError || error instanceof TemplateError) return error.message;
  if (error && error.status && error.message) return error.message; // refused by the API
  return `Unexpected error: ${error && error.message || error}`;
};

function runChecks(step, outcome, run) {
  const checks = [...(outcome.checks || [])];
  const wanted = step.checks || [];
  const one = (check, subject) => { const found = evaluateCheck(filled(check, run), { ...subject, variables: run.variables.all() }); return SENSITIVE_NAME.test(check.path || '') && found.actual != null && typeof found.actual !== 'boolean' ? { ...found, actual: MASK, ...(found.message ? { message: `${nameOf(check)} has another value` } : {}) } : found; };
  // Without a check of its own, an error answer is not a success.
  if ((step.type === 'request' || step.type === 'event') && !wanted.some((check) => check.on === 'status') && !outcome.attempts) wanted.push({ on: 'status', op: '<', value: 400, implied: true });
  let shown = null;
  for (const check of wanted) {
    let result;
    const each = outcome.subjects && check.on !== 'result' && check.on !== 'variable' ? outcome.subjects : null;
    if (each) {
      let bad = 0;
      for (const item of each) { const found = one(check, item.subject); if (!found.passed) { bad++; result ||= found; shown ||= item; } }
      result ||= one(check, each[0].subject);
      if (bad) result = { ...result, message: `${bad} of ${each.length}: ${result.message}` };
    } else result = one(check, outcome.subject || {});
    if (!check.implied || !result.passed) checks.push(result);
  }
  return { checks, shown };
}

function saveValues(step, outcome, run, strict) {
  const saved = { ...(outcome.saved || {}) };
  for (const item of step.save || []) {
    let value = read(item, { ...outcome.subject, variables: run.variables.all() });
    if (item.match && value !== undefined) {
      const problem = regexProblem(item.match);
      if (problem) throw new StepError(`The pattern to save "${item.name}" is not valid: ${problem}`);
      value = regexFind(item.match, typeof value === 'object' ? JSON.stringify(value) : value);
    }
    if (value === undefined) { if (strict) throw new StepError(`Nothing to save as "${item.name}": ${nameOf(item)}${item.match ? ' has no match' : ' is missing'}`); continue; }
    run.variables.set(item.name, value);
    saved[item.name] = value;
  }
  for (const name of Object.keys(saved)) if (SENSITIVE_NAME.test(name)) { run.secrets.add(saved[name]); saved[name] = MASK; }
  return saved;
}

// A group or a reused test: what it did is in its children.
async function nested(step, run, at) {
  if (step.type === 'test') {
    const { name, definition } = run.resolveTest(run.variables.text(step.test));
    if (run.stack.includes(name)) throw new StepError(`"${name}" uses itself`);
    if (run.stack.length >= DEPTH) throw new StepError('Tests are nested too deeply');
    const inner = { ...run, stack: [...run.stack, name], variables: run.variables.child({}) };
    const given = run.variables.value(step.values || {});
    for (const [key, value] of Object.entries({ ...definition.variables, ...given })) inner.variables.values[key] = inner.variables.value(value);
    // What it saves is meant for the test that uses it.
    const own = new Set(Object.keys(inner.variables.values));
    const children = await runSteps(definition.steps, inner, `${at}.steps`);
    if (definition.cleanup.length) run.later.unshift({ steps: definition.cleanup, run: inner });
    for (const name of own) if (definition.variables[name] !== undefined && given[name] === undefined && run.variables.find(name) === undefined) run.variables.set(name, inner.variables.values[name]);
    return { children };
  }
  const repeats = step.each ? listOf(run.variables.value(step.each), step.each) : null;
  const count = repeats ? repeats.length : step.times || 1;
  if (count === 1 && !repeats) {
    if (!step.parallel) return { children: await runSteps(step.steps, run, `${at}.steps`) };
    return { children: await Promise.all(step.steps.map((child, i) => runStep(child, run, `${at}.steps.${i}`))) };
  }
  const children = [];
  let next = 0;
  let failed = 0;
  let left = 0;
  const worker = async () => {
    while (next < count && !(failed && !step.parallel)) {
      const i = next++;
      const scope = run.variables.child({ index: i, number: i + 1, ...(repeats ? { [step.as || 'item']: repeats[i] } : {}) });
      const results = await runSteps(step.steps, { ...run, variables: scope }, `${at}.steps`);
      const bad = results.some((item) => item.status === 'failed');
      if (bad) failed++;
      if (children.length < MAX_SHOWN || bad) children.push({ name: `${i + 1} of ${count}${repeats && typeof repeats[i] !== 'object' ? `: ${repeats[i]}` : ''}`, type: 'round', status: bad ? 'failed' : 'passed', at: i, durationMs: results.reduce((sum, item) => sum + (item.durationMs || 0), 0), children: results });
      else left++;
    }
  };
  await Promise.all(Array.from({ length: step.parallel ? Math.min(50, count) : 1 }, worker));
  children.sort((a, b) => a.at - b.at);
  return { children, summary: { rounds: count, failed, ...(left ? { notShown: left } : {}) } };
}
function listOf(value, text) {
  const list = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return value.split(',').map((item) => item.trim()).filter(Boolean); } })() : value;
  if (!Array.isArray(list)) throw new StepError(`"${text}" is not a list`);
  if (list.length > 1000) throw new StepError('A group repeats at most 1000 times');
  return list;
}
const firstFailure = (children) => { for (const child of children) { if (child.status !== 'failed') continue; return child.children ? firstFailure(child.children) || child : child; } return null; };

async function once(step, run, at) {
  let outcome;
  try {
    run.signal.throwIfAborted();
    outcome = ACTIONS[step.type] ? await ACTIONS[step.type](step, run) : await nested(step, run, at);
    // Whatever was still waiting when the time ran out reports the time, not itself.
    if (run.signal.aborted) throw run.signal.reason;
  } catch (error) { return { status: 'failed', ...(outcome && outcome.children ? { children: outcome.children } : {}), message: explain(error, run) }; }
  const { subject, subjects, checks: ownChecks, message, saved: _saved, children, ...shown } = outcome;
  const result = { ...shown, ...(children ? { children } : {}) };
  let failure = message;
  if (children) { const bad = firstFailure(children); if (bad) failure = `${bad.name}: ${bad.message || 'failed'}`; }
  try {
    if (subject || ownChecks) {
      const { checks, shown: failing } = runChecks({ ...step, checks: [...(step.checks || [])] }, outcome, run);
      if (failing) Object.assign(result, failing.show());
      if (checks.length) result.checks = checks;
      const bad = checks.filter((item) => !item.passed);
      failure ||= bad.length ? bad.map((item) => item.message).join('; ') : undefined;
    } else if (step.checks && step.checks.length && !failure) {
      const { checks } = runChecks({ ...step, checks: [...step.checks] }, { subject: {} }, run);
      result.checks = checks;
      const bad = checks.filter((item) => !item.passed);
      failure ||= bad.length ? bad.map((item) => item.message).join('; ') : undefined;
    }
    if (subject || (step.save && step.save.length && !failure)) { const saved = saveValues(step, outcome, run, !failure); if (Object.keys(saved).length) result.saved = saved; }
  } catch (error) { failure ||= explain(error, run); }
  return { ...result, status: failure ? 'failed' : 'passed', ...(failure ? { message: failure } : {}) };
}

async function runStep(step, run, at) {
  const base = { path: at, id: step.id, type: step.type, name: titleOf(step) };
  // Shown with the values that were used, when they are known by now.
  try { base.name = run.variables.text(base.name).slice(0, 300); } catch { /* the variable is reported by the step itself */ }
  const finish = (result) => { const done = run.secrets.clean({ ...base, ...result }); if (done.label && !step.name) done.name = done.label; delete done.label; run.report(done); return done; };
  if (step.enabled === false) return finish({ status: 'skipped', message: 'Turned off' });
  if (++run.counter.steps > MAX_STEPS) return finish({ status: 'failed', message: `A test runs at most ${MAX_STEPS} steps` });
  const started = Date.now();
  try {
    if (step.when) { const found = evaluateCheck(filled(step.when, run), { variables: run.variables.all() }); if (!found.passed) return finish({ status: 'skipped', message: `Only when: ${found.label}` }); }
    run.report({ ...base, name: run.secrets.clean(base.name), status: 'running' });
    if (step.delayMs) await pause(step.delayMs, run.signal);
  } catch (error) { return finish({ status: 'failed', durationMs: Date.now() - started, message: explain(error, run) }); }
  const until = step.retry ? Date.now() + step.retry.withinMs : 0;
  const every = step.retry && step.retry.everyMs || 500;
  let attempts = 0;
  let result;
  for (;;) {
    attempts++;
    result = await once(step, run, at);
    if (result.status === 'passed' || run.signal.aborted || Date.now() + every > until) break;
    try { await pause(every, run.signal); } catch { break; }
  }
  if (result.status === 'failed' && step.retry && attempts > 1) result.message = `${result.message} (tried ${attempts} times in ${step.retry.withinMs} ms)`;
  return finish({ startedAt: started, durationMs: Date.now() - started, ...(attempts > 1 ? { tries: attempts } : {}), ...result });
}

export async function runSteps(steps, run, at) {
  const results = [];
  let stopped = false;
  for (const [i, step] of steps.entries()) {
    if (stopped) { results.push({ path: `${at}.${i}`, id: step.id, type: step.type, name: run.secrets.clean(titleOf(step)), status: step.enabled === false ? 'skipped' : 'not_run' }); continue; }
    const result = await runStep(step, run, `${at}.${i}`);
    results.push(result);
    if (result.status === 'failed' && (!step.continueOnFailure || run.signal.aborted)) stopped = true;
  }
  return results;
}

// → { status, message, durationMs, steps, cleanup, variables }
// environment: [{ name, value, secret }]; overrides come last and win.
export async function runTest(ctx, definition, { workspaceId, environment = [], variables = {}, row = {}, resolveTest = () => { throw new StepError('There is no such test'); }, signal, onStep = () => {}, mayReach = () => {} }) {
  const started = Date.now();
  const secrets = new Secrets(environment.filter((item) => item.secret).map((item) => item.value));
  for (const [name, value] of Object.entries(variables)) if (SENSITIVE_NAME.test(name) || environment.some((item) => item.secret && item.name === name)) secrets.add(value);
  const scope = new Variables({ sidegate: `http://127.0.0.1:${ctx.ingestPort}` });
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Stopped(`The test took longer than ${definition.timeoutMs} ms`)), definition.timeoutMs);
  const run = {
    ctx, workspaceId, resolveTest, secrets, variables: scope, jar: new CookieJar(), mayReach, report: onStep, stack: [definition.name], counter: { steps: 0 }, later: [], touched: new Set(), seen: new Map(),
    signal: AbortSignal.any([timeout.signal, ...(signal ? [signal] : [])]),
    // Only what happens from here on counts.
    since: new Map(ctx.store.db.prepare('SELECT id, next_seq FROM endpoints WHERE workspace_id=?').all(workspaceId).map((ep) => [ep.id, ep.next_seq - 1])),
  };
  let steps = [];
  let message;
  try {
    // Later ones may use earlier ones: the environment, then the test, then its row.
    for (const [name, value] of [...environment.map((item) => [item.name, item.value]), ...Object.entries(definition.variables), ...Object.entries(row), ...Object.entries(variables)]) {
      try { scope.values[name] = scope.value(value); } catch (error) { throw new StepError(`Variable "${name}": ${error.message}`); }
      if (SENSITIVE_NAME.test(name)) secrets.add(scope.values[name]);
    }
    steps = await runSteps(definition.steps, run, 'steps');
  } catch (error) { message = explain(error, run); }
  clearTimeout(timer);
  const cleaning = { ...run, signal: AbortSignal.timeout(CLEANUP_MS) };
  const cleanup = [];
  // Every clean-up step gets its turn, whatever happened before it.
  for (const [i, step] of definition.cleanup.entries()) cleanup.push(await runStep(step, cleaning, `cleanup.${i}`));
  for (const later of run.later) for (const [i, step] of later.steps.entries()) cleanup.push(await runStep(step, { ...cleaning, variables: later.run.variables }, `cleanup.${definition.cleanup.length + i}`));
  for (const id of run.touched) release(ctx, id);
  const bad = message ? null : firstFailure(steps) || firstFailure(cleanup);
  const canceled = !!(signal && signal.aborted);
  return {
    status: canceled ? 'canceled' : message || bad ? 'failed' : 'passed', durationMs: Date.now() - started, steps, cleanup,
    ...(canceled ? { message: 'Stopped' } : message ? { message: secrets.clean(message) } : bad ? { message: `${bad.name}: ${bad.message || 'failed'}` } : {}),
  };
}
