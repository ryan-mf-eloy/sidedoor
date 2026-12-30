// Tests made from what already happened: captured requests become a sequence of
// events to send and calls to expect. And examples to start from.
import { tryParse } from '../lib/json.js';

const NOT_SENT = /^(host|content-length|connection|accept-encoding|transfer-encoding|user-agent|accept|x-sidegate-.*|x-forwarded-.*|authorization|proxy-authorization|cookie|.*signature.*|.*hmac.*|x-api-key|traceparent|tracestate|sentry-.*|baggage)$/i;
const VOLATILE = /(^|[_.-])(id|uuid|key|token|nonce|date|time|timestamp|created|updated|at|expires)$|(id|at|date|time)$/i;
const kept = (headers) => Object.fromEntries(Object.entries(headers || {}).filter(([name]) => !NOT_SENT.test(name)).map(([name, value]) => [name, String(value)]));
const short = (text) => (text.length > 80 ? `${text.slice(0, 77)}…` : text);

// Up to four plain fields of a body that are likely the same next time.
function telling(body, prefix = '', depth = 0, out = []) {
  if (!body || typeof body !== 'object' || depth > 2) return out;
  for (const [key, value] of Object.entries(body)) {
    if (out.length >= 4) break;
    if (/[.[\]]/.test(key) || VOLATILE.test(key)) continue;
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') { if (!Array.isArray(value)) telling(value, path, depth + 1, out); } else if (value !== null && String(value).length <= 100) out.push([path, value]);
  }
  return out;
}

// requests: oldest first; endpointFor(id) → { slug, name, type }
export function fromRequests(requests, endpointFor, { name } = {}) {
  const steps = [];
  for (const request of requests) {
    const ep = endpointFor(request.endpointId);
    const body = tryParse(request.body);
    const base = `/${ep.slug}`;
    const path = request.path.startsWith(base) ? request.path.slice(base.length) || '/' : request.path;
    if (ep.type === 'inspector') {
      steps.push({ type: 'event', name: short(`Send ${request.event || 'the event'} to ${ep.name}`), provider: '', to: ep.slug, ...(path !== '/' ? { path } : {}), headers: kept(request.headers), body: request.body || '', checks: [{ on: 'status', op: 'equals', value: request.status || 200 }] });
    } else {
      steps.push({ type: 'expect', name: short(`${ep.name} receives ${request.method} ${path}`), endpoint: ep.slug, method: request.method, path, where: body.ok && body.value ? telling(body.value).map(([key, value]) => ({ field: 'body', key, op: 'equals', value: String(value) })) : [], withinMs: 5000 });
    }
  }
  // The same call several times is one step that counts, or a single call would do.
  const once = [];
  for (const step of steps) {
    const { checks: _checks, ...what } = step;
    const same = step.type === 'expect' && once.find((other) => other.key === JSON.stringify(what));
    if (same) same.step.exactly = (same.step.exactly || 1) + 1; else once.push({ key: JSON.stringify(what), step });
  }
  steps.length = 0;
  steps.push(...once.map((item) => item.step));
  return { name: name || (steps.length === 1 ? steps[0].name : `Recorded flow of ${steps.length} steps`), steps };
}

export const EXAMPLES = [
  {
    id: 'api', title: 'Test an API', text: 'Create something, read it back, delete it, and check every answer.',
    test: { name: 'Orders can be created and read', suite: 'API', description: 'Change the variable baseUrl to the address of your API.', variables: { baseUrl: 'http://localhost:3000', amount: 4990 },
      steps: [
        { name: 'Create an order', request: 'POST {{baseUrl}}/orders', body: { amount: '{{amount | number}}', customer: '{{fake.name}}' }, checks: [{ status: 201 }, { 'body.id': { exists: true } }], save: { orderId: 'body.id' } },
        { name: 'Read it back', request: 'GET {{baseUrl}}/orders/{{orderId}}', checks: [{ status: 200 }, { 'body.amount': '{{amount}}' }, { time: { '<': 1000 } }] },
      ],
      cleanup: [{ name: 'Delete the order', request: 'DELETE {{baseUrl}}/orders/{{orderId}}' }] },
  },
  {
    id: 'webhook', title: 'Test a webhook handler', text: 'Send a signed event twice and check that your app handles it only once.',
    test: { name: 'A repeated event is handled once', suite: 'Webhooks', description: 'Sends the event to your app directly. Set the address and the signing secret your app expects.', variables: { baseUrl: 'http://localhost:3000', signingSecret: 'whsec_test' },
      steps: [
        { name: 'Send the event three times', event: 'stripe payment_intent.succeeded', to: '{{baseUrl}}/webhooks/stripe', secret: '{{signingSecret}}', duplicates: 2, save: { eventId: 'result.sent.id' } },
        { name: 'One payment is recorded', request: 'GET {{baseUrl}}/payments?event={{eventId}}', retry: { within: '5s', every: '500ms' }, checks: [{ status: 200 }, { body: { length: 1 } }] },
        { name: 'A wrong signature is refused', event: 'stripe payment_intent.succeeded', to: '{{baseUrl}}/webhooks/stripe', secret: 'wrong', checks: [{ status: { '>=': 400 } }] },
      ] },
  },
  {
    id: 'provider', title: 'Test how your app uses another API', text: 'Your app calls a mock. Check what it sent, then make the mock fail and see what happens.',
    mock: { name: 'Payments', slug: 'payments', method: 'POST', path: '/charges', scenarios: [{ name: 'Approved', status: 201, body: { id: 'ch_{{uuid}}', status: 'paid' } }, { name: 'Declined', status: 402, body: { error: 'card_declined' } }] },
    test: { name: 'Checkout survives a refused charge', suite: 'Checkout', description: 'Uses the mock "payments". Point your app to its address instead of the real provider.', variables: { baseUrl: 'http://localhost:3000' },
      steps: [
        { name: 'Buy something', request: 'POST {{baseUrl}}/checkout', body: { amount: 4990 }, checks: [{ status: 200 }] },
        { name: 'The provider was charged once', expect: 'payments', method: 'POST', where: [{ when: 'body', key: 'amount', value: '4990' }], exactly: 1, within: '5s' },
        { name: 'Now the provider refuses', mock: 'payments', respond: 'Declined' },
        { name: 'The shop says so', request: 'POST {{baseUrl}}/checkout', body: { amount: 4990 }, checks: [{ status: 402 }] },
      ] },
  },
  {
    // It needs no app: the mock is the shop. So it can be run, and changed, right away.
    id: 'race', title: 'Test what happens at the same time', text: 'Two people buy the last item in the same moment. Only one may get it.', ready: true,
    mock: { name: 'Shop with one item left', slug: 'last-item', method: 'POST', path: '/orders', mode: 'sequence', selection: { onEnd: 'stay' }, scenarios: [{ name: 'Sold', status: 201, body: { id: 'ord_{{uuid}}', customer: '{{request.body.customer}}' } }, { name: 'Sold out', status: 409, body: { error: 'sold_out' } }] },
    test: { name: 'Only one gets the last item', suite: 'Checkout', description: 'The mock stands for your shop. Change the two addresses to those of your app.', variables: { shop: 'last-item' },
      steps: [
        { name: 'One item is left', mock: 'last-item', reset: true },
        { name: 'Both buy at once', passes: 1, together: [
          { name: 'Ana buys', request: 'POST {{sidegate}}/{{shop}}/orders', body: { customer: 'Ana' }, checks: [{ status: 201 }] },
          { name: 'Bo buys', request: 'POST {{sidegate}}/{{shop}}/orders', body: { customer: 'Bo' }, checks: [{ status: 201 }] },
        ] },
        { name: 'Both orders came in', expect: 'last-item', method: 'POST', exactly: 2, watch: '200ms' },
      ] },
  },
];
