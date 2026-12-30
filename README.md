<div align="center">

# Sidegate

**Build and test webhook and API integrations on your own computer.**

See every webhook, imitate the APIs your app depends on, and test the whole flow
from end to end. On screen, from the command line, in CI, or through your AI agent.

[![npm](https://img.shields.io/npm/v/sidegate?color=cb3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/sidegate)
[![CI](https://github.com/ryan-mf-eloy/sidegate/actions/workflows/ci.yml/badge.svg)](https://github.com/ryan-mf-eloy/sidegate/actions/workflows/ci.yml)
[![Node.js 24.2+](https://img.shields.io/badge/node-%3E%3D24.2-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![MCP](https://img.shields.io/badge/AI_agents-MCP-555555)](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/agents.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-555555)](https://github.com/ryan-mf-eloy/sidegate/blob/main/LICENSE)

[Quick start](#quick-start) · [Features](#features) · [Commands](#commands) · [Documentation](#documentation) · [Help](#when-something-is-wrong) · [Changelog](https://github.com/ryan-mf-eloy/sidegate/blob/main/CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/dashboard-light.webp">
  <img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/dashboard.webp" alt="Sidegate dashboard with the traffic of the last day and the latest requests">
</picture>

</div>

## Why Sidegate

Integrating a payment provider, or any other service, usually means waiting for a sandbox
you do not control. Sidegate runs on your computer and plays both sides of the conversation.

| You want to | Sidegate gives you |
| --- | --- |
| See what a provider really sends | [An address that keeps every request](#webhooks), byte by byte, checks its signature and passes it to your app |
| Receive events without an account there | [Signed events of 11 providers](#provider-events), also repeated, out of order or forged |
| Work before the real API is ready | [A mock server](#mock-servers) with answers, errors, delays and callbacks of your choice |
| Know that the whole flow works | [End-to-end tests](#end-to-end-tests) of your API, your webhooks and what your app sends to others |
| See how everything connects | [A canvas](#workflows) where tests run one after another, with the mocks and webhooks they use |
| Leave the work to an agent | [48 tools for Claude, ChatGPT, Gemini, Cursor and others](#ai-agents), within limits you set |

No account, no cloud, no telemetry. Everything stays in one SQLite file. It is a tool for
development and tests, not a gateway for production.

## Quick start

You need [Node.js](https://nodejs.org) **24.2 or newer**.

**1. Start it.** The interface opens at <http://localhost:4600>.

```bash
npx sidegate start --open
```

**2. Look around.** Choose **Load sample data** on the first screen: a mock, a webhook and a
test that work together, and a canvas that shows how. One click removes them again.

**3. Receive your first request.** Create a webhook called *Example* and send it something. It
appears on screen at once.

```bash
curl -i -X POST http://localhost:4601/example \
  -H 'content-type: application/json' \
  -d '{"type":"checkout.completed","id":"evt_123"}'
```

To keep Sidegate, and to connect AI agents, install it:

```bash
npm install --global sidegate
```

<p align="center"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/how-it-works.webp" alt="The page How it works, with what Sidegate does and the words it uses" width="820"><br><sub><b>How it works</b>, in the menu, explains what Sidegate does and every word it uses.</sub></p>

<details>
<summary><b>With Docker</b></summary>
<br>

```bash
docker build -t sidegate https://github.com/ryan-mf-eloy/sidegate.git
```

```bash
docker run -p 127.0.0.1:4600:4600 -p 4601:4601 -v sidegate:/data sidegate
```

It prints a token to sign in with, because its interface can be reached from outside
the container. For the container, `localhost` is itself: forward to
`http://host.docker.internal:3000` to reach an app on your computer. On Linux that name
needs `--add-host=host.docker.internal:host-gateway`.

</details>

<details>
<summary><b>From a copy of the repository</b></summary>
<br>

```bash
git clone https://github.com/ryan-mf-eloy/sidegate.git
```

```bash
cd sidegate && npm ci && npm start
```

</details>

<details>
<summary><b>Coming from Sidedoor</b></summary>
<br>

Sidegate used to be called Sidedoor. [What you had keeps working](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/reference.md#coming-from-sidedoor).

</details>

## Features

**[Webhooks](#webhooks)** · **[Provider events](#provider-events)** · **[Mock servers](#mock-servers)** · **[Realtime and GraphQL](#realtime-and-graphql)** · **[End-to-end tests](#end-to-end-tests)** · **[Workflows](#workflows)** · **[AI agents](#ai-agents)** · **[Public access](#public-access)** · **[In your code and CI](#in-your-code-and-ci)** · **[The interface](#the-interface)**

### Webhooks

An address that keeps everything it receives, exactly as it arrived, and passes it on to
your app.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/webhook-inspector.webp" alt="Live list of requests with the body of a Stripe event beside it"></a>

- **Everything is kept:** bytes, headers, query, the answer and how long it took. Search in all of
  it, pin requests and write notes.
- **Signatures are checked** for Stripe, GitHub, Shopify, Slack, Twilio, Meta, Discord, Mercado
  Pago, PagBank, Woovi, Standard Webhooks and any other HMAC. When one does not match, the
  request says why.
- **Your app gets it too,** and its answer goes back to the sender. Rules can forward, answer,
  change or drop a request by its content.
- **Send any request again,** changed if you like and signed anew.
- Ask for a token, a key or a password, limit the rate, and check bodies against a JSON Schema.

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#receive-the-first-request"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/new-webhook.webp" alt="Creating a webhook, with what will happen to a call beside the form"></a><br><b>Create one.</b> What will happen to a call is shown while you type.</td>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/overview.webp" alt="The way of a call through a webhook, in six parts"></a><br><b>See the way of a call.</b> Each part leads to where it is changed.</td>
  </tr>
  <tr>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#forward-to-your-app"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/forwarding.webp" alt="Forwarding to an app, with a rule that answers directly"></a><br><b>Forward and decide.</b> Rules look at headers, body, query or method.</td>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#look-at-a-request"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/request.webp" alt="One request in full, with its signature, headers and body"></a><br><b>One request in full,</b> to copy as curl or code.</td>
  </tr>
  <tr>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#replay"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/replay.webp" alt="Sending a request again with another body and a new signature"></a><br><b>Replay,</b> as it was or edited, with a signature that is still valid.</td>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#compare"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/compare.webp" alt="Differences between two events, line by line"></a><br><b>Compare two requests:</b> body, headers, query and answers.</td>
  </tr>
</table>

Guide: [Webhooks](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md)

### Provider events

Realistic events with a valid signature, without an account at the provider.

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#send-signed-events"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/send-event.webp" alt="Choosing a provider and an event to send"></a><br><b>Send signed events</b> of 11 providers: Stripe, GitHub, Shopify, Slack, Mercado Pago, PagBank, Pagar.me, Asaas, Efí, Woovi and Standard Webhooks.</td>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#test-repeats-and-order"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/simulation.webp" alt="Result of repeated, unordered and forged deliveries"></a><br><b>Test repeats and order.</b> Providers send twice, late and out of order. Find out what your app does then, and whether it lets forged events in.</td>
  </tr>
</table>

```bash
sidegate send stripe payment_intent.succeeded --to stripe-events
```

Guide: [Send signed events](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md#send-signed-events)

### Mock servers

A stand-in for an API that is not ready, costs money, or never fails when you need it to.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/mocks.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/mock-server.webp" alt="A mock with its routes, and the responses of one of them"></a>

- **Many routes,** with parameters in the path and as many responses as you need for each.
- **Rules pick the answer** from what was sent. Or the answers come in turn, or at random.
- **It remembers:** what one call creates, another can read.
- **It fails on purpose:** slow, cut off, reset, no answer at all, or JSON that is not valid.
- **It calls back** after the answer, with a delay, a signature and retries, like the real one.
- **Values are made up for you:** ids, dates, names, e-mail addresses, and parts of the request.

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/mocks.md#rules"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/mock-rules.webp" alt="Rules that pick a response by header and body"></a><br><b>Rules.</b> An amount above a limit is declined, for example.</td>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/mocks.md#callbacks"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/callbacks.webp" alt="Callbacks sent after a call, with each attempt"></a><br><b>Callbacks,</b> with every attempt and why it failed.</td>
  </tr>
  <tr>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/mocks.md#start-from-something-you-have"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/new-mock.webp" alt="Ready-made servers for Pix, chat completions and an unreliable API"></a><br><b>Ready-made servers:</b> Pix, chat completions and an API that keeps failing.</td>
    <td valign="top"><b>Or start from what you have.</b><br><br>OpenAPI 3 and Swagger 2<br>Postman collections<br>HAR recordings of a browser<br>curl commands<br>The real API: calls pass through and its answers are recorded</td>
  </tr>
</table>

```bash
sidegate import openapi.yaml
```

Guide: [Mock servers](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/mocks.md)

### Realtime and GraphQL

Scripted conversations for **WebSocket** and **Socket.IO 4**, and a **GraphQL** server from your
schema, with subscriptions.

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/realtime.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/realtime.webp" alt="Messages of a WebSocket session, with the token hidden"></a><br><b>Every message of a session,</b> with tokens and passwords hidden.</td>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/realtime.md#graphql"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/graphql.webp" alt="A GraphQL schema with example answers"></a><br><b>GraphQL.</b> Operations are checked against the schema and answered with your examples.</td>
  </tr>
</table>

Guide: [Realtime and GraphQL](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/realtime.md)

### End-to-end tests

A test calls your API, sends the webhooks a provider would send, watches what your app sends
to the services it depends on, and compares all of it with what you expect.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/test-editor.webp" alt="A test with its steps as a picture, two of them side by side, and the request and checks of one of them"></a>

- **Written by clicking:** run a step and click a value of the answer to check it, or to use it
  later. Captured requests become a test as well.
- **Both ends:** expect that your app called a mock once, twice or not at all, and with what.
- **At the same time:** drag one step beside another and both start together. Say how many may
  pass, and a race for the last item is a test.
- **What real tests need:** environments with secrets, rows of data, loops, retries, conditions,
  shared steps and a clean-up that always runs.
- **Runs anywhere:** by hand, on a schedule, or in CI, with JUnit, HTML and JSON reports.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md#at-the-same-time"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/test-together.webp" alt="Two people buy at the same time, and only one of them may get the last item"></a>

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/tests.webp" alt="The tests of a workspace by suite, with the last results of each"></a><br><b>All tests at a glance,</b> with their latest results.</td>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md#what-a-run-shows"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/test-run.webp" alt="A failed run with what was expected and what came"></a><br><b>What was expected, and what came.</b></td>
  </tr>
  <tr>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md#environments-and-secrets"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/environments.webp" alt="An environment with an address and a secret key"></a><br><b>Environments.</b> The same tests against your computer or staging. Secrets are never shown again.</td>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md#bring-tests-from-other-tools"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/test-import.webp" alt="Importing a Postman collection as a test"></a><br><b>Bring your tests</b> from Postman, Insomnia, Hoppscotch, Bruno, OpenAPI, HAR, <code>.http</code> files or curl.</td>
  </tr>
</table>

One command starts your app, runs the tests of a file and stops everything again:

```bash
sidegate test --file sidegate.yaml --start "npm start" --wait-for http://localhost:3000/health
```

```text
✗ A paid order reaches the provider once [small] (46 ms)
    ✓ Buy (39 ms)
    ✗ Payments received exactly 1 request (2 ms)
        Payments should have received exactly 1 request, but got 2
          request: POST /payments/charges
✓ A refused card is explained (9 ms)
✓ A repeated event is handled once (12 ms)
```

Guide: [End-to-end tests](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md)

### Workflows

Your tests on a canvas, in the order they run, with every webhook, mock and server they call.
Connect them, press Run and watch each step.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/workflows.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/workflow.webp" alt="A workflow on its canvas: tests from top to bottom, with lines to the mocks and webhooks they use"></a>

- **Drag to connect:** a test runs after another one, gets what it saved, and can be the way out
  when it failed.
- **Everything in one place:** edit a step, choose what a mock answers and read the latest
  requests without leaving the canvas.
- **Always true:** the lines come from what the steps do, and light up when something happens.
- **For people and agents:** an AI agent can build, change and run the same canvas while you look
  on. It is plain text in `sidegate.yaml`, and one command in CI.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/workflows.md#change-things-where-you-see-them"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/workflow-step.webp" alt="A step of a test, open beside the canvas"></a>

Guide: [Workflows](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/workflows.md)

### AI agents

An MCP server with **48 tools**. Your agent creates mocks, sends events, reads what arrived,
writes and runs tests, and tells you why something failed. You decide what it may do.

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/agents.md#install"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/agents-connect.webp" alt="Agents that can be connected"></a><br><b>Connected in a few clicks:</b> Claude Code and Desktop, Codex and ChatGPT desktop, Gemini CLI, Antigravity, Cursor, VS Code, Devin, Zed, JetBrains, Cline, Goose and any other MCP client.</td>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/agents.md#permissions"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/agents.webp" alt="An agent waiting to be let in, with its code and permissions"></a><br><b>Let in by you.</b> A new agent shows a code, and you choose what it may do.</td>
  </tr>
  <tr>
    <td valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/agents.md#permissions"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/approval.webp" alt="An agent asks to forward a webhook to another address"></a><br><b>Asked first.</b> What is sensitive waits for you, with exactly what would happen.</td>
    <td valign="top"><b>Things to ask</b><br><br>“Create a mock of this API from its OpenAPI file, with an error for each status it documents.”<br><br>“Send a Stripe payment to my webhook, and tell me why my app answered 500.”<br><br>“Write end-to-end tests for the checkout, and run them.”</td>
  </tr>
</table>

```bash
sidegate mcp install --client claude-code
```

Guide: [AI agents](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/agents.md)

### Public access

When a real provider must reach your computer, open a tunnel with **Tailscale Funnel**,
**Cloudflare Tunnel** or **ngrok**. Before it opens you see what becomes reachable, and what is
unprotected. The interface is never part of it.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/public-access.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/public-access.webp" alt="Public access turned on, with the address of each webhook"></a>

Guide: [Public access](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/public-access.md)

### In your code and CI

**In a JavaScript test,** in memory and on free ports:

```js
import { startSidegate } from 'sidegate';

const sg = await startSidegate();
const api = await sg.mock({
  method: 'POST', path: '/charges',
  status: 402, body: { error: 'card_declined' },
});

await checkout({ paymentsUrl: api.url });      // your code
await api.verify({ method: 'POST' }, { exactly: 1 });
await sg.stop();
```

**In Git,** as one file with mocks, webhooks and tests. Secrets are not written to it:

```bash
sidegate export sidegate.yaml
```

```bash
sidegate start --db :memory: --config sidegate.yaml
```

**From any language,** through an HTTP API with an OpenAPI description at
`http://localhost:4600/__sd/api/v1/openapi.json`.

<a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/reference.md#configuration-file"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/config-file.webp" alt="Settings, with the workspace as a file, the history that is kept and the storage used" width="640"></a>

Guides: [In your own tests](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/testing.md) · [Configuration file](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/reference.md#configuration-file)

### The interface

Light or dark, with the keyboard alone, and on a phone.

<p align="center"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/phone.webp" alt="Dashboard, webhook and mock on a phone" width="720"></p>

<table>
  <tr>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/reference.md#keyboard"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/search.webp" alt="Search with endpoints, tests and requests that contain a word"></a><br><b>Search everything</b> with <kbd>Ctrl</kbd> <kbd>K</kbd>: endpoints, tests, actions and the text of requests.</td>
    <td width="50%" valign="top"><a href="https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/reference.md#workspaces-and-projects"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/webhooks.webp" alt="Webhooks of a workspace, grouped by project"></a><br><b>Keep order</b> with projects, and with workspaces for each client.</td>
  </tr>
</table>

<sub>The pictures show demo data from <code>sidegate seed</code>, with a few additions. The public address is an example.</sub>

## Commands

| Command | What it does |
| --- | --- |
| `sidegate start --open` | Start, and open the interface |
| `sidegate send stripe charge.refunded --to my-webhook` | Send a signed event; without arguments, list them |
| `sidegate import openapi.yaml` | Make a mock from OpenAPI, Swagger, Postman, HAR or curl |
| `sidegate test` | Run the tests of the open Sidegate, or of a file |
| `sidegate export` and `sidegate apply` | Write your setup to a file, and bring it back |
| `sidegate mcp install --client claude-code` | Add Sidegate to an agent; `sidegate mcp clients` lists them |
| `sidegate backup` | Copy the database |

All of them, with every option and setting, are in the [reference](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/reference.md).

## Documentation

| Guide | Read it to |
| --- | --- |
| [Webhooks](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/webhooks.md) | Receive, check, forward, replay and compare; send signed events |
| [Mock servers](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/mocks.md) | Imitate an HTTP API |
| [Realtime and GraphQL](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/realtime.md) | Script conversations and answer operations |
| [End-to-end tests](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/tests.md) | Test your API, webhooks and what your app sends to others |
| [Workflows](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/workflows.md) | Connect tests on a canvas and watch the whole flow run |
| [AI agents](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/agents.md) | Connect an agent and decide what it may do |
| [In your own tests](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/testing.md) | Use Sidegate from test code or a pipeline |
| [Public access](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/public-access.md) | Let a real provider reach your computer |
| [Reference](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/reference.md) | Commands, settings, configuration file, API, data and upgrades |

## How it is built

```text
Browser ─────────────► Admin   :4600 ──► interface, API ───► SQLite
Provider or client ──► Ingest  :4601 ──► webhooks, mocks ──► SQLite
Tunnel ──────────────► Ingest  :4601 only
AI agent ─► sidegate mcp ─► Admin :4600/mcp (permissions, approvals)
```

| Listener | Reached from | Does |
| --- | --- | --- |
| Admin, `4600` | this computer | Interface, API, agent connection |
| Ingest, `4601` | your network, and the tunnel if you open one | Webhooks and mocks, each under its own `/<slug>` |

The two share one database but never each other's routes.

<details>
<summary><b>Where things are in the code</b></summary>
<br>

```text
bin/                     the command
src/server.js            start, stop and the two listeners
src/api/                 API routes and their description
src/ingest/              webhooks, mocks and GraphQL over HTTP
src/realtime-hub.js      WebSocket, Socket.IO and GraphQL subscriptions
src/event-dispatcher.js  queue of callbacks, kept across restarts
src/store.js             database access; src/db.js converts older versions
src/tests/               end-to-end tests: steps, checks, runs, imports, reports
src/mcp/                 agents: tools, permissions, approvals, bridge, installers
src/packs/               ready-made servers
src/sdk.js               use inside tests
src/lib/                 signatures, matching, templates, imports, tunnels
public/                  the interface, without a framework or a build step
test/                    unit, API, transport, database and browser tests
docs/adr/                why it is built this way
```

Decisions: [callback queue](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/adr/0001-durable-scenario-event-queue.md) ·
[realtime protocols](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/adr/0002-realtime-protocol-multiplexer.md) ·
[agents over MCP](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/adr/0003-agents-over-mcp.md) ·
[routes of a mock](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/adr/0004-mock-routes.md)

</details>

## Security

- **Only this computer** reaches the interface and the API, and no tunnel includes them. Web
  pages from elsewhere are refused, and nothing Sidegate forwards, replays or calls back can
  reach them.
- **When in doubt it refuses:** an empty secret never matches.
- **Agents have their own tokens and permissions.** What is sensitive waits for you on screen,
  and text from a webhook is marked as untrusted. See [the guide](https://github.com/ryan-mf-eloy/sidegate/blob/main/docs/agents.md#permissions).
- **Credentials stay hidden** in API answers, exports, and the history of callbacks and realtime
  sessions. Captured webhooks are kept as they came, credentials included.
- **The database is readable by you alone.** Do not commit or share it.

> **A public address is public.** Require authentication or signatures before you open one.

Found a vulnerability? Open an issue that only says so, without details, and you will be
told where to send them.

## When something is wrong

| What you see | What to do |
| --- | --- |
| `Sidegate needs Node.js 24.2 or newer` | Install a newer Node.js. `node --version` shows yours |
| `already in use` at start | Another program has the port: `sidegate start --port 4700 --ingest-port 4701` |
| `already running with this database` | Sidegate is open already, perhaps started by an agent. Open <http://localhost:4600> |
| A webhook gets `404` | The address is `http://localhost:4601/<slug>`, on port 4601 and not 4600 |
| A webhook gets `401` | The signing secret is missing, or not the one the provider signs with. The request, in **Traffic**, says what did not match |
| A webhook gets `502` | Your app did not answer. The request says why, and can be replayed |
| A mock gets `405` | The path exists, but not with this method |
| `Host not allowed` | Add the name to `SIDEGATE_ALLOWED_HOSTS` |
| An agent sees only `connect_sidegate` | It waits for you under **AI agents** |

Something else? [Open an issue](https://github.com/ryan-mf-eloy/sidegate/issues).

## Development

```bash
npm ci && npm run dev
```

| Command | Purpose |
| --- | --- |
| `npm test` | Unit, API and transport tests |
| `npm run test:e2e` | Browser tests; first run `npx playwright install chromium` once |
| `npm run lint` | Code style and common mistakes |
| `npm run seed`, `npm run reset` | Load demo data, or start over with it |

Tests use free ports and temporary databases, and need no accounts. They run on Linux,
macOS and Windows for every pull request. Change the closest test with the behaviour,
keep the two listeners apart, and add a short ADR for a new dependency, storage format
or boundary.

## License

[MIT](https://github.com/ryan-mf-eloy/sidegate/blob/main/LICENSE). Fonts, icons and logos keep [their own terms](https://github.com/ryan-mf-eloy/sidegate/blob/main/THIRD_PARTY.md).
