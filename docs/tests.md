# End-to-end tests

A test in Sidegate does what a careful person would do: it calls your API, sends the
webhooks a provider would send, watches what your app sends to the services it depends
on, and compares all of it with what you expect. Write it on screen or in a file, and
run it by hand, on a schedule, or in CI.

- [Your first test](#your-first-test)
- [Steps](#steps)
- [Checks](#checks)
- [Variables and saved values](#variables-and-saved-values)
- [Environments and secrets](#environments-and-secrets)
- [One test, many rows](#one-test-many-rows)
- [At the same time](#at-the-same-time)
- [Conditions, retries and loops](#conditions-retries-and-loops)
- [What a run shows](#what-a-run-shows)
- [Run by itself](#run-by-itself)
- [In a file and in CI](#in-a-file-and-in-ci)
- [Bring tests from other tools](#bring-tests-from-other-tools)
- [With an agent, or from code](#with-an-agent-or-from-code)
- [Good to know](#good-to-know)

![The tests of a workspace by suite, with the last result of each](screenshots/tests.webp)

## Your first test

1. Open **Tests** and choose **Start with an empty test**.
2. Write the address of a request, for example `{{baseUrl}}/orders`, and press **Run**.
   Nothing has to be saved first.
3. The answer appears under **What happened**. Click the name of a value to check it, or
   to save it for a later step.
4. Add the next step with **Add step**, or with the **+** between two of them. Drag a step
   above or below another to change the order, or to its side to run both
   [at the same time](#at-the-same-time). Without dragging, **Move…** in the menu of a step
   shows every place it can go to. **Run up to here** tries only the part before it.

![A test with its steps as a picture on the left, two of them side by side, and what one of them does on the right](screenshots/test-editor.webp)

<kbd>Ctrl</kbd> <kbd>Enter</kbd> runs the test and <kbd>Ctrl</kbd> <kbd>S</kbd> saves it. The arrow keys go
from step to step; with <kbd>Alt</kbd> they move the chosen one: up and down, into a loop and out of
it, among the lanes, and with <kbd>Alt</kbd> <kbd>→</kbd> beside the one above it. A run of
changes that are not saved says nothing about the stored test, so it does not change its
state in the list.

There are examples under **New test**, and captured requests can become a test: select them in
the traffic of a webhook or mock and choose **Make a test**.

## Steps

| Step | What it does |
| --- | --- |
| **Request** | Calls any HTTP address with a JSON, form, file, GraphQL or text body. Cookies carry over to the next request unless you turn that off, redirects are followed, and it can be sent many times at once |
| **Event** | Sends an event of one of [11 providers](webhooks.md#send-signed-events) with a valid signature, to your app or to a webhook of Sidegate; also repeated, out of order, badly signed or signed long ago |
| **Expect a call** | Waits until a mock or webhook was called with certain content, and counts how often. It also makes sure that something was *not* called |
| **Change a mock** | Chooses its response, makes its next calls fail with any status, gives it values to remember, or starts it over |
| **WebSocket** | Sends messages and expects others |
| **Wait**, **Set values**, **Check values** | Small helpers |
| **Another test** | Runs its steps here, for what several tests share, such as signing in |
| **Loop** | Repeats steps a number of times, or once for each item of a list |
| **At the same time** | Runs steps side by side, with a rule for how many must pass |

Steps run from top to bottom. When one fails the test stops, unless **Go on if it
fails** is on. **Clean-up** steps always run at the end, whatever happened before.

### Watch what your app sends

Point your app at a mock instead of the real service. *Expect a call* looks at everything
that arrived since the test began, so it does not matter whether the call came before or
after the step. If nothing matches in time, the result lists the closest calls and how
they differ.

- *At least* and *between* stop waiting as soon as there are enough calls.
- *Exactly* then watches for one more second, or as long as you say, because one call too
  many often comes a little later.
- *Not at all* and *at most* watch for the whole time.

The response a test chose and the failures it ordered end with the test; the saved setup of
the mock is never touched. What a mock *remembers* stays, as after any call, until a step
starts it over.

## Checks

| Look at | Compare |
| --- | --- |
| Status, a field of the body such as `items[0].sku`, a header, the body as text, the time in ms, the size | is, is not, contains, is there, is empty, more or less than, one of, has *n* items, is of a type, matches a pattern |
| Method, path, query and number of calls, for *Expect a call* | contains this JSON, where other fields are allowed and `"*"` stands for any value |
| Results of many requests: `p95`, `maxMs`, `failed` and others | fits this JSON Schema |

- All checks of a step are looked at, not only up to the first that fails.
- A request without a check of its status fails when the status is 400 or above.
- `10` and `"10"` count as equal, because values from a form are text. To tell them
  apart, check the type as well.

## Variables and saved values

Write `{{name}}` anywhere in a step. A value comes, in this order, from the command line
or whoever started the run, a saved value, the row of data, the environment, and the test.
What a test says is a default, so choosing another environment is enough to point it
somewhere else.

Save a value under **Save for later**: `orderId` from `body.order.id`, or from the text of
an answer with a pattern such as `code=(\d+)`. The same generators as in
[mocks](mocks.md#templates) are there, for example `{{uuid}}`, `{{now "+1d"}}`,
`{{randomInt 1 100}}` and `{{fake.email}}`. `{{sidegate}}` is the address of your mocks and
webhooks.

The id of an event that was sent is `result.sent.id`: save it to look for what your app made
of it.

`{{amount | number}}` inside quotes puts a number into JSON; other filters work as in mocks.

## Environments and secrets

![An environment with an address and a secret key](screenshots/environments.webp)

The same tests can run against your computer and a staging server. Keep what differs under
**Tests → Environments** and choose one at the top. Mark a key as **Secret** and it is
never shown again. Its value is taken out of everything that is stored: requests, answers,
messages and reports. So are the credentials of a step and values whose names say what
they are, such as `token` or `password`. In `sidegate.yaml` all of them are written as
`${VARIABLES}`; one that is not set keeps the stored value, or is missing and said so.

## One test, many rows

Under **Variables and data**, add rows to the table. The test runs once for each, and every
column is a variable. A CSV or TSV file can be loaded. A column called `name` names the row in the
results.

## At the same time

Real people do not wait for each other. Drag a step to the side of another one, or press the
**+** at its side, and both start together. Each lane can have several steps, which run one
after another, and any kind of step can be in it.

![Two people buy at the same time, and only one of them may get the last item](screenshots/test-together.webp)

| To test | Do this |
| --- | --- |
| **A race:** two people want the last item, or a button is pressed twice | Put both requests side by side and say that **exactly 1** must pass |
| **Something slow while it happens:** a report is being made and the shop must go on answering | One lane starts the report, the other one uses the shop |
| **What arrives while you wait:** your app calls a webhook before it answers | One lane sends the request, the other one expects the call |
| **Several sources for the same thing** | **Any** must pass, and it ends when one does |
| **Independent things, faster** | Put them side by side. All must pass, as usual |
| **The same steps by many at once** | A loop with **All rounds at the same time** on, and how many **at once** |

Click the head of the block to say how it is judged:

- **Must pass:** all of them, any, or exactly as many as you say. When not all have to, a lane
  that does not pass is shown in grey and is not a failure.
- **Ends when** all are done, the first is done, or one fails. The others are stopped then.
- **Most at once** and **Start apart** spread them out, for example a new one every 200 ms.
- **Checks** compare the whole block: how long it took, and how many passed, failed or were
  stopped.

Every lane has cookies of its own, so two people can be signed in at once. What a lane saves
is there for the steps after the block. A step that needs what a lane beside it saves is
marked with a warning, because that value may not be there yet: put it below that one.
After a run, bars show when each step ran and what overlapped.

## Conditions, retries and loops

Switch these on below what a step does:

- **Wait first** lets some time pass before the step.
- **Try again** repeats the step until it passes, for as long as you say. Use it for what takes
  a moment, such as a job in the background, instead of a fixed wait.
- **Only if** skips the step unless a variable has a certain value.
- **Go on if it fails** lets the rest of the test run. The test still fails.

A **Loop** repeats its steps a number of times or for each item of a list, one round after
the other or all at the same time. Inside, `{{item}}` is the current item and `{{index}}` its
position. Rounds that run at the same time have their own values and cookies.

Under **Settings**, a whole test can be tried again when it fails. One that passes only
then is marked as unstable.

## What a run shows

![A failed run with what was expected, what came, and the answer](screenshots/test-run.webp)

Every run is kept with what each step sent and received. Download a run as a page to
share, as JUnit XML for a CI server, or as JSON. Runs are cleaned up with the rest of the
[history](reference.md#data-limits-and-backups); the last 500 of a workspace are kept at most.

## Run by itself

Under **Settings → Run by itself**, a test can run every few minutes, hours or days while
Sidegate is running. A failure appears on screen and beside **Tests** in the sidebar.

## Several tests as one flow

Tests do not depend on each other. When one needs what another one did, connect them in a
[workflow](workflows.md): a canvas where a test runs after another, gets the values it saved,
and can be the way out when it failed.

## In a file and in CI

Tests and environments live in `sidegate.yaml` next to mocks and webhooks, or in a file of
their own. **See as text** in the menu of a test shows how it is written there.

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
          - { name: Approved, status: 201, body: { id: "ch_{{uuid}}", status: paid } }
          - { name: Declined, status: 402, body: { error: card_declined } }

environments:
  - name: CI
    variables: { shop: "http://localhost:3000" }
    secrets: { signingSecret: "${STRIPE_WEBHOOK_SECRET}" }

tests:
  - name: A paid order reaches the provider once
    suite: Checkout
    tags: [smoke]
    data:
      - { name: small, amount: 100 }
      - { name: large, amount: 999900 }
    steps:
      - name: Buy
        request: POST {{shop}}/checkout
        body: { amount: "{{amount | number}}", email: "{{fake.email}}" }
        checks:
          - status: 201
          - body.status: paid
          - time: { "<": 2000 }
        save: { orderId: body.id }
      - expect: payments
        method: POST
        where: [{ when: body, key: amount, value: "{{amount}}" }]
        exactly: 1
      - name: The order is confirmed in the background
        request: GET {{shop}}/orders/{{orderId}}
        retry: { within: 10s, every: 500ms }
        checks: [{ body.state: confirmed }]
    cleanup:
      - request: DELETE {{shop}}/orders/{{orderId}}

  - name: A refused card is explained
    suite: Checkout
    steps:
      - mock: payments
        respond: Declined
      - request: POST {{shop}}/checkout
        body: { amount: 100 }
        checks: [{ status: 402 }, { body.message: { contains: declined } }]

  - name: Only one gets the last item
    suite: Checkout
    steps:
      - name: Both buy at once
        together:
          - { name: Ana buys, request: "POST {{shop}}/checkout", body: { item: 7 }, checks: [{ status: 201 }] }
          - - { name: Bo looks first, request: "GET {{shop}}/items/7" }
            - { name: Bo buys, request: "POST {{shop}}/checkout", body: { item: 7 }, checks: [{ status: 201 }] }
        passes: 1

  - name: A repeated event is handled once
    suite: Webhooks
    steps:
      - event: stripe payment_intent.succeeded
        to: "{{shop}}/webhooks/stripe"
        secret: "{{signingSecret}}"
        duplicates: 2
      - event: stripe payment_intent.succeeded
        to: "{{shop}}/webhooks/stripe"
        secret: not the right one
        checks: [{ status: { ">=": 400 } }]
```

One command starts a Sidegate of its own with this file, starts your app, runs the tests
and stops both:

```bash
sidegate test --file sidegate.yaml --start "npm start" --wait-for http://localhost:3000/health
```

Mocks answer at `http://localhost:4601/<slug>` as usual; choose another port with
`--ingest-port`. The command ends with code 0 when everything passed, 1 when a test failed
and 2 when the tests could not be run. Without `--file` it uses the Sidegate that is open,
or `sidegate.yaml` in the current folder when none is.

```bash
sidegate test --tag smoke --env Staging --var amount=500
```

In GitHub Actions:

```yml
steps:
  - uses: actions/checkout@v5
  - uses: actions/setup-node@v5
    with: { node-version: 24 }
  - run: npm ci
  - run: npx sidegate test --file sidegate.yaml --start "npm start" --wait-for http://localhost:3000/health --reporter junit --out tests.xml
    env:
      STRIPE_WEBHOOK_SECRET: ${{ secrets.STRIPE_WEBHOOK_SECRET }}
  - uses: actions/upload-artifact@v5
    if: always()
    with: { name: tests, path: tests.xml }
```

### All the words

| Step | Written as |
| --- | --- |
| Request | `request: POST {{url}}/x` with `headers`, `query`, `body`, `form`, `multipart` or `graphql: { query, variables }`, `auth: { type: bearer, token }` (also `basic`, `apikey`), `cookies: false`, `timeout`, `followRedirects`, `times`, `concurrency` |
| Event | `event: stripe charge.refunded` with `to`, `secret`, `body`, `headers`, `sign`, `signedAgo`, `copies`, `duplicates`, `shuffle`, `concurrency`, `retries`, `badSignatures`; `event: custom` for a body of your own |
| Expect | `expect: slug` with `method`, `path`, `where`, `signature`, `exactly`, `atLeast`, `atMost`, `within`, `watch`, `onlyNew` |
| Mock | `mock: slug` with `respond: name` and `route`, `fail: 2` with `status`, `remember: { … }` or `reset: true` |
| WebSocket | `websocket: address or slug` with `messages: [{ send, expect, within }]` |
| Others | `wait: 2s`; `set: { … }`; `check: [ … ]`; `test: name` with `values`; `group: [ … ]` with `times`, `each`, `as`, `parallel` |
| At the same time | `together: [ step, [step, step], … ]`, where a list is a lane that runs in order, with `passes` (`all`, `any` or a number), `until` (`all`, `first` or `failure`), `concurrency` and `stagger`. The last four go with `group` and `parallel: true` too |
| Every step | `name`, `checks`, `save`, `when`, `delay`, `retry`, `continueOnFailure`, `enabled` |
| The test | `name`, `suite`, `description`, `tags`, `variables`, `data`, `steps`, `cleanup`, `timeout`, `retries`, `every`, `enabled` |

A check is `{ what: value }` or `{ what: { comparison: value } }`. The comparisons are
`is`, `not`, `contains`, `not_contains`, `exists`, `not_exists`, `empty`, `not_empty`, `>`,
`>=`, `<`, `<=`, `in`, `length`, `type`, `regex`, `not_regex`, `matches` and `schema`.
Times are written `500ms`, `10s`, `2m` or `1h`.

## Bring tests from other tools

![Importing a Postman collection as a test](screenshots/test-import.webp)

**Tests → Import** reads:

| From | What comes along |
| --- | --- |
| Postman 2.x | Requests in order, a test for each folder or for all of it, sign-in, variables and environments, and the assertions people write most |
| Insomnia, Hoppscotch, Bruno | The same; from Bruno one `.bru` file at a time |
| OpenAPI, Swagger | One request for each operation, with example values and a check of status and schema |
| HAR | The API calls of a browser recording. Cookies, credentials and passwords are left out, as variables to fill in |
| `.http` files, curl | Requests, variables and simple assertions |

Scripts are never run. What could not be turned into a check, assertions inside an `if`
among it, is shown before anything is created. A test that needs a value another one
saves, such as the token of a sign-in, begins with that other test.

## With an agent, or from code

An [AI agent](agents.md) can write, run and correct tests. A run that leaves your computer
or uses a secret waits for you.

What an agent saved keeps to what you agreed to then, also when you or the clock run it
later. The test says so at the top, with **Allow everything** to lift that; saving a change
of your own does the same. Addresses of an environment that you choose for a run are fine
either way.

From a JavaScript test, [the library](testing.md) runs the same steps:

```js
await sg.test({
  name: 'Checkout',
  variables: { shop: 'http://localhost:3000' },
  steps: [
    { request: 'POST {{shop}}/checkout', body: { amount: 4990 }, checks: [{ status: 201 }] },
    { expect: 'payments', exactly: 1 },
  ],
});
```

## Good to know

- One run at a time: tests share the mocks and webhooks of a workspace. A second run waits
  for the first.
- A test takes at most one minute unless its settings say otherwise.
- Requests go out from the computer where Sidegate runs. In a container, `localhost` is the
  container.
- Socket.IO can be served by a mock, but a test cannot speak it as a client.
- Patterns have a time limit, and answers are kept up to 64 KB each.
