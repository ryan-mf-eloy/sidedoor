// Starts, queues, stops and schedules runs. One run at a time: tests share the
// mocks and webhooks of the app, so two at once would disturb each other. Only a
// workflow whose owner says so runs the tests that do not wait for each other together.
import { ApiError } from '../api/router.js';
import { release } from '../ingest/forced.js';
import { reaches } from '../api/reach.js';
import { outlook, placesIn, workflowOutlook } from './outlook.js';
import { pause } from './steps.js';
import { CookieJar } from './cookies.js';
import { runTest } from './runner.js';
import { WorkflowStore } from '../workflows/store.js';
import { inOrder, verdict } from '../../public/core/board-plan.js';
import { StepError } from './errors.js';
import { isCredentialName } from './names.js';
import { MASK } from './variables.js';
import { TestStore } from './store.js';

const TICK_MS = 5_000;
const PROGRESS_MS = 120;
const MAX_ITEMS = 5_000;
const AT_ONCE = 10; // cards of a workflow whose branches run side by side

const text = (value) => (value && typeof value === 'object' ? JSON.stringify(value) : String(value));
// What a row of data is called: its own "name", or its first values.
export const rowLabel = (row, i) => (row.name ? text(row.name) : `#${i + 1} ${Object.entries(row).slice(0, 2).map(([key, value]) => `${key}=${isCredentialName(key) ? MASK : text(value)}`).join(', ')}`).trim().slice(0, 120);

export class Tests {
  constructor(ctx) {
    this.ctx = ctx;
    this.store = new TestStore(ctx.store);
    this.workflows = new WorkflowStore(ctx.store);
    this.queue = [];
    this.running = null;
    this.controllers = new Map();
    this.waiting = new Map();
    this.stopped = false;
  }

  start() {
    this.store.interruptRuns();
    this.timer = setInterval(() => { try { this.tick(); } catch (error) { console.error('[sidegate] scheduled tests failed:', error && error.message || error); } }, TICK_MS); // eslint-disable-line no-console
    this.timer.unref();
  }
  async close() {
    this.stopped = true;
    clearInterval(this.timer);
    for (const controller of this.controllers.values()) controller.abort(new StepError('Sidegate is closing'));
    if (this.running) await this.running.catch(() => {});
  }

  tick(now = Date.now()) {
    const groups = new Map();
    // One that is still waiting or running is not started a second time.
    const busy = new Set(this.jobs().flatMap((job) => job.items.map((item) => item.testId)));
    for (const test of this.store.due(now)) {
      // Counted from now, so a computer that slept does not catch up on all of it.
      this.store.scheduleNext(test.id, now + test.everyMinutes * 60_000);
      if (busy.has(test.id)) continue;
      groups.set(test.workspaceId, [...(groups.get(test.workspaceId) || []), test.id]);
    }
    for (const [workspaceId, testIds] of groups) this.run({ workspaceId, testIds, trigger: 'schedule', label: 'Scheduled' });
    const going = new Set(this.jobs().map((job) => job.run.workflowId));
    for (const workflow of this.workflows.due(now)) {
      this.workflows.scheduleNext(workflow.id, now + workflow.everyMinutes * 60_000);
      // One that cannot run, because a test was deleted, must not hold up the others.
      try { if (!going.has(workflow.id)) this.run({ workspaceId: workflow.workspaceId, workflow, trigger: 'schedule' }); } catch (error) { console.error(`[sidegate] the workflow "${workflow.name}" could not run: ${error.message}`); } // eslint-disable-line no-console
    }
  }

  jobs() { return [...(this.current ? [this.current] : []), ...this.queue]; }

  select(workspaceId, { testIds, names, suites, tags, off = false }) {
    const all = this.store.list(workspaceId);
    if (testIds || names) {
      return [...(testIds || []).map((id) => all.find((test) => test.id === id) || missing(id)), ...(names || []).map((name) => this.store.byName(workspaceId, name) || missing(name))];
    }
    const lower = (list) => list.map((item) => item.toLowerCase());
    return all.filter((test) => test.enabled !== off && (!suites || lower(suites).includes(test.suite.toLowerCase())) && (!tags || lower(tags).some((tag) => lower(test.tags || []).includes(tag))));
  }

  // The tests of a workflow in the order they run. nodeIds: only these cards.
  planOf(workflow, nodeIds) {
    for (const id of nodeIds || []) if (!workflow.nodes.some((node) => node.id === id && node.kind === 'test')) throw new ApiError(400, `There is no test on the card "${id}"`, { nodeIds: 'Not found' });
    return inOrder(workflow.nodes, workflow.links).filter((node) => !nodeIds || nodeIds.includes(node.id)).map((node) => {
      const test = this.store.get(node.ref);
      if (!test || test.workspaceId !== workflow.workspaceId) throw new ApiError(400, `The test “${node.name || node.ref}” is no longer there. Take it off the workflow, or put another one in its place`);
      return { node, test };
    });
  }

  // → the run, which goes on in the background. See wait().
  run({ workspaceId, workflow, nodeIds, testIds, names, suites, tags, definition, environmentId, environment, variables = {}, bail = false, destinations = null, secrets = null, trigger = 'manual', label }) {
    if (this.stopped) throw new ApiError(503, 'Sidegate is closing');
    const plan = workflow ? this.planOf(workflow, nodeIds) : null;
    if (plan && !plan.length) throw new ApiError(400, `There is no test in “${workflow.name}” yet. Add one first`, { nodeIds: 'Nothing to run' });
    const tests = plan ? plan.map((item) => item.test) : definition ? [definition] : this.select(workspaceId, { testIds, names, suites, tags });
    if (!tests.length) {
      const off = !definition && (suites || tags || !testIds) && this.select(workspaceId, { suites, tags, off: true }).length;
      throw new ApiError(400, off ? 'Every test that matches is turned off. Turn one on, or run it by itself' : 'There is no test to run', { tests: off ? 'Turned off' : 'Nothing matches' });
    }
    const env = environment !== undefined ? this.store.environmentByName(workspaceId, environment) : environmentId !== undefined ? environmentId && this.store.environment(environmentId) : this.store.activeEnvironment(workspaceId);
    if ((environment || environmentId) && (!env || env.workspaceId !== workspaceId)) throw new ApiError(400, `There is no environment "${environment || environmentId}"`, { environment: 'Not found' });
    const rows = (test, more = {}) => (test.data && test.data.length ? test.data.map((row, i) => ({ testId: test.id, definition: test, values: row, row: rowLabel(row, i), ...more })) : [{ testId: test.id, definition: test, values: {}, ...more }]);
    const items = plan ? plan.flatMap(({ node, test }) => rows(test, { nodeId: node.id })) : tests.flatMap((test) => rows(test));
    if (items.length > MAX_ITEMS) throw new ApiError(400, `A run has at most ${MAX_ITEMS} tests; this one would have ${items.length}`);
    const run = this.store.createRun({ workspaceId, workflowId: workflow ? workflow.id : null, trigger, label: label || (workflow ? workflow.name : tests.length === 1 ? tests[0].name : suites ? suites.join(', ') : tags ? tags.map((tag) => `#${tag}`).join(' ') : null), environment: env ? env.name : null, items });
    this.controllers.set(run.id, new AbortController());
    this.announce(run);
    this.queue.push({ run, items, env, environment: env ? env.variables : [], variables, bail, destinations, secrets, workflow });
    if (!this.running) this.running = this.work().finally(() => { this.running = null; });
    return run;
  }

  async work() {
    // Lets the caller have its answer before the first step.
    await new Promise((resolve) => { setImmediate(resolve); });
    for (let job = this.queue.shift(); job; job = this.queue.shift()) { this.current = job; try { await this.execute(job); } finally { this.current = null; } }
  }

  async execute(job) {
    const { run, items, environment, variables, bail } = job;
    const { signal } = this.controllers.get(run.id);
    const started = Date.now();
    const course = job.workflow ? new Course(job.workflow, items) : null;
    let failed = 0;
    let trouble = null;
    try {
      if (!signal.aborted) { this.store.startRun(run.id); this.announce(this.store.run(run.id)); }
      // The workspace may have been deleted in the meantime.
      const over = () => signal.aborted || (bail && failed) || !this.store.run(run.id);
      const runItem = async (item) => {
        const turn = course && course.turn(item.nodeId);
        if (turn && !turn.go) { this.store.skipResult(item.resultId, turn.why); this.announce(this.store.run(run.id)); return; }
        this.store.startResult(item.resultId);
        if (turn && turn.waitMs) { this.announce(this.store.run(run.id)); try { await pause(turn.waitMs, signal); } catch { return; } }
        const progress = this.progress(run, item.resultId);
        const refused = course && this.refusal(job, item.nodeId);
        let result = refused ? { status: 'failed', message: refused, steps: [], cleanup: [], durationMs: 0 } : null;
        let tries = refused ? 1 : 0;
        if (!refused) do {
          tries++;
          result = await runTest(this.ctx, item.definition, {
            workspaceId: run.workspaceId, environment, variables, row: item.values, signal, onStep: progress.step, bound: this.bound(job, item.definition), vouch: this.vouch(job, item.definition, turn), ...(turn ? { handed: turn.handed, placed: turn.values } : {}),
            resolveTest: (name) => { const found = this.store.get(name) || this.store.byName(run.workspaceId, name); if (!found) throw new StepError(`There is no test called "${name}"`); return { name: found.name, definition: found, bound: this.bound(job, found, true) }; },
          });
        } while (result.status === 'failed' && tries <= (item.definition.retries || 0) && !signal.aborted);
        progress.stop();
        if (result.status === 'failed') failed++;
        if (course) course.done(item.nodeId, result);
        this.store.finishResult(item.resultId, { ...result, tries, flaky: result.status === 'passed' && tries > 1 });
        this.announce(this.store.run(run.id));
      };
      if (course && job.workflow.parallel) await course.branches(AT_ONCE, over, runItem);
      else for (const item of items) { if (over()) break; await runItem(item); }
    } catch (error) {
      trouble = `The run stopped: ${error && error.message || error}`;
      console.error('[sidegate] test run failed:', error); // eslint-disable-line no-console
    }
    release(this.ctx);
    const done = this.store.finishRun(run.id, { status: signal.aborted ? 'canceled' : trouble || failed ? 'failed' : 'passed', message: trouble, durationMs: Date.now() - started }) || { ...run, status: 'canceled', finishedAt: Date.now() };
    this.controllers.delete(run.id);
    this.announce(done);
    for (const resolve of this.waiting.get(run.id) || []) resolve(done);
    this.waiting.delete(run.id);
  }

  // What a test may do, or null when that is everything. A run started by an agent is
  // held to what was agreed for it. Later runs of what an agent wrote, a test or an
  // environment, are held to what a person agreed to when it was saved (its limits).
  bound({ run, env, variables, destinations, secrets, workflow }, test, reused = false) {
    const { workspaceId } = run;
    const api = { ctx: this.ctx, inside: (id) => id === workspaceId };
    const within = (list, place) => !list || list.includes('*') || list.includes(place);
    if (reused && run.trigger === 'agent') return null; // what it would do was part of the question
    const asked = !reused && (destinations || secrets);
    const written = run.trigger !== 'agent' && test.limits;
    const around = run.trigger !== 'agent' && !reused && env && env.limits;
    const board = run.trigger !== 'agent' && !reused && workflow && workflow.limits;
    if (!asked && !written && !around && !board) return null;
    // Whoever starts a run by hand chooses its environment, and with it these addresses.
    const chosen = run.trigger !== 'schedule' ? placesIn([...(env && !env.limits ? env.variables : []), ...Object.entries(variables).map(([name, value]) => ({ name, value }))], api) : [];
    let named = null;
    // A test the person wrote may go where it says itself, whatever it runs in.
    const itself = (place) => { if (written) return within(written.places, place); named ||= outlook(api, workspaceId, [test], null).places; return named.includes(place); };
    const mayReach = (url) => {
      for (const place of reaches(url, api)) {
        if (asked && !within(destinations, place)) throw new StepError(`This run may not send to ${place}`);
        if (written && !within(written.places, place) && !chosen.includes(place)) throw new StepError(`This may not send to ${place}: an agent wrote the test “${test.name}”. Open it under Tests and choose “Allow everything” if that is right`);
        if (around && !within(around.places, place) && !chosen.includes(place) && !itself(place)) throw new StepError(`This may not send to ${place}: an agent wrote the environment “${env.name}”. Open it under Tests and choose “Allow everything” if that is right`);
        if (board && !within(board.places, place) && !chosen.includes(place) && !itself(place)) throw new StepError(`This may not send to ${place}: an agent put values into the workflow “${workflow.name}” that lead there. Open it under Workflows and choose “Allow everything” if that is right`);
      }
    };
    const own = env && env.limits ? env.variables.map((item) => item.name) : []; // an agent brought these itself
    const held = asked && secrets ? { allowed: secrets, why: (name) => `This run may not use the secret "${name}"` }
      : written ? { allowed: [...written.secrets, ...own], why: (name) => `This may not use the secret "${name}": an agent wrote the test “${test.name}”. Open it under Tests and choose “Allow everything” if that is right` } : null;
    return { mayReach, secrets: held };
  }

  // A stored secret in a value that an agent put on a card, without having been asked for.
  refusal({ run, env, variables, workflow }, nodeId) {
    if (run.trigger === 'agent' || !workflow.limits) return null;
    const { more } = workflowOutlook({ ctx: this.ctx, inside: (id) => id === run.workspaceId }, workflow, env, variables);
    const own = more[nodeId];
    if (!own) return null;
    const name = own.secrets.find((item) => !workflow.limits.secrets.includes(item));
    const what = name ? `the secret "${name}"` : own.written && !workflow.limits.credentials ? 'credentials that are written into a test before it' : null;
    return what ? `This may not use ${what}, not even what was made with it: an agent put this card here. Open the workflow “${workflow.name}” and choose “Allow everything” if that is right` : null;
  }

  // A test of the person has no limits, but the mocks and helpers it uses may have been
  // changed by an agent. An address made of what they gave may lead outside only where
  // the test or its environment says so as well.
  vouch({ run, env, variables, destinations, workflow }, test, turn = null) {
    if (!this.ctx.agents || !this.ctx.agents.any() || (destinations && run.trigger === 'agent') || test.limits) return null;
    const { workspaceId } = run;
    const api = { ctx: this.ctx, inside: (id) => id === workspaceId };
    let named = null;
    // In a workflow also where the card says, or what a test before it was sure of.
    const theirs = workflow && workflow.limits;
    const sure = turn ? { ...(turn.handed ? Object.fromEntries([...turn.handed.values].filter(([, item]) => !item.doubtful).map(([name, { value }]) => [name, value])) : {}), ...(theirs ? {} : turn.values) } : {};
    return (url) => {
      for (const place of reaches(url, api)) {
        named ||= [...outlook(api, workspaceId, [test], env, { ...sure, ...variables }).places, ...(theirs ? workflow.limits.places : [])];
        if (!named.includes(place)) throw new StepError(`Not sent to ${place}: this address came from a mock or a test that an agent can change. Write it into the test or its environment if it is right`);
      }
    };
  }

  // Steps can be many and fast, so watchers get them in small batches.
  progress(run, resultId) {
    let steps = new Map();
    let timer = null;
    const flush = () => { timer = null; if (!steps.size) return; const batch = [...steps.values()].slice(-100); steps = new Map(); this.ctx.events.broadcast('test_progress', { runId: run.id, workspaceId: run.workspaceId, resultId, steps: batch }); };
    return {
      step: ({ path, id, type, name, status, durationMs, message }) => { steps.set(path, { path, id, type, name, status, durationMs, ...(message ? { message: message.slice(0, 500) } : {}) }); timer ||= setTimeout(flush, PROGRESS_MS); },
      stop: () => { clearTimeout(timer); flush(); },
    };
  }
  announce(run) { if (run) this.ctx.events.broadcast('test_run', { run }); }

  cancel(id) {
    const controller = this.controllers.get(id);
    if (controller) controller.abort(new StepError('Stopped'));
    return this.store.run(id);
  }
  wait(id) {
    const run = this.store.run(id);
    if (!run || run.finishedAt) return Promise.resolve(run);
    return new Promise((resolve) => { this.waiting.set(id, [...(this.waiting.get(id) || []), resolve]); });
  }
}

// Where a workflow has got to: which cards have run, how that went and what they left.
class Course {
  constructor({ nodes, links }, items) {
    const ids = new Set(items.map((item) => item.nodeId));
    this.cards = [...Map.groupBy(items, (item) => item.nodeId)]; // [id, its rows], in their order
    // An arrow from a card that is not part of this run holds nothing up.
    Object.assign(this, { nodes: new Map(nodes.map((node) => [node.id, node])), links: links.filter((link) => ids.has(link.from) && ids.has(link.to)), ended: new Map(), turns: new Map(), left: new Map() });
  }
  turn(id) {
    if (this.turns.has(id)) { const { waitMs: _waited, ...again } = this.turns.get(id); return again; } // the next row of its data
    const node = this.nodes.get(id);
    const into = this.links.filter((link) => link.to === id);
    const { go, why } = verdict(node, into, this.ended, (other) => this.nodes.get(other).name);
    const turn = go ? { go, waitMs: node.waitMs, values: node.values || {}, handed: this.handed(into) } : { go, why };
    if (!go) this.ended.set(id, 'not_run');
    this.turns.set(id, turn);
    return turn;
  }
  // Every card begins as soon as those before it are through, up to `most` at a time. The
  // rows of one card stay one after another.
  async branches(most, over, runItem) {
    const waiting = new Map(this.cards);
    const going = new Map();
    const through = new Set();
    let trouble = null;
    const ready = (id) => this.links.every((link) => link.to !== id || through.has(link.from));
    for (;;) {
      for (const [id, rows] of waiting) {
        if (trouble || over() || going.size >= most) break;
        if (!ready(id)) continue;
        waiting.delete(id);
        going.set(id, (async () => { for (const [i, row] of rows.entries()) { if (i && over()) break; await runItem(row); } })().catch((error) => { trouble ||= error; }).finally(() => { going.delete(id); through.add(id); }));
      }
      if (!going.size) break;
      await Promise.race(going.values());
    }
    if (trouble) throw trouble;
  }
  // Everything saved on the way to here; of a name, what the last card in order left. That
  // does not depend on which of them was faster.
  handed(into) {
    const from = this.cards.map(([id]) => id).filter((id) => this.left.has(id) && into.some((link) => link.from === id)).map((id) => this.left.get(id));
    return from.length ? from.reduce(together) : null;
  }
  done(id, result) {
    result = { left: { values: new Map(), secrets: new Set(), numbers: new Set(), jar: new CookieJar() }, ...result };
    // With rows of data it is as good as its worst row.
    if (this.ended.get(id) !== 'failed') this.ended.set(id, result.status === 'passed' ? 'passed' : 'failed');
    const before = this.left.get(id) || this.turns.get(id).handed;
    this.left.set(id, before ? together(before, result.left) : result.left);
  }
}
const together = (a, b) => ({ values: new Map([...a.values, ...b.values]), secrets: new Set([...a.secrets, ...b.secrets]), numbers: new Set([...a.numbers, ...b.numbers]), jar: a.jar.with(b.jar) });
const missing = (what) => { throw new ApiError(404, `There is no test called "${what}"`); };
