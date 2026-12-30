<div align="center">

# Sidegate

**Build and test webhook and API integrations on your own computer.**

Capture and replay webhooks, imitate HTTP, WebSocket, Socket.IO and GraphQL APIs, send
signed provider events, test your app from end to end, and let your AI agent do all of it
within limits you set.
It runs on your machine and keeps everything in one SQLite file.

[![CI](https://github.com/ryan-mf-eloy/sidegate/actions/workflows/ci.yml/badge.svg)](https://github.com/ryan-mf-eloy/sidegate/actions/workflows/ci.yml)
![Node.js 24.2+](https://img.shields.io/badge/node-%3E%3D24.2-339933?logo=node.js&logoColor=white)
![SQLite](https://img.shields.io/badge/storage-SQLite-003B57?logo=sqlite&logoColor=white)
![MCP](https://img.shields.io/badge/agents-MCP-555555)
[![npm](https://img.shields.io/npm/v/sidegate)](https://www.npmjs.com/package/sidegate)
[![License: MIT](https://img.shields.io/badge/license-MIT-555555)](LICENSE)

[Quick start](#quick-start) · [Tour](#tour) · [Documentation](docs/README.md) · [AI agents](docs/agents.md) · [Changelog](CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/dashboard-light.webp">
  <img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/dashboard.webp" alt="Sidegate dashboard with traffic of the last day and the latest requests">
</picture>

</div>

## Contents

- [Why Sidegate](#why-sidegate)
- [Quick start](#quick-start)
- [Tour](#tour)
- [What it does](#what-it-does)
- [Documentation](#documentation)
- [Everyday use](#everyday-use)
- [How it works](#how-it-works)
- [Security](#security)
- [When something is wrong](#when-something-is-wrong)
- [Development](#development)
- [License](#license)

## Why Sidegate

Integrating a payment provider or any other service means waiting for a sandbox you do
not control. Sidegate gives you both sides of the conversation:

- **Receive** what a provider sends, check its signature and see every byte.
- **Imitate** the provider, with the errors, delays and callbacks you need to handle.
- **Test** the whole flow: what your app answers, what it sends on, and what it does when
  the provider fails or repeats itself.
- **Open a door** to the internet only when a real provider must reach you.

It is a tool for development and tests, not a gateway for production.

## Quick start

You need [Node.js](https://nodejs.org) **24.2 or newer**.

```bash
npx sidegate start --open
```

That is all it takes to try it. To keep it, and to connect AI agents, install it:

```bash
npm install --global sidegate
```

```bash
sidegate start --open
```

The interface opens at <http://localhost:4600>. Create a webhook called *Example* and
send it something:

```bash
curl -i -X POST http://localhost:4601/example \
  -H 'content-type: application/json' \
  -d '{"type":"checkout.completed","id":"evt_123"}'
```

It appears on screen at once. To look around with demo data instead, stop Sidegate,
run `sidegate seed` and start it again.

> [!NOTE]
> Sidegate used to be called Sidedoor.
> [What you had keeps working](docs/reference.md#coming-from-sidedoor).

<details>
<summary><b>From a copy of the repository</b></summary>

```bash
git clone https://github.com/ryan-mf-eloy/sidegate.git
```

```bash
cd sidegate && npm ci && npm start
```

</details>

<details>
<summary><b>With Docker</b></summary>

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

## Tour

<table>
  <tr>
    <td width="50%" valign="top"><a href="docs/webhooks.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/webhook-inspector.webp" alt="Live list of requests with the body of one beside it"></a><br><b>Webhooks as they arrive.</b> Signature, body, headers and what your app answered.</td>
    <td width="50%" valign="top"><a href="docs/webhooks.md#compare"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/compare.webp" alt="Differences between two events"></a><br><b>Compare two requests</b> and see what changed.</td>
  </tr>
  <tr>
    <td valign="top"><a href="docs/webhooks.md#send-signed-events"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/send-event.webp" alt="Sending a signed Stripe event"></a><br><b>Send signed events</b> of 11 providers, without an account there.</td>
    <td valign="top"><a href="docs/webhooks.md#test-repeats-and-order"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/simulation.webp" alt="Result of repeated, unordered and forged deliveries"></a><br><b>Test repeats and order.</b> Duplicates, retries and forged signatures, on purpose.</td>
  </tr>
  <tr>
    <td valign="top"><a href="docs/tests.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/test-editor.webp" alt="A test with its steps and the answer of one of them"></a><br><b>End-to-end tests.</b> Click a value of an answer to check it.</td>
    <td valign="top"><a href="docs/tests.md#what-a-run-shows"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/test-run.webp" alt="A failed run with what was expected and what came"></a><br><b>What was expected, and what came,</b> here or in CI.</td>
  </tr>
  <tr>
    <td valign="top"><a href="docs/mocks.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/mock-server.webp" alt="Routes and responses of a mock"></a><br><b>Mock servers</b> with many routes and as many answers as you need.</td>
    <td valign="top"><a href="docs/mocks.md#rules"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/mock-rules.webp" alt="Rules that pick a response"></a><br><b>Rules</b> pick the answer from what was sent.</td>
  </tr>
  <tr>
    <td valign="top"><a href="docs/mocks.md#callbacks"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/callbacks.webp" alt="Callbacks with each attempt"></a><br><b>Callbacks</b> after an answer, with retries and history.</td>
    <td valign="top"><a href="docs/realtime.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/realtime.webp" alt="Messages of a WebSocket session"></a><br><b>Realtime.</b> Scripted WebSocket and Socket.IO, and GraphQL.</td>
  </tr>
  <tr>
    <td valign="top"><a href="docs/agents.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/agents-connect.webp" alt="Agents that can be connected"></a><br><b>AI agents</b>, connected in a few clicks.</td>
    <td valign="top"><a href="docs/agents.md#permissions"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/agents.webp" alt="An agent waiting for approval"></a><br><b>You decide</b> who gets in and what each may do.</td>
  </tr>
  <tr>
    <td valign="top"><a href="docs/public-access.md"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/public-access.webp" alt="Public access with the address of each webhook"></a><br><b>Public access</b> when a real provider must reach you.</td>
    <td valign="top"><a href="docs/mocks.md#start-from-something-you-have"><img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/new-mock.webp" alt="Ready-made servers"></a><br><b>Ready-made servers</b>, or your own from an OpenAPI file.</td>
  </tr>
</table>

Light or dark, with the keyboard alone, and on a phone:

<img src="https://raw.githubusercontent.com/ryan-mf-eloy/sidegate/main/docs/screenshots/phone.webp" alt="Dashboard, webhook and mock on a phone" width="640">

<sub>Demo data from <code>sidegate seed</code>, with a few additions. The public address is an example.</sub>

## What it does

| Area | What you get |
| --- | --- |
| **[Webhooks](docs/webhooks.md)** | Exact capture of bytes, headers and query; signatures; authentication; rate limits; forwarding and rules; replay with a new signature; comparison; notes; search |
| **[Mock servers](docs/mocks.md)** | Many routes with path parameters; responses, rules and sequences; remembered values; delays, cut connections and event streams; callbacks |
| **[Ways in](docs/mocks.md#start-from-something-you-have)** | OpenAPI, Swagger, Postman, HAR, curl, recording of a real API, and ready-made Pix, chat and unreliable servers |
| **[Provider events](docs/webhooks.md#send-signed-events)** | A catalogue of signed events, and deliveries with duplicates, retries, disorder and forged signatures |
| **[Realtime](docs/realtime.md)** | WebSocket, Socket.IO 4 and GraphQL with subscriptions |
| **[AI agents](docs/agents.md)** | An MCP server with 45 tools and installers for Claude, ChatGPT and Codex, Gemini, Cursor, VS Code and others; permissions, approvals and a record of what they did |
| **[End-to-end tests](docs/tests.md)** | Requests, signed events, expected calls, mocks and WebSocket in one test; checks, variables, environments, data rows, loops and retries; schedule; import from Postman, Insomnia, OpenAPI, HAR and others; JUnit and HTML reports |
| **[In your code and CI](docs/testing.md)** | A library for JavaScript tests, `sidegate.yaml` in Git, a command line, and an API with an OpenAPI description |
| **[Public access](docs/public-access.md)** | Tailscale Funnel, Cloudflare Tunnel or ngrok, for the traffic port only |

Signatures of **Stripe**, **GitHub**, **Shopify**, **Slack**, **Twilio**, **Meta**,
**Discord**, **Mercado Pago**, **PagBank**, **Woovi**, Standard Webhooks and any other
HMAC.

## Documentation

| Guide | Read it to |
| --- | --- |
| [Webhooks](docs/webhooks.md) | Receive, check, forward, replay and compare; send signed events |
| [Mock servers](docs/mocks.md) | Imitate an HTTP API |
| [Realtime and GraphQL](docs/realtime.md) | Script conversations and answer operations |
| [AI agents](docs/agents.md) | Connect an agent and decide what it may do |
| [End-to-end tests](docs/tests.md) | Test your API, webhooks and what your app sends to others |
| [In your own tests](docs/testing.md) | Use Sidegate from test code or a pipeline |
| [Public access](docs/public-access.md) | Let a real provider reach your computer |
| [Reference](docs/reference.md) | Commands, settings, configuration file, API, data and upgrades |

## Everyday use

**Pass webhooks on to your app.** Set *Forward to* on the webhook, for example
`http://localhost:3000/webhooks/stripe`, and send a signed event:

```bash
sidegate send stripe payment_intent.succeeded --to stripe-events
```

**Imitate an API from its description:**

```bash
sidegate import openapi.yaml
```

**Connect your agent**, then approve it on screen:

```bash
sidegate mcp install --client claude-code
```

**Run your end-to-end tests**, here or in CI, with your app started and stopped for you:

```bash
sidegate test --file sidegate.yaml --start "npm start" --wait-for http://localhost:3000/health
```

**Use it in a test:**

```js
import { startSidegate } from 'sidegate';

const sg = await startSidegate();              // in memory, on free ports
const api = await sg.mock({
  method: 'POST', path: '/charges',
  status: 402, body: { error: 'card_declined' },
});

await checkout({ paymentsUrl: api.url });      // your code
await api.verify({ method: 'POST' }, { exactly: 1 });
await sg.stop();
```

**Keep the setup in Git and start from it in CI:**

```bash
sidegate export sidegate.yaml
```

```bash
sidegate start --db :memory: --config sidegate.yaml
```

Every command and setting is in the [reference](docs/reference.md).

## How it works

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

```text
bin/                     the command
src/server.js            start, stop and the two listeners
src/api/                 API routes and their description
src/ingest/              webhooks, mocks and GraphQL over HTTP
src/realtime-hub.js      WebSocket, Socket.IO and GraphQL subscriptions
src/event-dispatcher.js  queue of callbacks, kept across restarts
src/store.js             database access; src/db.js converts older versions
src/mcp/                 agents: tools, permissions, approvals, bridge, installers
src/packs/               ready-made servers
src/sdk.js               use inside tests
src/lib/                 signatures, matching, templates, imports, tunnels
public/                  the interface, without a framework or a build step
test/                    unit, API, transport, database and browser tests
docs/adr/                why it is built this way
```

Decisions: [callback queue](docs/adr/0001-durable-scenario-event-queue.md) ·
[realtime protocols](docs/adr/0002-realtime-protocol-multiplexer.md) ·
[agents over MCP](docs/adr/0003-agents-over-mcp.md) ·
[routes of a mock](docs/adr/0004-mock-routes.md)

</details>

## Security

- The interface and API listen on this computer only and are never part of a tunnel.
  Web pages from elsewhere are refused, and nothing Sidegate forwards, replays or calls
  back can reach them.
- Authentication and signatures refuse when in doubt: an empty secret never matches.
- Agents have their own tokens and permissions. What is sensitive waits for you on
  screen, and text from a webhook is marked as untrusted. See [the guide](docs/agents.md#permissions).
- Credentials do not appear in API answers, exports, or the history of callbacks and
  realtime sessions. Captured webhooks are kept as they came, credentials included.
- The database is readable by you alone. Do not commit or share it.

> [!WARNING]
> A public address is public. Require authentication or signatures before you open one.

Found a vulnerability? Open an issue that only says so, without details, and you will be
told where to send them.

## When something is wrong

| What you see | What to do |
| --- | --- |
| `Sidegate needs Node.js 24.2 or newer` | Install a newer Node.js. `node --version` shows yours |
| `already in use` at start | Another program has the port: `sidegate start --port 4700 --ingest-port 4701` |
| `already running with this database` | Sidegate is open already, perhaps started by an agent. Open <http://localhost:4600> |
| A webhook gets `404` | The address is `http://localhost:4601/<slug>`, on port 4601 and not 4600 |
| A webhook gets `401` | The secret is not the one the provider signs with. The request, in **Traffic**, says what did not match |
| A webhook gets `502` | Your app did not answer. The request says why, and can be replayed |
| A mock gets `405` | The path exists, but not with this method |
| `Host not allowed` | Add the name to `SIDEGATE_ALLOWED_HOSTS` |
| An agent sees only `connect_sidegate` | It waits for you under **AI agents** |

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

[MIT](LICENSE). Fonts, icons and logos keep [their own terms](THIRD_PARTY.md).
