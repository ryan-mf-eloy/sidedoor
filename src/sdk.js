// Sidegate inside a test: starts in memory on free ports, nothing is installed
// or left behind.
//
//   const sd = await startSidegate();
//   const api = await sd.mock({ path: '/orders/{id}', body: { id: '{{params.id}}' } });
//   await myCode(api.url);
//   await api.verify({ method: 'GET' }, { exactly: 1 });
//   await sd.stop();
import { readFileSync } from 'node:fs';
import { createApp } from './server.js';
import { callRoute } from './api/call.js';
import { lines, titleOf } from './tests/report.js';

let names = 0;
export class VerificationError extends Error {
  constructor(message, result) { super(message); this.name = 'VerificationError'; this.result = result; }
}

// A run with a test that failed. `run.results` has everything that happened.
export class TestRunError extends Error {
  constructor(run) {
    super(run.results.filter((result) => result.status === 'failed').map((result) => [`${titleOf(result)}: ${result.message}`, ...lines(result).map((line) => `  ${line}`)].join('\n')).join('\n\n') || run.message || `The run was ${run.status}`);
    this.name = 'TestRunError';
    this.run = run;
  }
}

class Endpoint {
  constructor(sd, info) { this.sd = sd; this.id = info.id; this.slug = info.slug; this.url = `http://127.0.0.1:${sd.app.ctx.ingestPort}/${info.slug}`; }
  requests(filter = {}) { return this.sd.call('GET', `/endpoints/${this.id}/requests`, { query: filter }); }
  // Throws unless the number of matching requests is as expected (at least one).
  async verify(criteria = {}, expected = {}) {
    const result = await this.sd.call('POST', `/endpoints/${this.id}/requests/verify`, { body: { criteria, ...expected } });
    if (!result.passed) throw new VerificationError(`${this.slug}: found ${result.matched} matching requests\n${JSON.stringify(result.nearest, null, 2)}`, result);
    return result;
  }
  async waitFor(criteria = {}, { timeoutMs = 5000, afterSeq = 0 } = {}) {
    const result = await this.sd.call('POST', `/endpoints/${this.id}/requests/wait`, { body: { criteria, timeoutMs, afterSeq } });
    if (!result.matched) throw new VerificationError(`${this.slug}: no matching request in ${timeoutMs} ms`, result);
    return result.request;
  }
  route(route) { return this.sd.call('POST', `/endpoints/${this.id}/routes`, { body: normal(route) }); }
  update(patch) { return this.sd.call('PATCH', `/endpoints/${this.id}`, { body: patch }); }
  send(event = {}) { return this.sd.call('POST', '/events/send', { body: { ...event, endpointId: this.id } }); }
  failNext(times = 1) { return this.update({ failNext: times }); }
  reset() { return this.sd.call('POST', `/endpoints/${this.id}/reset`, { body: { history: true } }); }
}
const text = (value) => (value === undefined || typeof value === 'string' ? value : JSON.stringify(value));
function normal({ method, methods, path = '/', status = 200, body, headers, delay, contentType, behavior, scenarios, ...rest }) {
  const one = Object.fromEntries(Object.entries({ name: 'Default', status, body: text(body), headers, delay, contentType, behavior }).filter(([, v]) => v !== undefined));
  return { ...rest, methods: methods || [method || 'GET'], path, scenarios: scenarios ? scenarios.map((s, i) => ({ name: `Answer ${i + 1}`, ...s, ...(s.body === undefined ? {} : { body: text(s.body) }) })) : [one] };
}

class Sidegate {
  constructor(app) { this.app = app; this.url = `http://127.0.0.1:${app.ctx.ingestPort}`; }
  call(method, path, options) { return callRoute(this.app.ctx, method, path, { ...options, actor: { kind: 'api' } }); }
  async mock(route = {}) {
    const { name, slug, routes, ...first } = route;
    const { methods, scenarios, ...rest } = normal(first);
    const made = new Endpoint(this, await this.call('POST', '/endpoints', { body: { ...rest, type: 'mock', name: name || slug || 'Mock', slug: slug || `mock-${++names}`, method: methods[0], ...(methods.length > 1 ? { allowedMethods: methods } : {}), scenarios } }));
    for (const more of routes || []) await made.route(more);
    return made;
  }
  async webhook({ name, slug, ...options } = {}) { return new Endpoint(this, await this.call('POST', '/endpoints', { body: { ...options, type: 'inspector', name: name || slug || 'Webhook', slug: slug || `webhook-${++names}` } })); }
  async import(document, options = {}) { return new Endpoint(this, await this.call('POST', '/import', { body: { text: typeof document === 'string' ? document : JSON.stringify(document), ...options } })); }
  async pack(id) { const { created } = await this.call('POST', `/packs/${id}`); return Object.fromEntries(created.map((ep) => [ep.slug, new Endpoint(this, ep)])); }
  async apply(file, variables = {}) {
    const done = await this.call('POST', '/config/apply', { body: { text: readFileSync(file, 'utf8'), variables } });
    if (done.problems.length) throw new Error(done.problems.map((p) => `${p.slug}: ${p.error}`).join('\n'));
    return this;
  }
  endpoint(slug) { const row = this.app.store.getEndpointBySlug(slug); return row ? new Endpoint(this, row) : null; }
  simulate(options) { return this.call('POST', '/events/simulate', { body: options }); }
  // Runs a test written here, in the same words as in sidegate.yaml.
  test(definition, options = {}) { return this.runTests({ ...options, definition }); }
  // Runs stored tests: { names, suites, tags, environment, variables }.
  async runTests(options = {}) {
    const run = await this.call('POST', '/test-runs', { body: { ...options, wait: true } });
    run.results = this.app.ctx.tests.store.results(run.id, true);
    if (run.status !== 'passed') throw new TestRunError(run);
    return run;
  }
  stop() { return this.app.close(); }
  [Symbol.asyncDispose]() { return this.stop(); }
}

export async function startSidegate(options = {}) {
  const app = createApp({ dbPath: ':memory:', adminPort: 0, ingestPort: 0, adminHost: '127.0.0.1', ingestHost: '127.0.0.1', funnelPollMs: 0, ...options });
  await app.start();
  return new Sidegate(app);
}
