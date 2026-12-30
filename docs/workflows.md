# Workflows

A workflow is a canvas with your tests in the order they run, the webhooks, mocks and
servers they call, and what happened in each run. Each test can wait for another one, gets
the values that one saved, and may run only when it failed.

![A workflow on its canvas: tests from top to bottom, with lines to the mocks and webhooks they use](screenshots/workflow.webp)

- [Make one](#make-one)
- [Connect tests](#connect-tests)
- [What is on the canvas](#what-is-on-the-canvas)
- [Change things where you see them](#change-things-where-you-see-them)
- [Run it and watch](#run-it-and-watch)
- [In a file and in CI](#in-a-file-and-in-ci)
- [With an agent](#with-an-agent)
- [Keys](#keys)

## Make one

Open **Workflows → New workflow** and choose how to begin:

- **From tests I choose** puts those tests on the canvas with everything they call.
- **Everything in this workspace** shows all tests, webhooks and mocks at once.
- **Empty canvas** is for building piece by piece.
- **A working example** makes an order, announces its payment and refunds it, against a mock
  of its own. Run it, make the mock refuse the refund, and run it again to see it take
  another way.

## Connect tests

Drag from the dot below a test to the one that comes next, or click the dot and choose it
from the menu. An arrow has a condition, which you change by clicking it:

| Condition | The next test runs |
| --- | --- |
| if it passes | when this one passed. This is what a new arrow has |
| if it fails | when this one failed, to clean up, report or try another way |
| either way | in both cases |

What a test saved is handed on along the arrows, together with its cookies: after *Place an
order* has saved `orderId`, the next tests can use `{{orderId}}`. Tests without an arrow
between them do not share anything.

A test with several arrows runs when **all** of them agree, or when **one is enough**, as you
choose. One whose condition was not met is shown as not run, and does not count as a failure.
Tests run one at a time, from top to bottom where the arrows leave a choice. Turn on
**Branches at the same time** beside the canvas and those that do not wait for each other run
together, up to ten at once. Leave it off when they change the answers of the same mock.

Each card can have **values** of its own, used instead of the variables of the test, and a
**wait** before it begins. That way the same test can stand on the canvas twice, once for each
case.

## What is on the canvas

| Card | |
| --- | --- |
| Test | Its number in the order, its steps and what became of each. A bar beside some of them marks steps that run at the same time |
| Webhook or mock | Its address, its routes and which response is active |
| Server | Your app (`{{baseUrl}}`) or another address that the tests call |
| Note | A text in one of six colors, for whoever reads this next |

The lines are drawn from what the steps say, so they are always up to date:

| Line | |
| --- | --- |
| Green, red or grey arrow between tests | what runs after what |
| Blue | a step calls something, or sends an event to it |
| Dashed purple | a step waits for something to arrive there |
| Dotted orange | a step changes what a mock answers |
| Dotted grey | your app calls it, as far as a test expects that |
| Grey | a webhook passes on to it, or a mock calls it back |

Choose a card, and what it has nothing to do with steps back. **Put everything in order**
arranges all cards; everything can be undone. Changes are saved as you make them.

## Change things where you see them

![A step of a test, open beside the canvas](screenshots/workflow-step.webp)

Click a test to see its arrows, steps and values beside the canvas, and a step to edit it
with the same editor the test has on its own page. Click a route of a mock to choose the
response that is active, and see the latest requests it received.

Drag from the dot of a test **to a webhook or a mock** to add a step: call it, send it an
event, expect that it was called, or change what it answers.

Deleting a card takes it off the canvas only. The test or mock stays, and so do its runs.
The pages of a test and of an endpoint say which workflows they are part of.

## Run it and watch

**Run** (<kbd>Ctrl</kbd> <kbd>Enter</kbd>) runs the workflow in the
[environment](tests.md#environments-and-secrets) that is chosen. Every step shows its result
as it happens, and a webhook or mock lights up when a request arrives. The panel lists the
latest runs; choose one to see it on the canvas, or open it for everything that was sent and
received.

Choose cards to run only those, or **Run from here** on a test to run it and what comes after
it. A test that needs a value of an earlier one then falls back to its own variables. The menu
has **Run, and stop at the first failure**. Under **Run by itself** a workflow repeats every few
minutes, hours or days while Sidegate is running.

## In a file and in CI

Workflows are part of `sidegate.yaml`. **See as text** in the menu shows how yours is written:

```yaml
sidegate: 1
endpoints:
  - slug: shop
    name: Shop
    type: mock
    routes:
      - { methods: [POST], path: /orders, scenarios: [{ name: Created, status: 201, body: { id: "o-{{randomInt}}" } }] }
      - { methods: [POST], path: "/orders/:id/refunds", scenarios: [{ name: Refunded, status: 201 }, { name: Refused, status: 409 }] }

tests:
  - name: Place an order
    steps:
      - request: POST {{sidegate}}/shop/orders
        checks: [{ status: 201 }]
        save: { orderId: body.id }
  - name: Refund the order
    steps:
      - request: POST {{sidegate}}/shop/orders/{{orderId}}/refunds
        checks: [{ status: 201 }]
  - name: Report the failure
    steps:
      - request: POST {{sidegate}}/shop/orders
        body: { note: "{{orderId}} was not refunded" }

workflows:
  - name: An order and its refund
    nodes:
      - test: Place an order
      - test: Refund the order
        wait: 1s
      - test: Report the failure
      - endpoint: shop
      - note: The report only runs when the refund was refused.
    links:
      - { from: Place an order, to: Refund the order }
      - { from: Refund the order, to: Report the failure, when: failed }
```

A card without `at: [x, y]` gets a place by itself, so a file can be written without thinking
about the canvas. `values`, `wait`, `needs: any` and `open: false` are optional.

```bash
sidegate test --file sidegate.yaml --workflow "An order and its refund"
```

Everything else is as with [tests in CI](tests.md#in-a-file-and-in-ci): `--start` runs your app,
`--reporter junit` writes a report, and the command ends with code 1 when a test failed.

## With an agent

Everything on the canvas is open to an [AI agent](agents.md). It can read a workflow with all its
connections, build one from a description, add and connect tests, change conditions and
values, run it, and read what happened. What it changes appears on your screen at once, and
is one step to undo. You can both work on it at the same time: what you change is kept.

> Build a workflow for our checkout: an order is placed, paid by webhook and refunded. If the
> refund fails, check that the customer is told.

> Look at the workflow "Release check" and tell me which mocks no test covers.

It works within what you allow it. Only you can put a workflow on a schedule, and a workflow
that an agent wrote passes on values and secrets only as far as you agreed.

## Keys

| | |
| --- | --- |
| <kbd>Tab</kbd>, <kbd>Enter</kbd> | go from card to card, and choose one |
| Arrow keys | move the chosen cards, further with <kbd>Shift</kbd> |
| <kbd>Delete</kbd> | take the chosen cards or arrow away |
| <kbd>Ctrl</kbd> <kbd>Z</kbd>, <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Z</kbd> | undo, redo |
| <kbd>Ctrl</kbd> <kbd>A</kbd> | choose all cards |
| <kbd>+</kbd> <kbd>−</kbd> <kbd>0</kbd> <kbd>1</kbd> | zoom in, out, to actual size, and to everything |
| <kbd>Ctrl</kbd> <kbd>Enter</kbd> | run |

With a mouse, the wheel moves the canvas and zooms with <kbd>Ctrl</kbd>; dragging with
<kbd>Shift</kbd> chooses several cards, and a double click adds something at that place. On a
phone the same workflow is a list, in which everything can be changed as well.
