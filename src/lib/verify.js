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

// count: { exactly } | { atLeast, atMost }; none given means at least one.
export function verifyRequests(requests, criteria, count = {}) {
  const matched = requests.filter((request) => matchesRequest(request, criteria));
  const { exactly } = count;
  const atLeast = exactly ?? count.atLeast ?? (count.atMost == null ? 1 : 0);
  const atMost = exactly ?? count.atMost ?? Infinity;
  const passed = matched.length >= atLeast && matched.length <= atMost;
  const nearest = passed ? [] : requests.filter((r) => !matched.includes(r))
    .map((request) => ({ id: request.id, seq: request.seq, differences: mismatch(request, criteria) }))
    .sort((a, b) => a.differences.length - b.differences.length || b.seq - a.seq).slice(0, 3);
  return { passed, matched: matched.length, expected: exactly != null ? `exactly ${exactly}` : atMost === Infinity ? `at least ${atLeast}` : `${atLeast} to ${atMost}`, requestIds: matched.slice(0, 50).map((r) => r.id), nearest };
}

// Resolves with the first stored or future request that matches, or null.
export function waitForRequest(ctx, { endpointId, criteria = {}, afterSeq, timeoutMs, signal }) {
  const look = (id) => { const request = ctx.store.getRequest(id); return request && request.outcome !== 'pending' && matchesRequest(request, criteria) ? request : null; };
  if (afterSeq != null) {
    const earlier = ctx.store.listRequests({ endpointId, after: afterSeq, limit: 200 }).find((r) => r.outcome !== 'pending' && matchesRequest(r, criteria));
    if (earlier) return Promise.resolve(earlier);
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
