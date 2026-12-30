// Runs one test from the first step to the last: conditions, delays, retries,
// groups, checks, saved values and the clean-up that always happens.
import { TemplateError } from '../lib/template.js';
import { regexFind, regexProblem } from '../lib/safeRegex.js';
import { release } from '../ingest/forced.js';
import { CookieJar } from './cookies.js';
import { LIMITS } from './definition.js';
import { evaluateCheck, nameOf, read } from './checks.js';
import { StepError } from './errors.js';
import { ACTIONS, pause } from './steps.js';
import { isCredentialName } from './names.js';
import { Secrets, Variables, shownValue } from './variables.js';

const CLEANUP_MS = 30_000;
const MAX_STEPS = 20_000;
const MAX_SHOWN = 300; // repetitions kept in the result of one group
const DEPTH = 8;
const KEPT_BYTES = 6 * 1024 * 1024; // of requests and answers, for one test

class Stopped extends Error {}
// The others were done, so this one was not needed any more. That is no failure.
class Ended extends Error {}
export const titleOf = (step) => step.name || {
  request: () => `${step.method} ${step.url}`, event: () => `Send ${[step.provider, step.event].filter(Boolean).join(' ') || 'an event'}`, expect: () => `${step.endpoint} receives ${step.exactly === 0 ? 'nothing' : 'a request'}`,
  mock: () => `${step.endpoint}: ${{ respond: `answer “${step.response}”`, fail: `fail ${step.times || 1}×`, remember: 'remember values', reset: 'start over' }[step.action]}`,
  wait: () => `Wait ${step.ms >= 1000 ? `${step.ms / 1000} s` : `${step.ms} ms`}`, set: () => `Set ${Object.keys(step.values).join(', ') || 'variables'}`, check: () => 'Check values', websocket: () => `WebSocket ${step.url}`, test: () => step.test, group: () => (step.each ? `For each of ${typeof step.each === 'string' ? step.each : JSON.stringify(step.each)}` : step.times > 1 ? `Repeat ${step.times}×` : step.parallel ? 'At the same time' : 'In order'),
}[step.type]();

const located = (item, run) => (item.path && item.path.includes('{{') ? { ...item, path: run.variables.text(item.path) } : item);
const filled = (check, run) => ({ ...located(check, run), ...(check.value === undefined ? {} : { value: run.variables.value(check.value) }) });
// A name that is almost another one is more likely a slip than something missing.
function withHint(message, run) {
  const [, name] = /^(?:Variable "[^"]*": )?"([A-Za-z_][\w-]*)" has no value$/.exec(message) || [];
  const near = name && run.variables.near(name);
  return near ? `${message}. There is "${near}"` : message;
}
const explain = (error, run) => {
  if (run.signal.aborted && error === run.signal.reason) return run.signal.reason.message || 'Stopped';
  if (error instanceof StepError || error instanceof TemplateError) return withHint(error.message, run);
  if (error && error.status && error.message) return error.message; // refused by the API
  return `Unexpected error: ${error && error.message || error}`;
};
const broken = (error, run) => ({ status: run.signal.aborted && run.signal.reason instanceof Ended ? 'canceled' : 'failed', message: explain(error, run) });
// What a check may tell about a value: no credentials, whole or in part.
const teller = (run) => (value, path) => run.secrets.clean(shownValue(value, path));
const judge = (check, subject, run) => evaluateCheck(filled(check, run), { ...subject, find: (name) => run.variables.find(name) }, teller(run));

const usesResult = (check) => check.on === 'result' || check.on === 'variable';
// Without a check of its own, an error answer is not a success.
const wantedChecks = (step) => [...(step.checks || []), ...((step.type === 'request' || step.type === 'event') && !(step.checks || []).some((check) => check.on === 'status') ? [{ on: 'status', op: '<', value: 400, implied: true }] : [])];

// Many answers to one step are looked at one by one and then forgotten. The first
// that fails is kept, to be shown.
function eachAnswer(wanted, run) {
  const checks = wanted.filter((check) => !usesResult(check));
  const tally = checks.map(() => ({ bad: 0, first: null, failing: null }));
  let seen = 0;
  return {
    look(subject) {
      seen++;
      let ok = true;
      checks.forEach((check, i) => { const found = judge(check, subject, run); tally[i].first ||= found; if (!found.passed) { ok = false; tally[i].bad++; tally[i].failing ||= found; } });
      return ok;
    },
    results: () => new Map(checks.map((check, i) => [check, tally[i].bad ? { ...tally[i].failing, message: `${tally[i].bad} of ${seen}: ${tally[i].failing.message}` } : tally[i].first])),
  };
}

function runChecks(wanted, outcome, run) {
  const checks = [...(outcome.checks || [])];
  for (const check of wanted) {
    // Repeated events have a rule of their own for what counts as accepted.
    if (check.implied && outcome.attempts) continue;
    const result = (outcome.each && outcome.each.get(check)) || judge(check, outcome.subject || {}, run);
    if (!check.implied || !result.passed) checks.push(result);
  }
  return checks;
}

function saveValues(step, outcome, run, strict) {
  const saved = {};
  for (const [name, value] of Object.entries(outcome.saved || {})) saved[name] = value;
  for (const raw of step.save || []) {
    const item = located(raw, run);
    let [value, doubtful] = run.variables.trace(() => read(item, { ...outcome.subject, find: (name) => run.variables.find(name) }));
    doubtful ||= !!outcome.own;
    if (item.match && value !== undefined) {
      const problem = regexProblem(item.match);
      if (problem) throw new StepError(`The pattern to save "${item.name}" is not valid: ${problem}`);
      value = regexFind(item.match, typeof value === 'object' ? JSON.stringify(value) : value);
    }
    if (value === undefined) { if (strict) throw new StepError(`Nothing to save as "${item.name}": ${nameOf(item)}${item.match ? ' has no match' : ' is missing'}`); continue; }
    if (isCredentialName(item.path || '')) run.secrets.add(value);
    // Too long for a number, so it is kept as text, but sent as it came.
    if (typeof value === 'string' && /^-?\d{16,}$/.test(value) && new RegExp(`(?<!["\\d.])${value}(?!["\\d.])`).test(outcome.subject && outcome.subject.text || '')) run.variables.numbers.add(value);
    run.variables.set(item.name, value, { doubtful });
    saved[item.name] = value;
  }
  return Object.fromEntries(Object.entries(saved).map(([name, value]) => [name, shownValue(value, name)]));
}

// Secrets that what comes next may not use, neither by name nor inside other values.
function withhold(layer, stored, { allowed, why }, { named = true } = {}) {
  const denied = Object.assign(new Secrets(), { why });
  for (const { name, value } of stored) if (!allowed.includes(name)) { if (named) layer.withhold(name, why(name)); denied.add(value); }
  if (denied.values.size) layer.denied = denied;
}

// A group or a reused test: what it did is in its children.
async function nested(step, run, at) {
  if (step.type === 'test') {
    const { name, definition, bound } = run.resolveTest(run.variables.text(step.test));
    if (run.stack.includes(name)) throw new StepError(`"${name}" uses itself`);
    if (run.stack.length >= DEPTH) throw new StepError('Tests are nested too deeply');
    // Its own variables are defaults here too: what is already known wins, unless it is
    // what this very test left behind when it was used before.
    const given = new Variables(run.variables).write(Object.fromEntries(Object.entries(definition.variables).filter(([key]) => !run.variables.knows(key) || run.variables.leftBy(key) === name)));
    for (const [key, input] of Object.entries(step.values || {})) { const [value, doubtful] = run.variables.trace(() => run.variables.value(input)); given.put(key, value); if (doubtful) given.meta[key] = { doubtful }; }
    if (bound && bound.secrets) withhold(given, run.stored, bound.secrets);
    const kept = new Variables(given, { keeps: true });
    given.home = kept;
    const inner = { ...run, stack: [...run.stack, name], variables: kept, ...(bound ? { narrow: true, mayReach: (url) => { run.mayReach(url); bound.mayReach(url); } } : {}) };
    const children = await runSteps(definition.steps, inner, `${at}.steps`);
    if (definition.cleanup.length) run.later.unshift({ steps: definition.cleanup, run: inner });
    // What it saved is meant for the test that uses it.
    for (const [key, value] of Object.entries(kept.values)) run.variables.set(key, value, { doubtful: !!bound || !!(kept.meta[key] && kept.meta[key].doubtful), by: name });
    return { children };
  }
  const began = Date.now();
  const [list, doubtful] = step.each ? run.variables.trace(() => run.variables.value(step.each)) : [];
  const repeats = step.each ? listOf(list, step.each) : null;
  const count = repeats ? repeats.length : step.times || 1;
  const verdict = (tally, children, more = {}) => ({ children, verdict: step.parallel ? judgeAll(step.passes, tally, children) : undefined, subject: { time: Date.now() - began, result: tally }, ...more });
  if (count === 1 && !repeats) {
    if (!step.parallel) { const children = await runSteps(step.steps, run, `${at}.steps`); return verdict(tallyOf(children), children); }
    // Each has cookies and values of its own, so that two people can sign in at once. A
    // value that one saves can be used by the others as soon as it is there.
    const lanes = step.steps.map(() => ({ variables: new Variables(run.variables, { keeps: true, echo: run.variables }), jar: run.jar.copy() }));
    const before = run.jar.copy();
    const children = await together(step, step.steps.length, run, step.steps.length, (i, signal) => runStep(step.steps[i], { ...run, ...lanes[i], signal }, `${at}.steps.${i}`));
    // What they leave does not depend on which was faster: the last one written counts.
    for (const { variables, jar } of lanes) { for (const [name, value] of Object.entries(variables.values)) run.variables.set(name, value, variables.meta[name]); run.jar.learn(before, jar); }
    return verdict(tallyOf(children), children.map((child, i) => child || notRun(step.steps[i], run, `${at}.steps.${i}`)));
  }
  const children = [];
  const rounds = [];
  const tally = { passed: 0, failed: 0, stopped: 0 };
  let left = 0;
  const round = async (i, signal) => {
    const started = Date.now();
    // Rounds that run together must not find each other's values and sessions.
    const scope = new Variables(run.variables, { keeps: !!step.parallel });
    for (const [name, value] of Object.entries({ index: i, number: i + 1, ...(repeats ? { [step.as || 'item']: repeats[i] } : {}) })) scope.put(name, value);
    if (doubtful) scope.meta[step.as || 'item'] = { doubtful };
    if (step.parallel) rounds[i] = scope;
    const results = await runSteps(step.steps, { ...run, signal, variables: scope, ...(step.parallel ? { jar: run.jar.copy() } : {}) }, `${at}.steps`);
    const status = ['failed', 'canceled'].find((bad) => results.some((item) => item.status === bad)) || 'passed';
    tally[{ canceled: 'stopped' }[status] || status]++;
    if (children.length < MAX_SHOWN || (status === 'failed' && tally.failed <= MAX_SHOWN)) children.push({ name: run.secrets.clean(`${i + 1} of ${count}${repeats && typeof repeats[i] !== 'object' ? `: ${repeats[i]}` : ''}`), type: 'round', status, at: i, startedAt: started, durationMs: Date.now() - started, children: results });
    else left++;
    return { status };
  };
  if (step.parallel) await together(step, count, run, LIMITS.concurrency, round);
  else for (let i = 0; i < count && !tally.failed && !run.signal.aborted; i++) await round(i, run.signal);
  // Afterwards the values of the last round stay, as in a loop.
  const own = new Set(['index', 'number', step.as || 'item']);
  for (const scope of rounds) if (scope) for (const [name, value] of Object.entries(scope.values)) if (!own.has(name)) run.variables.set(name, value, scope.meta[name]);
  children.sort((a, b) => a.at - b.at);
  return verdict(tally, children, { summary: { rounds: count, failed: tally.failed, ...(tally.stopped ? { stopped: tally.stopped } : {}), ...(left ? { notShown: left } : {}) } });
}
// Runs `count` things at the same time: no more than `concurrency` of them, each a little
// after the one before when they are staggered, and not to the end when the first that is
// done, or that fails, settles it. → what each returned, or nothing if it never began.
async function together({ until, passes, concurrency, staggerMs }, count, run, most, start) {
  const stopper = new AbortController();
  const signal = AbortSignal.any([run.signal, stopper.signal]);
  const results = [];
  const began = Date.now();
  let next = 0;
  // When any of them will do, one that fails settles nothing.
  const settles = ({ status }) => (status === 'failed' ? until === 'failure' || (until === 'first' && passes !== 'any') : status === 'passed' && until === 'first');
  const worker = async () => {
    while (next < count && !signal.aborted) {
      const i = next++;
      const early = i * (staggerMs || 0) - (Date.now() - began);
      if (early > 0) try { await pause(early, signal); } catch { return; }
      results[i] = await start(i, signal);
      if (settles(results[i]) && !signal.aborted) stopper.abort(new Ended(until === 'failure' ? 'Stopped, because another one failed' : 'Stopped, because another one was done'));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency || most, count) }, worker));
  return Array.from({ length: count }, (_, i) => results[i]);
}
const tallyOf = (children) => Object.fromEntries([['passed', 'passed'], ['failed', 'failed'], ['stopped', 'canceled']].map(([name, status]) => [name, children.filter((child) => child && child.status === status).length]));
// How many have to pass. → undefined: all, so any failure is one; null: it is as wanted,
// whatever failed; or what is wrong.
function judgeAll(wanted, { passed, failed, stopped }, children) {
  if (wanted === undefined || wanted === 'all') return undefined;
  const ran = passed + failed + stopped;
  if (wanted === 'any') { const bad = firstFailure(children); return passed ? null : ran ? `None of the ${ran} passed${bad ? `: ${bad.name}: ${bad.message || 'failed'}` : ''}` : 'None of them ran'; }
  return passed === wanted ? null : `${passed} of ${ran} passed, but it should be ${wanted ? `exactly ${wanted}` : 'none'}`;
}
// Where it counts how many pass, one that fails is not what is wrong by itself.
const excused = (children) => children.map((child) => (child.status === 'failed' ? { ...child, excused: true, ...(child.children ? { children: excused(child.children) } : {}) } : child));
function listOf(value, text) {
  const list = typeof value === 'string' ? (() => { try { return JSON.parse(value); } catch { return value.split(',').map((item) => item.trim()).filter(Boolean); } })() : value;
  if (!Array.isArray(list)) throw new StepError(`"${String(text).slice(0, 100)}" is not a list`);
  if (list.length > 1000) throw new StepError('A group repeats at most 1000 times');
  return list;
}
const firstFailure = (children) => { for (const child of children) { if (child.status !== 'failed' || child.excused) continue; return child.children ? firstFailure(child.children) || child : child; } return null; };

async function once(step, run, at) {
  const wanted = wantedChecks(step);
  let outcome;
  try {
    run.signal.throwIfAborted();
    outcome = ACTIONS[step.type] ? await ACTIONS[step.type](step, run, eachAnswer(wanted, run)) : await nested(step, run, at);
    // Whatever was still waiting when the time ran out reports the time, not itself.
    if (run.signal.aborted) throw run.signal.reason;
  } catch (error) { return { ...(outcome && outcome.children ? { children: outcome.children } : {}), ...broken(error, run) }; }
  const { subject, each: _each, checks: ownChecks, message, saved: _saved, own: _own, children, verdict, ...shown } = outcome;
  const result = { ...shown, ...(children ? { children: verdict === undefined ? children : excused(children) } : {}) };
  let failure = message || verdict;
  if (children && verdict === undefined) { const bad = firstFailure(children); if (bad) failure = `${bad.name}: ${bad.message || 'failed'}`; }
  try {
    // Nothing came, so there is nothing to check.
    const about = children && failure ? null : subject;
    if (about || ownChecks || !failure) {
      const checks = runChecks(wanted, outcome, run);
      if (checks.length) result.checks = checks;
      const bad = checks.filter((item) => !item.passed);
      if (bad.length) failure ||= bad.map((item) => item.message).join('; ');
    }
    if (about || (step.save && step.save.length && !failure)) { const saved = saveValues(step, outcome, run, !failure); if (Object.keys(saved).length) result.saved = saved; }
  } catch (error) { failure ||= explain(error, run); }
  return { ...result, status: failure ? 'failed' : 'passed', ...(failure ? { message: failure } : {}) };
}

// Requests and answers are what takes room. Those of steps that passed are left out
// when a test has very many of them.
const weight = (step) => ['request', 'response'].reduce((sum, key) => sum + ((step[key] && step[key].body && step[key].body.length) || 0) + 500, 0) + (step.messages || []).reduce((sum, item) => sum + item.text.length, 0);
function lighten(step, run) {
  if (!step.request && !step.response && !step.messages) return step;
  const size = weight(step);
  if (run.counter.bytes + size > KEPT_BYTES * (step.status === 'failed' ? 2 : 1)) { const { request, response, messages, attempts, ...rest } = step; return { ...rest, shortened: true }; }
  run.counter.bytes += size;
  return step;
}

async function runStep(step, run, at) {
  const base = { path: at, id: step.id, type: step.type, name: titleOf(step), ...(step.type === 'group' && step.parallel ? { parallel: true } : {}) };
  // Shown with the values that were used, when they are known by now.
  try { base.name = run.variables.text(base.name); } catch { /* the variable is reported by the step itself */ }
  base.name = run.secrets.clean(base.name).slice(0, 300);
  const finish = (result) => { const done = lighten(run.secrets.clean({ ...base, ...result }), run); if (done.label && !step.name) done.name = done.label; delete done.label; run.report(done); return done; };
  if (step.enabled === false) return finish({ status: 'skipped', message: 'Turned off' });
  if (++run.counter.steps > MAX_STEPS) return finish({ status: 'failed', message: `A test runs at most ${MAX_STEPS} steps` });
  const started = Date.now();
  try {
    if (step.when) { const found = judge(step.when, {}, run); if (!found.passed) return finish({ status: 'skipped', message: `Only when: ${found.label}` }); }
    run.report({ ...base, status: 'running' });
    if (step.delayMs) await pause(step.delayMs, run.signal);
  } catch (error) { return finish({ startedAt: started, durationMs: Date.now() - started, ...broken(error, run) }); }
  const until = step.retry ? Date.now() + step.retry.withinMs : 0;
  const every = step.retry && (step.retry.everyMs || 500);
  let attempts = 0;
  let result;
  for (;;) {
    attempts++;
    result = await once(step, run, at);
    const left = until - Date.now();
    if (result.status === 'passed' || run.signal.aborted || left <= 0) break;
    // The last try comes when the time is up, however long the pauses are.
    try { await pause(Math.min(every, left), run.signal); } catch { break; }
  }
  if (result.status === 'failed' && step.retry && attempts > 1) result.message = `${result.message} (tried ${attempts} times in ${step.retry.withinMs} ms)`;
  return finish({ startedAt: started, durationMs: Date.now() - started, ...(attempts > 1 ? { tries: attempts } : {}), ...result });
}

const notRun = (step, run, at) => ({ path: at, id: step.id, type: step.type, name: run.secrets.clean(titleOf(step)).slice(0, 300), status: step.enabled === false ? 'skipped' : 'not_run' });
export async function runSteps(steps, run, at) {
  const results = [];
  let stopped = false;
  for (const [i, step] of steps.entries()) {
    if (stopped) { results.push(notRun(step, run, `${at}.${i}`)); continue; }
    const result = await runStep(step, run, `${at}.${i}`);
    results.push(result);
    if (result.status === 'canceled' || (result.status === 'failed' && (!step.continueOnFailure || run.signal.aborted))) stopped = true;
  }
  return results;
}

// → { status, message, durationMs, steps, cleanup, left }
// handed: what the tests before it in a workflow left, which is what they returned as
// `left`. placed: values its card in the workflow has, written like variables.
// environment: [{ name, value, secret }]; variables were given for this run and win.
// bound: { mayReach(url), secrets: { allowed: [names], why(name) } | null } for a test that
// may not do everything: mayReach throws.
// vouch(url), if given, throws for an address made of values an agent can change.
export async function runTest(ctx, definition, { workspaceId, environment = [], variables = {}, row = {}, resolveTest = () => { throw new StepError('There is no such test'); }, signal, onStep = () => {}, bound = null, vouch = null, handed = null, placed = {} }) {
  const started = Date.now();
  const secrets = new Secrets();
  const base = new Variables(null, { secrets });
  base.put('sidegate', `http://127.0.0.1:${ctx.ingestPort}`);
  // What a test says is a default: the environment it runs in has the last word.
  const own = new Variables(base).write(definition.variables);
  const surroundings = new Variables(own);
  const limit = bound && bound.secrets;
  for (const { name, value, secret } of environment) {
    // Left empty, it leaves the word to the test.
    if (value === '' && Object.hasOwn(definition.variables, name)) continue;
    if (secret && limit && !limit.allowed.includes(name)) { secrets.add(value); surroundings.withhold(name, limit.why(name)); } else surroundings.write({ [name]: value }, { secret });
  }
  const data = new Variables(surroundings).write(row);
  // What came before counts more than what a test says for when it runs alone.
  const before = new Variables(data);
  if (handed) {
    for (const value of handed.secrets) secrets.values.add(value);
    for (const text of handed.numbers) before.numbers.add(text);
    for (const [name, { value, doubtful }] of handed.values) { before.put(name, value); if (doubtful) before.meta[name] = { doubtful }; }
    if (limit) withhold(before, environment.filter((item) => item.secret), limit, { named: false });
  }
  const card = new Variables(before).write(placed);
  const given = new Variables(card);
  for (const [name, value] of Object.entries(variables)) given.write({ [name]: value }, { secret: environment.some((item) => item.secret && item.name === name) });
  const kept = new Variables(card, { given, keeps: true });
  for (const layer of [surroundings, own, data, before, card, given]) Object.assign(layer, { given, home: kept });
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Stopped(`The test took longer than ${definition.timeoutMs} ms`)), definition.timeoutMs);
  const run = {
    ctx, workspaceId, resolveTest, secrets, variables: kept, jar: handed ? handed.jar.copy() : new CookieJar(), mayReach: bound ? bound.mayReach : () => {}, narrow: !!bound, vouch, stored: environment.filter((item) => item.secret), report: onStep, stack: [definition.name], counter: { steps: 0, bytes: 0 }, later: [], touched: new Set(), seen: new Map(),
    signal: AbortSignal.any([timeout.signal, ...(signal ? [signal] : [])]),
    // Only what happens from here on counts.
    since: new Map(ctx.store.db.prepare('SELECT id, next_seq FROM endpoints WHERE workspace_id=?').all(workspaceId).map((ep) => [ep.id, ep.next_seq - 1])),
  };
  const steps = await runSteps(definition.steps, run, 'steps');
  clearTimeout(timer);
  const cleaning = { ...run, signal: AbortSignal.timeout(CLEANUP_MS) };
  const cleanup = [];
  // Every clean-up step gets its turn, whatever happened before it. One may use a
  // test that has a clean-up of its own, which then comes last.
  run.later.unshift({ steps: definition.cleanup, run });
  for (let later = run.later.shift(); later && !cleaning.signal.aborted; later = run.later.shift()) for (const step of later.steps) cleanup.push(await runStep(step, { ...later.run, signal: cleaning.signal }, `cleanup.${cleanup.length}`));
  for (const id of run.touched) release(ctx, id);
  const bad = firstFailure(steps) || firstFailure(cleanup);
  const canceled = !!(signal && signal.aborted);
  return {
    status: canceled ? 'canceled' : bad ? 'failed' : 'passed', durationMs: Date.now() - started, steps, cleanup,
    left: { values: new Map(Object.entries(kept.values).map(([name, value]) => [name, { value, doubtful: !!bound || !!(kept.meta[name] && kept.meta[name].doubtful) }])), secrets: secrets.values, numbers: kept.numbers, jar: run.jar },
    ...(canceled ? { message: 'Stopped' } : bad ? { message: `${bad.name}: ${bad.message || 'failed'}` } : {}),
  };
}
