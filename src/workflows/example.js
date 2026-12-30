// A workflow to try things with. It brings its own small shop, so that it runs at once
// and nothing of the person's app is needed.
export const example = (shop, events) => ({
  endpoints: [
    { type: 'mock', name: 'Example shop', slug: shop, method: 'POST', path: '/orders', scenarios: [{ name: 'Created', status: 201, body: '{ "id": "order-{{randomInt 1000 9999}}", "status": "open" }' }] },
    { type: 'inspector', name: 'Example events', slug: events },
  ],
  routes: [
    { methods: ['GET'], path: '/orders/:id', scenarios: [{ name: 'Found', status: 200, body: '{ "id": "{{params.id}}", "status": "paid" }' }] },
    { methods: ['POST'], path: '/orders/:id/refunds', scenarios: [{ name: 'Refunded', status: 201, body: '{ "order": "{{params.id}}", "status": "refunded" }' }, { name: 'Refused', status: 409, body: '{ "error": "The order was refunded before" }' }] },
  ],
  tests: [
    { key: 'order', name: 'Place an order', suite: 'Example', steps: [{ request: `POST {{sidegate}}/${shop}/orders`, body: { item: 'book', amount: 4990 }, checks: [{ status: 201 }], save: { orderId: 'body.id' } }] },
    { key: 'paid', name: 'The payment is announced', suite: 'Example', steps: [{ event: 'stripe payment_intent.succeeded', to: events }, { expect: events, exactly: 1 }] },
    { key: 'refund', name: 'Refund the order', suite: 'Example', variables: { orderId: 'order-1' }, steps: [{ request: `GET {{sidegate}}/${shop}/orders/{{orderId}}`, checks: [{ 'body.status': 'paid' }] }, { request: `POST {{sidegate}}/${shop}/orders/{{orderId}}/refunds`, checks: [{ status: 201 }] }] },
    { key: 'report', name: 'Report the failure', suite: 'Example', variables: { orderId: 'order-1' }, steps: [{ event: 'custom refund.failed', to: events, body: { order: '{{orderId}}' } }] },
  ],
  nodes: [
    { test: 'order', at: [40, 40] }, { test: 'paid', at: [40, 200] }, { test: 'refund', at: [40, 392] }, { test: 'report', at: [40, 584] },
    { endpoint: shop, at: [520, 40] }, { endpoint: events, at: [520, 272] },
    { note: 'Press “Run”. The order that the first test creates is handed on to the refund.\n\nThen choose “Example shop”, make “Refused” the active answer of the refund, and run it again: now the last test runs as well.', color: 'yellow', at: [520, 392], size: [256, 208] },
  ],
  links: [{ from: 'order', to: 'paid' }, { from: 'paid', to: 'refund' }, { from: 'refund', to: 'report', when: 'failed' }],
});
