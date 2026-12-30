# Webhooks

A webhook in Sidegate is an address that stores everything it receives, exactly as it
arrived, and can pass it on to your app.

![Live list of requests with the body of a Stripe event beside it](screenshots/webhook-inspector.webp)

- [Receive the first request](#receive-the-first-request)
- [Check signatures](#check-signatures)
- [Require credentials and limit the rate](#require-credentials-and-limit-the-rate)
- [Forward to your app](#forward-to-your-app)
- [Decide per request](#decide-per-request)
- [Answer the provider](#answer-the-provider)
- [Look at a request](#look-at-a-request)
- [Replay](#replay)
- [Compare](#compare)
- [Send signed events](#send-signed-events)
- [Test repeats and order](#test-repeats-and-order)

## Receive the first request

1. Open **Webhooks → New webhook**, type a name and create it. What will happen to a call
   is shown beside the form while you fill it in.

   ![Creating a webhook, with what will happen to a call beside the form](screenshots/new-webhook.webp)

2. Send something to its address:

   ```bash
   curl -i -X POST http://localhost:4601/example \
     -H 'content-type: application/json' \
     -d '{"type":"checkout.completed","id":"evt_123"}'
   ```

3. The request appears in **Traffic** at once.

**Overview** shows the way of a call through the webhook. Each part leads to where it is changed.

![The way of a call through a webhook, in six parts](screenshots/overview.webp)

A request is stored before it is answered. If it cannot be stored, the sender gets
`503`, so that a real provider tries again. Addresses that do not exist answer `404`.
To be reached by a provider on the internet, see [Public access](public-access.md).

## Check signatures

Turn on **Verify signatures**, choose the provider and paste its signing secret.
Requests with a wrong or missing signature get `401` and stay in the list, marked. The
secret can be added later; until then every request is refused, and the webhook says so.

| Provider | Header | Algorithm |
| --- | --- | --- |
| Stripe | `Stripe-Signature` | SHA-256, with time limit |
| GitHub | `X-Hub-Signature-256` | SHA-256 |
| Shopify | `X-Shopify-Hmac-Sha256` | SHA-256, Base64 |
| Slack | `X-Slack-Signature` | SHA-256, with time limit |
| Twilio | `X-Twilio-Signature` | SHA-1 over address and form fields |
| Meta (WhatsApp, Instagram, Messenger) | `X-Hub-Signature-256` | SHA-256 |
| Mercado Pago | `X-Signature` | SHA-256 over id, request id and time |
| PagBank | `x-authenticity-token` | SHA-256 over token and body |
| Woovi (OpenPix) | `X-OpenPix-Signature` | SHA-1, Base64 |
| Discord | `X-Signature-Ed25519` | Ed25519; paste the public key |
| Standard Webhooks | `webhook-signature` | SHA-256, with time limit |
| Custom | yours | SHA-1, 256, 384 or 512, hex or Base64, with your own template of what is signed, such as `{{timestamp}}.{{body}}` |

- During a rotation, keep the **previous secret** too: both are accepted.
- Signatures are computed over the original bytes, never over formatted text.
- To let such requests in but still see which ones they are, turn off *Refuse invalid
  signatures*.

## Require credentials and limit the rate

Under **Settings** of a webhook or mock you can ask for a bearer token, an API key in
a header or in the address, or basic authentication, and limit requests per second,
minute or hour, by address, by header or in total. An empty credential never matches.

## Forward to your app

Set **Forward to**, for example `http://localhost:3000/webhooks/stripe`. Your app gets
the same method, headers, bytes, path and query, and its answer goes back to the
sender. If it is not running, the sender gets `502` and Sidegate says what to do.

![Forwarding to an app, with a rule that answers directly](screenshots/forwarding.webp)

## Decide per request

Rules under **Forward and answer** act on a header, body field, query parameter,
method or path:

| Action | Effect |
| --- | --- |
| Forward | Send it to your app |
| Transform | Send it with another body |
| Respond | Answer with a status and body of your own, without forwarding |
| Drop | Confirm it and do nothing |
| Tag | Confirm it and mark it in the list |

With *any*, the first rule that matches acts. With *all*, every rule must match and
the first one acts.

## Answer the provider

Without rules or an app to forward to, a webhook answers `200` and
`{"received":true}`. You can choose the status, headers, body and delay, use
[templates](mocks.md#templates), and answer the address check of Meta (`hub.challenge`)
and Slack (`url_verification`).

## Look at a request

![One request with its body, headers and response](screenshots/request.webp)

- **Formatted**, **Tree** or **Raw** body, headers in their original order, and the
  answer that was sent.
- **Copy as** curl, fetch, Python requests or HTTPie, with a placeholder in place of
  credentials and signatures.
- **Notes** and **pins**. Pinned requests are never cleaned up.
- Search by event, path, header or body, filter by method, result and status, and
  save a search for later. <kbd>Ctrl</kbd> <kbd>K</kbd> searches everywhere.
- Export one request or the whole history as JSON.

## Replay

**Replay** sends a stored request again to your app or another address, after
changing the body or headers if you like. Credentials do not go to a new address
unless you say so. *Sign again* is on when the secret is known, because the old signature
may have expired. What you send again or try out from here is marked in the list.

![Sending a request again with another body and a new signature](screenshots/replay.webp)

## Compare

Select two requests, with the checkbox or <kbd>X</kbd>, and choose **Compare**. The older
one comes first, and you can compare the body, the headers, the query or the answers.

![Two events side by side, with the differences marked](screenshots/compare.webp)

## Send signed events

**Send an event** delivers a realistic event with a valid signature, without an
account at the provider.

![Choosing a provider and an event to send](screenshots/send-event.webp)

| Provider | Events |
| --- | --- |
| Stripe | `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `checkout.session.completed`, `customer.subscription.deleted` |
| GitHub | `push`, `pull_request.opened`, `issues.opened` |
| Mercado Pago | `payment.created`, `payment.updated`, `updated` |
| Asaas | `PAYMENT_CREATED`, `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE`, `PAYMENT_REFUNDED` |
| PagBank | `order.paid` |
| Pagar.me | `order.paid`, `order.payment_failed`, `order.canceled` |
| Efí | `pix.received` |
| Woovi | `OPENPIX:CHARGE_CREATED`, `OPENPIX:CHARGE_COMPLETED`, `OPENPIX:CHARGE_EXPIRED` |
| Shopify | `orders/create` |
| Slack | `url_verification`, `message` |
| Standard Webhooks | `user.created` |

The same from a terminal, to an endpoint or straight to your app:

```bash
sidegate send stripe payment_intent.succeeded --to stripe-events
```

```bash
SIDEGATE_SIGNING_SECRET=whsec_test sidegate send stripe --to http://localhost:3000/webhooks/stripe
```

`sidegate send` alone lists every event.

## Test repeats and order

Providers deliver the same event twice, out of order and several at a time. **Test
repeats and order**, next to *One event*, does all of that on purpose, adds forged
signatures, and says how your app did.

![Result of a simulated delivery: every event accepted, forged signature refused](screenshots/simulation.webp)

It checks what can be seen from outside. Whether each event had effect only once is
something to look at inside your app, or to assert in a [test](testing.md).
