// Starts, queues, stops and schedules runs. One run at a time: tests share the
// mocks and webhooks of the app, so two at once would disturb each other.
import { ApiError } from '../api/router.js';
import { release } from '../ingest/forced.js';
import { reaches } from '../api/reach.js';
import { outlook, placesIn } from './outlook.js';
import { runTest } from './runner.js';
import { StepError } from './errors.js';
import { isCredentialName } from './names.js';
import { MASK } from './variables.js';
import { TestStore } from './store.js';

const TICK_MS = 5_000;
const PROGRESS_MS = 120;
const MAX_ITEMS = 5_000;

const text = (value) => (value && typeof value === 'object' ? JSON.stringify(value) : String(value));
// What a row of data is called: its own "name", or its first values.
export const rowLabel = (row, i) => (row.name ? text(row.name) : `#${i + 1} ${Object.entries(row).slice(0, 2).map(([key, value]) => `${key}=${isCredentialName(key) ? MASK : text(value)}`).join(', ')}`).trim().slice(0, 120);

export class Tests {
  constructor(ctx) {
    this.ctx = ctx;
    this.store = new TestStore(ctx.store);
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

  // → the run, which goes on in the background. See wait().
  run({ workspaceId, testIds, names, suites, tags, definition, environmentId, environment, variables = {}, bail = false, destinations = null, secrets = null, trigger = 'manual', label }) {
    if (this.stopped) throw new ApiError(503, 'Sidegate is closing');
    const tests = definition ? [definition] : this.select(workspaceId, { testIds, names, suites, tags });
    if (!tests.length) {
      const off = !definition && (suites || tags || !testIds) && this.select(workspaceId, { suites, tags, off: true }).length;
      throw new ApiError(400, off ? 'Every test that matches is turned off. Turn one on, or run it by itself' : 'There is no test to run', { tests: off ? 'Turned off' : 'Nothing matches' });
    }
    const env = environment !== undefined ? this.store.environmentByName(workspaceId, environment) : environmentId !== undefined ? environmentId && this.store.environment(environmentId) : this.store.activeEnvironment(workspaceId);
    if ((environment || environmentId) && (!env || env.workspaceId !== workspaceId)) throw new ApiError(400, `There is no environment "${environment || environmentId}"`, { environment: 'Not found' });
    const items = tests.flatMap((test) => (test.data && test.data.length ? test.data.map((row, i) => ({ testId: test.id, definition: test, values: row, row: rowLabel(row, i) })) : [{ testId: test.id, definition: test, values: {} }]));
    if (items.length > MAX_ITEMS) throw new ApiError(400, `A run has at most ${MAX_ITEMS} tests; this one would have ${items.length}`);
    const run = this.store.createRun({ workspaceId, trigger, label: label || (tests.length === 1 ? tests[0].name : suites ? suites.join(', ') : tags ? tags.map((tag) => `#${tag}`).join(' ') : null), environment: env ? env.name : null, items });
    this.controllers.set(run.id, new AbortController());
    this.announce(run);
    this.queue.push({ run, items, env, environment: env ? env.variables : [], variables, bail, destinations, secrets });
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
    let failed = 0;
    let trouble = null;
    try {
      if (!signal.aborted) { this.store.startRun(run.id); this.announce(this.store.run(run.id)); }
      for (const item of items) {
        // The workspace may have been deleted in the meantime.
        if (signal.aborted || (bail && failed) || !this.store.run(run.id)) break;
        this.store.startResult(item.resultId);
        const progress = this.progress(run, item.resultId);
        let result;
        let tries = 0;
        do {
          tries++;
          result = await runTest(this.ctx, item.definition, {
            workspaceId: run.workspaceId, environment, variables, row: item.values, signal, onStep: progress.step, bound: this.bound(job, item.definition), vouch: this.vouch(job, item.definition),
            resolveTest: (name) => { const found = this.store.get(name) || this.store.byName(run.workspaceId, name); if (!found) throw new StepError(`There is no test called "${name}"`); return { name: found.name, definition: found, bound: this.bound(job, found, true) }; },
          });
        } while (result.status === 'failed' && tries <= (item.definition.retries || 0) && !signal.aborted);
        progress.stop();
        if (result.status === 'failed') failed++;
        this.store.finishResult(item.resultId, { ...result, tries, flaky: result.status === 'passed' && tries > 1 });
        this.announce(this.store.run(run.id));
      }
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
  bound({ run, env, variables, destinations, secrets }, test, reused = false) {
    const { workspaceId } = run;
    const api = { ctx: this.ctx, inside: (id) => id === workspaceId };
    const within = (list, place) => !list || list.includes('*') || list.includes(place);
    if (reused && run.trigger === 'agent') return null; // what it would do was part of the question
    const asked = !reused && (destinations || secrets);
    const written = run.trigger !== 'agent' && test.limits;
    const around = run.trigger !== 'agent' && !reused && env && env.limits;
    if (!asked && !written && !around) return null;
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
      }
    };
    const own = env && env.limits ? env.variables.map((item) => item.name) : []; // an agent brought these itself
    const held = asked && secrets ? { allowed: secrets, why: (name) => `This run may not use the secret "${name}"` }
      : written ? { allowed: [...written.secrets, ...own], why: (name) => `This may not use the secret "${name}": an agent wrote the test “${test.name}”. Open it under Tests and choose “Allow everything” if that is right` } : null;
    return { mayReach, secrets: held };
  }

  // A test of the person has no limits, but the mocks and helpers it uses may have been
  // changed by an agent. An address made of what they gave may lead outside only where
  // the test or its environment says so as well.
  vouch({ run, env, variables, destinations }, test) {
    if (!this.ctx.agents || !this.ctx.agents.any() || (destinations && run.trigger === 'agent') || test.limits) return null;
    const { workspaceId } = run;
    const api = { ctx: this.ctx, inside: (id) => id === workspaceId };
    let named = null;
    return (url) => {
      for (const place of reaches(url, api)) {
        named ||= outlook(api, workspaceId, [test], env, variables).places;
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
const missing = (what) => { throw new ApiError(404, `There is no test called "${what}"`); };
