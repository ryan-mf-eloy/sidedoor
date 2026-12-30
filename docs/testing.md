# Tests and CI

## In a JavaScript test

```bash
npm install --save-dev sidegate
```

```js
import { startSidegate } from 'sidegate';

const sd = await startSidegate();              // in memory, on free ports
const api = await sd.mock({ path: '/orders/{id}', body: { id: '{{params.id}}' } });
const hook = await sd.webhook();

await codeUnderTest({ api: api.url, callback: hook.url });

await api.verify({ method: 'GET', path: `/${api.slug}/orders/7` }, { exactly: 1 });
const request = await hook.waitFor({ where: [{ field: 'body', key: 'status', value: 'paid' }] });

await api.failNext();                          // the next call answers 500
await sd.stop();
```

A failed `verify` lists the closest requests and how they differ.

Is your webhook handler idempotent, and does it reject forgeries?

```js
const report = await sd.simulate({
  target: 'http://localhost:3000/webhooks/stripe', provider: 'stripe', secret: 'whsec_test',
  copies: 20, duplicates: 2, shuffle: true, concurrency: 5, retries: 3, badSignatures: 3,
});
assert.equal(report.delivered, 20);
assert.equal(report.badSignaturesAccepted, 0);
```

## In any language

Keep the setup in a file and start with it:

```yaml
# sidegate.yaml
sidegate: 1
endpoints:
  - slug: payments
    name: Payments
    type: mock
    routes:
      - methods: [POST]
        path: /charges
        scenarios:
          - { name: Created, status: 201, body: { id: "{{uuid}}" } }
          - { name: Declined, status: 402, body: { error: declined } }
        rules:
          - { when: body, key: amount, op: ">", value: "10000", then: Declined }
  - slug: stripe-events
    name: Stripe events
    type: inspector
    signature: { provider: stripe, secret: "${STRIPE_WEBHOOK_SECRET}", reject: true }
```

```bash
sidegate start --db :memory: --config sidegate.yaml
```

The command prints `Applied sidegate.yaml` when the file is in place, and ends with
code 1 if it has a mistake. `sidegate export sidegate.yaml` writes the file from what
you built on screen; credentials become variables. `sidegate apply --dry-run` shows
what would change.

```bash
sidegate send stripe payment_intent.succeeded --to stripe-events
```

To check from your test, use the API:

```bash
curl http://127.0.0.1:4600/__sd/api/v1/endpoints/<id>/requests/verify \
  -H 'content-type: application/json' \
  -d '{"criteria":{"method":"POST","status":201},"exactly":1}'
```

`…/requests/wait` blocks until a matching request arrives. The whole API is
described at `/__sd/api/v1/openapi.json`.
