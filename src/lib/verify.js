// "Was this called, how often, and with what?" for tests and agents.
import { matchRule } from './match.js';
import { tryParse } from './json.js';

// criteria: { method, path, status, outcome, scenarioId, afterSeq, where: [{ field, key, op, value }] }
export function matchesRequest(request, criteria = {}) {
  return !mismatch(request, criteria).length;
}

export function mismatch(request, criteria = {}) {
  const out = [];
  const expect = (name, expected, actual) => { if (expected != null && String(expected) !== String(actual)) out.push(`${name}: expected ${expected}, got ${actual}`); };
  expect('method', criteria.method, request.method);
  expect('path', criteria.path, request.path);
  expect('status', criteria.status, request.status);
  expect('outcome', criteria.outcome, request.outcome);
  expect('scenarioId', criteria.scenarioId, request.scenarioId);
  expect('signature', criteria.signature, request.signature);
  const context = { method: request.method, path: request.path, headers: request.headers, query: request.query, bodyObj: tryParse(request.body).value };
  for (const rule of criteria.where || []) {
    if (!matchRule({ op: 'equals', ...rule }, context)) out.push(`${rule.field} ${rule.key || ''} ${rule.op || 'equals'} ${rule.value ?? ''}`.replace(/\s+/g, ' ').trim());
  }
  return out;
}

const closest = (list) => list.sort((a, b) => a.differences.length - b.differences.length || b.seq - a.seq).slice(0, 3);

// All requests after a position, oldest first.
export function* history(store, endpointId, after = 0) {
  for (;;) {
    const batch = store.listRequests({ endpointId, after, limit: 500 });
    yield* batch;
    if (batch.length < 500) return;
    after = batch.at(-1).seq;
  }
}

// count: { exactly } | { atLeast, atMost }; none given means at least one.
export function verifyRequests(requests, criteria, count = {}) {
  // `requests` may be a long history read piece by piece, so only what is needed
  // for the answer is kept.
  const matched = [];
  let near = [];
  for (const request of requests) {
    const differences = mismatch(request, criteria);
    if (!differences.length) matched.push({ id: request.id });
    else {
      near.push({ id: request.id, seq: request.seq, differences });
      if (near.length > 50) near = closest(near);
    }
  }
  const { exactly } = count;
  const atLeast = exactly ?? count.atLeast ?? (count.atMost == null ? 1 : 0);
  const atMost = exactly ?? count.atMost ?? Infinity;
  const passed = matched.length >= atLeast && matched.length <= atMost;
  const nearest = passed ? [] : closest(near);
  return { passed, matched: matched.length, expected: exactly != null ? `exactly ${exactly}` : atMost === Infinity ? `at least ${atLeast}` : `${atLeast} to ${atMost}`, requestIds: matched.slice(0, 50).map((r) => r.id), nearest };
}

// Resolves with the first stored or future request that matches, or null.
export function waitForRequest(ctx, { endpointId, criteria = {}, afterSeq, timeoutMs, signal }) {
  const look = (id) => { const request = ctx.store.getRequest(id); return request && request.outcome !== 'pending' && matchesRequest(request, criteria) ? request : null; };
  if (afterSeq != null) {
    for (const r of history(ctx.store, endpointId, afterSeq)) if (r.outcome !== 'pending' && matchesRequest(r, criteria)) return Promise.resolve(r);
  }
  return new Promise((resolve) => {
    const finish = (value) => { clearTimeout(timer); stop(); if (signal) signal.removeEventListener('abort', cancel); resolve(value); };
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, timeoutMs);
    const stop = ctx.events.on((type, data) => {
      if ((type !== 'request' && type !== 'request_updated') || data.endpointId !== endpointId) return;
      const hit = look(data.request.id);
      if (hit) finish(hit);
    });
    if (signal) { if (signal.aborted) cancel(); else signal.addEventListener('abort', cancel, { once: true }); }
  });
}
