# Mock servers

A mock server has one address, `http://localhost:4601/<slug>`, and any number of
routes below it.

## Start from something you have

```bash
sidedoor import openapi.yaml
```

OpenAPI 3, Swagger 2, Postman collections, HAR files and curl commands are
recognised. Examples in the document become the answers; without examples, values
are made up from the schema. References to other files are not followed.

Two routes that differ only in the name of a parameter cannot live in one server.
The import leaves out the second and tells you. The Pix API of the Central Bank
is such a case: `GET /cobv/{pixUrlAccessToken}` and `GET /cobv/{txid}` belong to
different servers there, so 55 of its 57 operations are imported.

**Record a real API.** Give the mock the address of the real one and choose
*record*: requests pass through and each answer is kept, one per path and query.
Turn it off and the recordings answer alone. With *fallback*, only what the mock
does not know goes out. Bodies of a POST are not told apart.

**Packs** are complete servers: `pix` (from charge to webhook and refund), `llm`
(an OpenAI-compatible chat API) and `flaky` (one route per kind of failure).

## Routes

`/orders/:id` and `/orders/{id}` are the same. `*` at the end takes the rest of
the path. The most specific route wins, whatever the order.

A route has scenarios. Which one answers is decided by, in this order: the first
rule that matches; a random choice by `weight`; the next in the sequence; the
active scenario. A sequence can count separately for each value of an expression,
such as `params.id`, and at its end repeat, stay or return to the active scenario.

A scenario can also misbehave: `close`, `reset`, `truncate`, `hang`, `slow` or
`invalid-json`; wait a random time; or answer as server-sent events.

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

The `actions` of a scenario `set`, `add`, `merge` or `delete` values when it answers.
Rules can test them with *state*. **Reset** forgets everything and restarts
sequences.
