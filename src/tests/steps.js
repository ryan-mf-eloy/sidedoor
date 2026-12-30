// What each kind of step does. A step gets its definition and the running test,
// and returns what happened: { subject, message, request, response, … }. A message
// means it failed; checks and saved values are handled by the runner.
import WebSocket from 'ws';
import { sendProviderEvent } from '../api/sendEvent.js';
import { simulateDeliveries } from '../api/simulate.js';
import { forceFailures, forceScenario, release } from '../ingest/forced.js';
import { tryParse } from '../lib/json.js';
import { allowedMethods } from '../lib/mockPath.js';
import { plainReason, targetProblem, withScheme } from '../lib/target.js';
import { coverFor } from '../ingest/shown.js';
import { history, matchesRequest, mismatch } from '../lib/verify.js';
import { difference } from './checks.js';
import { StepError } from './errors.js';
import { asNumbers, isOwn, parseJson, prepare, send, shownRequest, shownResponse, subjectOf } from './http.js';
import { looksJson, shownBody, shownHeaders } from './variables.js';

export const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) return reject(signal.reason);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { if (signal) signal.removeEventListener('abort', stop); resolve(); }, ms);
  if (signal) signal.addEventListener('abort', stop, { once: true });
});
// Stops waiting when the test is stopped, for work that cannot be stopped itself.
const orStop = (work, signal) => new Promise((resolve, reject) => {
  const stop = () => reject(signal.reason);
  if (signal.aborted) return stop();
  signal.addEventListener('abort', stop, { once: true });
  work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
});
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

// What Sidegate signs in with at an endpoint of its own is not for a result to tell.
function hush(run, ep) {
  const { auth = {}, hmac = {} } = ep.config || {};
  if (auth.enabled) for (const value of [auth.token, auth.pass, auth.pass && `${auth.user || ''}:${auth.pass}`]) run.secrets.add(value);
  if (hmac.enabled) for (const value of [hmac.secret, hmac.previousSecret]) run.secrets.add(value);
  return ep;
}
export function endpointOf(run, reference) {
  const wanted = run.variables.text(reference).trim().replace(/^\//, '');
  const { store } = run.ctx;
  const rows = store.db.prepare('SELECT id, slug, name FROM endpoints WHERE workspace_id=?').all(run.workspaceId);
  const found = rows.find((row) => row.id === wanted || row.slug === wanted) || rows.find((row) => same(row.name, wanted));
  if (!found) throw new StepError(`There is no webhook or mock called "${wanted}" in this workspace`);
  return hush(run, store.getEndpoint(found.id));
}

// ---- request ----
const percentile = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))];
async function request(step, run, each) {
  const times = step.times || 1;
  const { clean } = run.secrets;
  if (times === 1) {
    const prepared = await prepare(step, run);
    const answer = await send(prepared, step, run);
    const shown = shownRequest(prepared, clean);
    if (!answer.ok) return { request: shown, message: `No answer from ${prepared.method} ${prepared.url}: ${plainReason(answer.error)}` };
    return { request: shown, response: shownResponse(answer, clean), own: isOwn(answer.url, run), subject: subjectOf(answer, { result: { redirects: answer.redirects.length, url: answer.url } }) };
  }
  // Many at once: every answer is checked when it comes, and the first one that
  // fails is shown. The others are counted and let go.
  const taken = [];
  const statuses = {};
  let failed = 0;
  let left = times;
  let shown = null;
  let last = null;
  let lost = null;
  const worker = async () => {
    while (left-- > 0) {
      run.signal.throwIfAborted();
      const prepared = await prepare(step, run);
      const answer = await send(prepared, step, run);
      const key = answer.ok ? String(answer.status) : 'no answer';
      statuses[key] = (statuses[key] || 0) + 1;
      if (!answer.ok) { failed++; lost ||= { request: shownRequest(prepared, clean), error: answer.error }; continue; }
      taken.push(answer.timeMs);
      last = subjectOf(answer);
      if (!each.look(last) && !(shown && shown.bad)) shown = { bad: true, request: shownRequest(prepared, clean), response: shownResponse(answer, clean) };
      else shown ||= { request: shownRequest(prepared, clean), response: shownResponse(answer, clean) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(times, step.concurrency || 1) }, worker));
  const sorted = taken.sort((a, b) => a - b);
  const result = { sent: taken.length + failed, answered: taken.length, failed, statuses, averageMs: sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null, p50: percentile(sorted, 0.5) ?? null, p95: percentile(sorted, 0.95) ?? null, maxMs: sorted.at(-1) ?? null };
  if (lost) return { request: lost.request, summary: result, message: `${failed} of ${times} requests had no answer: ${plainReason(lost.error)}` };
  const { bad: _bad, ...message } = shown;
  return { ...message, summary: result, own: run.vouch && isOwn(run.variables.text(step.url).replace(/^\//, `${run.variables.find('baseUrl') || ''}/`), run), subject: { ...last, result }, each: each.results() };
}

// ---- event ----
async function event(step, run) {
  const [to, doubtful] = run.variables.trace(() => {
    const text = withScheme(run.variables.line(step.to).trim());
    return /^\/./.test(text) && run.variables.find('baseUrl') ? String(run.variables.find('baseUrl')).replace(/\/$/, '') + text : text;
  });
  const address = /^https?:\/\//i.test(to);
  const ep = address ? null : endpointOf(run, to);
  const secret = step.secret ? run.variables.text(step.secret) : undefined;
  run.secrets.add(secret);
  const options = {
    ...(step.provider ? { provider: step.provider, type: step.event } : {}), ...(ep ? { endpointId: ep.id, path: step.path ? run.variables.text(step.path) : '' } : { target: to }),
    ...(step.body ? { body: step.body } : {}), headers: run.variables.map(step.headers), ...(secret ? { secret } : {}), sign: step.sign !== false, signedAgoMs: step.signedAgoMs || 0, find: (name) => run.variables.find(name),
  };
  const goes = ep ? `http://127.0.0.1:${run.ctx.ingestPort}/${ep.slug}` : to;
  run.mayReach(goes);
  if (doubtful && run.vouch) run.vouch(goes);
  const own = isOwn(goes, run);
  const many = (step.copies || 1) > 1 || step.duplicates || step.shuffle || step.retries || step.badSignatures;
  if (many) {
    const { attempts, sent: bodies, ...rest } = await orStop(simulateDeliveries(run.ctx, { ...options, copies: step.copies || 1, duplicates: step.duplicates || 0, shuffle: !!step.shuffle, concurrency: step.concurrency || 1, retries: step.retries || 0, badSignatures: step.badSignatures || 0, keep: true, signal: run.signal }), run.signal);
    const events = bodies.map((text) => parseJson(text) ?? text);
    // The first event is the one to look for afterwards; the others are in `all`.
    const result = { ...rest, sent: events[0], ...(events.length > 1 ? { all: events } : {}) };
    const refused = attempts.find((item) => !item.badSignature && !(item.status >= 200 && item.status < 300));
    return {
      request: { method: 'POST', url: ep ? `/${ep.slug}` : run.secrets.clean(to), headers: shownHeaders(options.headers), ...shownBody(bodies[0], run.secrets.clean) }, summary: rest, attempts: attempts.slice(0, 100), own, subject: { status: refused ? refused.status : 200, result },
      ...(result.delivered < result.events ? { message: `${result.events - result.delivered} of ${result.events} events were not accepted${refused ? `: ${plainReason(refused.error) || `status ${refused.status}`}` : ''}` } : result.badSignaturesAccepted ? { message: `${result.badSignaturesAccepted} events with a bad signature were accepted` } : {}),
    };
  }
  const sent = await orStop(sendProviderEvent(run.ctx, options), run.signal);
  // The signature is what one wants to see here, and it is no secret.
  const shown = { method: 'POST', url: sent.target, headers: { ...shownHeaders(sent.sentHeaders), ...Object.fromEntries(Object.entries(sent.sentHeaders).filter(([name]) => /signature|hmac/i.test(name))) }, ...shownBody(sent.sentBody, run.secrets.clean) };
  if (!sent.ok) return { request: shown, message: `The event could not be delivered to ${sent.target}: ${plainReason(sent.error)}` };
  const parsed = parseJson(sent.body);
  return {
    request: shown, response: { status: sent.status, headers: shownHeaders(sent.headers), ...shownBody(sent.body, run.secrets.clean), timeMs: sent.durationMs }, requestIds: sent.requestId ? [sent.requestId] : [], own, ...(sent.outcome === 'forward_failed' ? { hint: `The webhook passed it on to ${ep.forwardTarget || ep.forward_target}, which did not answer: ${plainReason((run.ctx.store.getRequest(sent.requestId) || {}).note || '')}` } : {}),
    subject: { status: sent.status, headers: sent.headers, text: sent.body || '', body: parsed !== undefined ? parsed : sent.body, ...asNumbers(sent.body), time: sent.durationMs, result: { sent: tryParse(sent.sentBody).value ?? sent.sentBody, signed: sent.signed, outcome: sent.outcome, signature: sent.signature } },
  };
}

// ---- expect ----
const WATCH_MS = 1000;
async function expect(step, run) {
  const ep = endpointOf(run, step.endpoint);
  const criteria = {
    ...(step.method ? { method: step.method } : {}), ...(step.status ? { status: step.status } : {}), ...(step.signature ? { signature: step.signature } : {}),
    where: (step.where || []).map((rule) => ({ ...rule, key: run.variables.text(rule.key || ''), value: rule.value == null ? '' : String(run.variables.text(rule.value)) })),
  };
  // A path may be written with or without the address of the endpoint.
  const path = step.path ? run.variables.text(step.path) : '';
  // A call counts as soon as it came in, unless its answer is what is asked about.
  const answered = !!step.status || [...(step.checks || []), ...(step.save || [])].some((item) => item.on === 'status');
  const fits = (row) => (row.outcome !== 'pending' || !answered) && matchesRequest(row, criteria) && (!path || row.path === path || row.path === `/${ep.slug}${path === '/' ? '' : path}`);
  const atLeast = step.exactly ?? step.atLeast ?? (step.atMost == null ? 1 : 0);
  const atMost = step.exactly ?? step.atMost ?? Infinity;
  const after = Math.max(run.since.get(ep.id) ?? 0, step.onlyNew ? run.seen.get(ep.id) ?? 0 : 0);
  const withinMs = step.withinMs ?? 5000;
  const until = Date.now() + withinMs;
  // A test an agent wrote sees a call as mocks do: without its credentials.
  const cover = run.narrow ? coverFor(run.ctx, ep) : (row) => row;
  const look = () => [...history(run.ctx.store, ep.id, after)].map(cover);
  let rows = look();
  let found = rows.filter(fits);
  let settled = null;
  // Told by the traffic itself, so a request is noticed the moment it is answered.
  let wake = () => {};
  const stop = run.ctx.events.on((type, data) => { if ((type === 'request' || type === 'request_updated') && data.endpointId === ep.id) wake(); });
  try {
    for (;;) {
      if (found.length > atMost) break;
      const enough = found.length >= atLeast;
      if (enough && atMost === Infinity) break;
      // "Exactly" needs a moment to see whether more arrive; "none" the whole time.
      if (enough && atLeast > 0) settled ??= Date.now() + (step.watchMs ?? WATCH_MS);
      const left = (enough && settled ? settled : until) - Date.now();
      if (left <= 0) break;
      const changed = new Promise((resolve) => { wake = resolve; });
      const timer = new AbortController();
      try { await Promise.race([changed, pause(left, AbortSignal.any([run.signal, timer.signal]))]); } finally { timer.abort(new Error('done')); }
      if (rows.length > 200) await pause(50, run.signal); // a busy endpoint is not read again for every request
      rows = look();
      found = rows.filter(fits);
    }
  } finally { stop(); }
  if (rows.length) run.seen.set(ep.id, rows.at(-1).seq);
  const last = found.at(-1);
  const plural = (n) => `${n} ${n === 1 ? 'request' : 'requests'}`;
  const wanted = step.exactly != null ? (step.exactly === 0 ? 'no request' : `exactly ${plural(step.exactly)}`) : atMost === Infinity ? `at least ${plural(atLeast)}` : atLeast ? `${atLeast} to ${plural(atMost)}` : `at most ${plural(atMost)}`;
  const passed = found.length >= atLeast && found.length <= atMost;
  const near = passed ? [] : rows.filter((row) => !fits(row)).map((row) => ({ request: `${row.method} ${row.path}`, differences: [...mismatch(row, criteria), ...(path && row.path !== path && row.path !== `/${ep.slug}${path}` ? [`path: expected ${path}, got ${row.path}`] : [])] })).sort((a, b) => a.differences.length - b.differences.length).slice(0, 3);
  const body = last ? parseJson(last.body) : undefined;
  return {
    label: `${ep.name} received ${wanted}`, summary: { received: found.length, wanted, others: rows.length - found.length }, near, requestIds: found.slice(-20).map((row) => row.id), endpointId: ep.id, own: true,
    ...(last ? { request: { method: last.method, url: last.path, headers: shownHeaders(last.headers), ...shownBody(last.body, run.secrets.clean) } } : {}),
    subject: { count: found.length, ...(last ? { method: last.method, path: last.path, query: last.query, headers: last.headers, text: last.body || '', body: body !== undefined ? body : last.body, ...asNumbers(last.body), status: last.status } : {}) },
    checks: [{ label: `Received ${wanted}`, passed, actual: found.length, expected: wanted, ...(passed ? {} : { message: `${ep.name} should have received ${wanted}, but got ${found.length === 0 ? 'none' : found.length}${rows.length > found.length ? ` that match, and ${plural(rows.length - found.length)} that do not` : ''}${found.length < atLeast ? ` in ${withinMs >= 1000 ? `${withinMs / 1000} s` : `${withinMs} ms`}` : ''}` }) }],
  };
}

// ---- mock ----
function mock(step, run) {
  const { ctx } = run;
  const ep = endpointOf(run, step.endpoint);
  run.touched.add(ep.id);
  if (step.action === 'fail') { forceFailures(ctx, ep.id, step.times || 1, step.status); return { label: `${ep.name} fails the next ${step.times || 1}` }; }
  if (step.action === 'reset') { release(ctx, ep.id); ctx.store.resetMock(ep.id); ctx.events.broadcast('change', { entity: 'endpoint', action: 'updated', id: ep.id, endpointId: ep.id, workspaceId: run.workspaceId, actor: { kind: 'test' } }); return { label: `${ep.name} starts from the beginning` }; }
  if (step.action === 'remember') {
    for (const [key, value] of Object.entries(run.variables.value(step.values || {}))) if (!ctx.store.setState(ep.id, key, value)) throw new StepError(`"${key}" is too large to be remembered`);
    return { label: `${ep.name} remembers ${Object.keys(step.values || {}).join(', ')}` };
  }
  if (ep.type !== 'mock' || !['http', 'graphql'].includes(ep.protocol) || ep.protocol === 'graphql') throw new StepError(`${ep.name} is not an HTTP mock, so it has no responses to choose from`);
  const wanted = run.variables.text(step.response).trim();
  const route = step.route ? run.variables.text(step.route).trim() : '';
  const routes = [{ id: null, methods: allowedMethods(ep), path: ep.path || '/', name: '', scenarios: ep.scenarios }, ...ep.routes];
  const [, method, path] = /^(?:([A-Z]+)\s+)?(\/.*)$/.exec(route) || [];
  const among = !route ? routes : routes.filter((item) => item.id === route || same(item.name, route) || (path && item.path === path && (!method || !item.methods.length || item.methods.includes(method))));
  if (!among.length) throw new StepError(`${ep.name} has no route "${route}"`);
  const by = (test) => among.flatMap((item) => item.scenarios.filter(test).map((scenario) => ({ route: item, scenario })))[0];
  const hit = by((s) => s.id === wanted || same(s.name, wanted)) || by((s) => String(s.status) === wanted);
  if (!hit) throw new StepError(`${ep.name} has no response "${wanted}". There is: ${among.flatMap((item) => item.scenarios.map((s) => s.name)).slice(0, 10).join(', ') || 'none'}`);
  forceScenario(ctx, ep.id, hit.route.id, hit.scenario.id);
  return { label: `${ep.name} answers “${hit.scenario.name}”` };
}

// ---- websocket ----
async function websocket(step, run) {
  // The same address as for requests, with the protocol that is needed here.
  let [url, doubtful] = run.variables.trace(() => {
    const text = withScheme(run.variables.line(step.url).trim()).replace(/^http/i, 'ws');
    return text.startsWith('/') && run.variables.find('baseUrl') ? String(run.variables.find('baseUrl')).replace(/\/$/, '').replace(/^http/i, 'ws') + text : text;
  });
  if (!/^wss?:\/\//i.test(url)) url = `ws://127.0.0.1:${run.ctx.ingestPort}/${endpointOf(run, url).slug}`;
  const problem = targetProblem(url.replace(/^ws/i, 'http'), { adminPort: run.ctx.adminPort });
  if (problem) throw new StepError(problem.replace('http and https', 'ws and wss'));
  run.mayReach(url.replace(/^ws/i, 'http'));
  if (doubtful && run.vouch) run.vouch(url.replace(/^ws/i, 'http'));
  const own = isOwn(url.replace(/^ws/i, 'http'), run);
  const headers = run.variables.map(step.headers);
  const socket = new WebSocket(url, { headers, handshakeTimeout: 10_000, maxPayload: 5 * 1024 * 1024 });
  const received = [];
  const log = [];
  let taken = 0;
  let closed = null;
  let wake = () => {};
  const say = () => wake();
  socket.on('message', (data) => { const text = data.toString(); received.push(text); if (log.length < 500) log.push({ from: 'server', text: shownBody(text, run.secrets.clean).body }); say(); });
  socket.on('close', (code) => { closed ??= `closed with code ${code}`; say(); });
  const done = (extra = {}) => {
    const last = received.at(-1);
    const all = received.map((text) => parseJson(text) ?? text);
    return { request: { method: 'WS', url, headers: shownHeaders(headers) }, messages: log, own, subject: { count: received.length, text: last || '', body: all.at(-1), result: all }, ...extra };
  };
  try {
    const open = await orStop(new Promise((resolve) => { socket.once('open', () => resolve(null)); socket.on('error', (error) => { closed ??= error.message; resolve(error.message); say(); }); }), run.signal);
    if (open) return { request: { method: 'WS', url }, message: `Could not connect to ${url}: ${open}` };
    for (const [i, message] of (step.messages || []).entries()) {
      if (message.send) {
        const text = run.variables.text(message.send, { json: looksJson(message.send) });
        socket.send(text);
        log.push({ from: 'test', text: shownBody(text, run.secrets.clean).body });
      }
      if (message.expect) {
        const wanted = run.variables.value(message.expect);
        const pattern = typeof wanted === 'string' ? tryParse(wanted) : { ok: true, value: wanted };
        const fits = (text) => { const value = tryParse(text); return pattern.ok && pattern.value && typeof pattern.value === 'object' ? value.ok && difference(pattern.value, value.value) === null : text.includes(String(wanted)); };
        const until = Date.now() + (message.withinMs ?? 5000);
        let hit = -1;
        for (;;) {
          hit = received.findIndex((text, at) => at >= taken && fits(text));
          if (hit >= 0 || closed || Date.now() >= until) break;
          const changed = new Promise((resolve) => { wake = resolve; });
          const timer = new AbortController();
          try { await Promise.race([changed, pause(until - Date.now(), AbortSignal.any([run.signal, timer.signal]))]); } finally { timer.abort(new Error('done')); }
        }
        const text = run.secrets.clean(typeof wanted === 'string' ? wanted : JSON.stringify(wanted));
        if (hit < 0) return done({ message: `Message ${i + 1}: nothing like ${text.replace(/\s+/g, ' ').slice(0, 200)} arrived${closed ? ` (${closed})` : ` in ${message.withinMs ?? 5000} ms`}` });
        taken = hit + 1;
      }
    }
    return done();
  } finally { socket.removeAllListeners('message'); socket.close(); setTimeout(() => socket.terminate(), 1000).unref(); }
}

// ---- small ones ----
async function wait(step, run) { await pause(step.ms, run.signal); return {}; }
function set(step, run) {
  const saved = {};
  for (const [name, input] of Object.entries(step.values || {})) { const [value, doubtful] = run.variables.trace(() => run.variables.value(input)); saved[name] = value; run.variables.set(name, value, { doubtful }); }
  return { saved, subject: {} };
}
const check = () => ({ subject: {} });

export const ACTIONS = { request, event, expect, mock, websocket, wait, set, check };
