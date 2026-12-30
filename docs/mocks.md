# Mock servers

A mock server has one address, `http://localhost:4601/<slug>`, and any number of
routes below it. Point your app there instead of at the real API.

![A mock with its routes, and the responses of one of them](screenshots/mock-server.webp)

- [Make the first one](#make-the-first-one)
- [Start from something you have](#start-from-something-you-have)
- [Routes](#routes)
- [Responses](#responses)
- [Rules](#rules)
- [Failures](#failures)
- [Callbacks](#callbacks)
- [Templates](#templates)
- [Memory](#memory)

## Make the first one

1. **Mock servers → New mock**. Give it a name, a method, a path such as `/orders/:id`
   and an answer: `{"id": "{{params.id}}", "status": "paid"}`.
2. Choose **Call it**, or:

   ```bash
   curl http://localhost:4601/my-api/orders/42
   ```

3. Add routes, responses and rules under **Routes and answers**. Each route shows the way of
   a call: its address, the rules, the response, and what is sent afterwards. What was
   received, and what was answered, is under **Traffic**.

Another method on a known path answers `405`, an unknown path `404`. While a mock has a
single route, the bare address answers too.

## Start from something you have

```bash
sidegate import openapi.yaml
```

OpenAPI 3, Swagger 2, Postman collections, HAR files and curl commands are
recognised. Examples in the document become the answers; without examples, values
are made up from the schema. References to other files are not followed.

Two routes that differ only in the name of a parameter cannot live in one server.
The import leaves out the second and tells you. The Pix API of the Central Bank
is such a case: `GET /cobv/{pixUrlAccessToken}` and `GET /cobv/{txid}` belong to
different servers there, so 55 of its 57 operations are imported.

**Record a real API.** Under **Any other call**, below the routes, give the mock the address
of the real one and choose *record*: requests pass through and each answer is kept, one per
path and query.
Turn it off and the recordings answer alone. With *fallback*, only what the mock
does not know goes out. Bodies of a POST are not told apart.

**Ready-made servers** are complete:

![Ready-made servers: Pix, chat completions and an unreliable API](screenshots/new-mock.webp)

| Server | What it does |
| --- | --- |
| `pix` | The Pix API of the Central Bank: create a charge, let the customer pay with `POST /simulate/pay/{txid}`, receive the webhook, read it back, refund it. Fields keep the Portuguese names of the official API |
| `llm` | An OpenAI-compatible chat API that answers whole or as a stream, with rate limit and overload errors on request |
| `flaky` | One route per way to fail: slow, cut off, reset, invalid JSON, `429` and then `200` |

## Routes

`/orders/:id` and `/orders/{id}` are the same. `*` at the end takes the rest of
the path. The most specific route wins, whatever the order.

A JSON Schema on a route marks requests that do not fit it, or refuses them with `422`.

## Responses

A route has one or more responses, each with a status, headers, body and delay. Which
one answers is decided in this order:

1. the first [rule](#rules) that matches;
2. a random choice by `weight`, if chosen;
3. the next one, in a sequence;
4. the active response.

A sequence can count separately for each value of an expression, such as `params.id`,
and at its end repeat, stay on the last, or return to the active response.

## Rules

![Two rules that pick a response by header and by amount](screenshots/mock-rules.webp)

A rule looks at a header, body field, query parameter, method, path, path parameter or
[remembered value](#memory). Conditions can be added, of which all or any must hold.

| Comparison | In a file |
| --- | --- |
| equals, is not | `equals`, `not_equal` |
| contains | `contains` |
| exists, does not exist | `exists`, `not_exists` |
| matches a regular expression, or not | `regex`, `not_regex` |
| greater, less | `>`, `<` |

With a rule on a header you choose the answer from your test:

```bash
curl -i -X POST http://localhost:4601/mock-payments/v1/charges \
  -H 'authorization: Bearer <token>' \
  -H 'x-test-scenario: decline' \
  -H 'content-type: application/json' \
  -d '{"amount":4990,"currency":"brl"}'
```

## Failures

A response can also misbehave:

| Failure | What your app sees |
| --- | --- |
| `close` | The connection closes without an answer |
| `reset` | The connection is reset |
| `truncate` | The answer stops half way |
| `hang` | No answer at all, until it gives up |
| `slow` | The answer arrives in small pieces |
| `invalid-json` | Cut JSON with a correct status |

It can wait a random time, or answer as server-sent events, one by one.

## Callbacks

Real APIs answer, and call you later. Add a callback to a response and Sidegate does
the same, without holding up the answer.

![Callbacks sent after a call, with each attempt](screenshots/callbacks.webp)

- They run in order, each with a delay, repeats and retries, and can be signed for a
  provider or carry credentials.
- Network errors, timeouts, `408`, `425`, `429` and `5xx` are tried again; other
  answers are final. A callback may therefore arrive more than once, as in real life.
- They survive a restart. Editing a callback does not change those already waiting.
- The call they belong to shows how they ended. **Callbacks sent** has every attempt, with
  credentials hidden, and **Send again**.
- The destination must be a fixed address. Redirects are not followed.

## Templates

They work in response bodies and headers, webhook answers, callbacks and realtime
messages.

| Expression | Value |
| --- | --- |
| `{{params.id}}`, `{{request.query.page}}`, `{{request.headers.x-id}}`, `{{request.body.customer.id}}` | parts of the request |
| `{{response.body.id}}`, `{{response.status}}` | the answer, in callbacks |
| `{{message.id}}` | the client's message, in realtime scripts |
| `{{state.total}}`, `{{stateOf "order:" params.id}}` | remembered values |
| `{{now}}`, `{{now "+1d"}}`, `{{now.unix}}`, `{{now.date}}` | time |
| `{{uuid}}`, `{{randomInt 1 100}}`, `{{oneOf "a" "b"}}` | generated |
| `{{fake.name}}`, `fake.email`, `fake.cpf`, `fake.cnpj`, `fake.txid`, `fake.endToEndId`, `fake.pixCode` … | made-up but well-formed |

Filters follow a bar: `default`, `upper`, `lower`, `json`, `base64`, `hash`,
`slice`, `length`, `get "path"`, `string`, `number`, `raw`. In JSON, text is escaped
for you. `"{{request.body.items | raw}}"`, alone in its quotes, becomes the value
itself rather than text; `number` does the same for numbers. Written without
quotes, `{{params.id}}` gives a number when the address has one.

Templates only read values. They cannot run code, and the host of a callback
cannot come from a request.

## Memory

A mock can remember: what one call creates, another can read. The `actions` of a response `set`, `add`, `merge` or `delete` values when it answers.
Rules can test them with *state*. **Reset** forgets everything and restarts
sequences.
