<div align="center">

# Sidegate

**A local-first webhook inspector, API mock server, and realtime protocol test harness.**

Capture and replay webhooks, mock HTTP, WebSocket, Socket.IO, and GraphQL APIs,
send signed provider events, and let your AI agent do all of it under permissions
you set. Everything runs on your machine and is stored in one SQLite file.

![Node.js 24.2+](https://img.shields.io/badge/node-%3E%3D24.2-339933?logo=node.js&logoColor=white)
![SQLite](https://img.shields.io/badge/storage-SQLite-003B57?logo=sqlite&logoColor=white)
![Tests](https://img.shields.io/badge/tests-node%3Atest-555555)
![UI](https://img.shields.io/badge/UI-dependency--free-555555)
[![License: MIT](https://img.shields.io/badge/license-MIT-555555)](LICENSE)

![Sidegate dashboard](docs/screenshots/dashboard.png)

</div>

## Contents

- [Why Sidegate](#why-sidegate)
- [Features](#features)
- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [Usage](#usage)
  - [Webhook inspector](#webhook-inspector)
  - [HTTP mock servers](#http-mock-servers)
  - [Async callbacks](#async-callbacks)
  - [WebSocket, Socket.IO, and GraphQL](#websocket-socketio-and-graphql)
  - [Workspaces and projects](#workspaces-and-projects)
  - [Exposing endpoints](#exposing-endpoints)
- [Configuration](#configuration)
- [Admin API](#admin-api)
- [Architecture](#architecture)
- [Security](#security)
- [Development](#development)
- [License](#license)

## Why Sidegate

Integrating with payment providers, SaaS webhooks, or realtime APIs usually
means waiting on a sandbox you do not control. Sidegate gives you both sides of
the conversation locally:

- **Receive** what a provider sends, verify its signature, and inspect every
  header and byte.
- **Impersonate** a provider with deterministic responses, error scenarios,
  latency, and follow-up callbacks.
- **Expose** only the traffic port when a deployed service or a real provider
  must reach your machine.

It is a development and test tool. It is not a production webhook gateway, API
gateway, or durable replacement for a provider's delivery system.

## Features

| Area | What you get |
| --- | --- |
| **Webhook inspection** | Exact capture of bytes, headers and query; signature checks; auth; rate limits; forwarding rules; replay with a fresh signature; diff; notes; search across endpoints |
| **Mock servers** | Many routes with path parameters under one address; scenarios, rules and sequences; stored values; delays, dropped connections and event streams |
| **Ways in** | OpenAPI, Swagger, Postman, HAR, curl, recording of a real API, and ready-made Pix, chat and unreliable servers |
| **Provider events** | A catalogue of signed events, and simulated deliveries with duplicates, retries, disorder and forged signatures |
| **Callbacks** | Templated requests after a mock answers, with durable state, retries and history |
| **Realtime** | WebSocket, Socket.IO v4 and GraphQL (HTTP and `graphql-transport-ws`) with scripts, fixtures and transcripts |
| **AI agents** | An MCP server with installers for Claude, ChatGPT/Codex, Gemini, Cursor, VS Code and others; permissions, approvals and an activity record |
| **Automation** | `sidegate.yaml` in Git, a command line for CI, an embedded library for tests, and an OpenAPI-described API |
| **Public access** | Tailscale Funnel, Cloudflare Tunnel or ngrok, for the traffic port only |

Signatures: **Stripe**, **GitHub**, **Shopify**, **Twilio**, **Slack**, **Meta**,
**Discord**, **Mercado Pago**, **PagBank**, **Woovi**, Standard Webhooks and custom HMAC.

Guides: [Connecting an AI agent](docs/agents.md) · [Mock servers](docs/mocks.md) ·
[Tests and CI](docs/testing.md)

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/webhooks.png" alt="Webhook list grouped by project"><br><sub><b>Webhooks</b> — endpoints grouped by project, each with its own URL.</sub></td>
    <td width="50%"><img src="docs/screenshots/webhook-inspector.png" alt="Webhook inspector with a captured Stripe event"><br><sub><b>Inspector</b> — live request feed, signature status, and payload preview.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/mock-servers.png" alt="Mock servers across HTTP and WebSocket"><br><sub><b>Mock servers</b> — HTTP, WebSocket, Socket.IO, and GraphQL in one place.</sub></td>
    <td width="50%"><img src="docs/screenshots/mock-server.png" alt="HTTP mock with response scenarios and matching rules"><br><sub><b>HTTP mock</b> — response scenarios, delays, and matching rules.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/async-deliveries.png" alt="Delivery runs for async callbacks"><br><sub><b>Deliveries</b> — every callback run with its outcome.</sub></td>
    <td width="50%"><img src="docs/screenshots/realtime-transcript.png" alt="WebSocket session transcript with redacted token"><br><sub><b>Realtime</b> — scripted WebSocket conversation with a redacted transcript.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/tailscale-funnel.png" alt="Public access screen"><br><sub><b>Public access</b> — what is reachable, how, and what is unprotected.</sub></td>
    <td width="50%"><img src="docs/screenshots/dashboard.png" alt="Dashboard overview"><br><sub><b>Dashboard</b> — counts, recent activity, and traffic by status class.</sub></td>
  </tr>
</table>

The screenshots use the demo data from `npm run seed` with a few more mocks and
callbacks. The public address shown is an example.

## Quick start

**Requirements:** Node.js **24.2 or newer** (Sidegate uses the built-in
`node:sqlite`) and npm. Tailscale is optional and is needed only for public
exposure.

```bash
git clone https://github.com/ryan-mf-eloy/sidedoor.git
cd sidedoor
npm ci
npm start
```

Open <http://127.0.0.1:4600>. The database starts empty; run `npm run seed`
first if you want demo workspaces, endpoints, and traffic to explore.

To have the `sidegate` command everywhere, install it from the repository. It
is not published on npm yet.

```bash
npm install --global git+https://github.com/ryan-mf-eloy/sidedoor.git
```

```bash
sidegate start --open
```

Or build the container. It prints a sign-in token on first start, because its admin
port is reachable from outside the container:

```bash
docker build -t sidegate . && docker run -p 127.0.0.1:4600:4600 -p 4601:4601 -v sidegate:/data sidegate
```

Sidegate starts two listeners:

| Listener | Default bind | Responsibility |
| --- | --- | --- |
| Admin (`4600`) | `127.0.0.1` | UI, REST API, SSE, and configuration |
| Ingest (`4601`) | `0.0.0.0` | Webhook and mock traffic, realtime upgrades |

Every endpoint is reached by its unique slug on the ingest listener:

```text
http://localhost:4601/<slug>
https://<machine>.<tailnet>.ts.net/<slug>   # when Funnel is enabled
```

### Scripts

| Command | Purpose |
| --- | --- |
| `npm start` | Start the admin and ingest listeners |
| `npm run dev` | Start and restart on source changes |
| `npm run seed` | Load demo workspaces, endpoints, and captured traffic into an empty database |
| `npm run reset` | Clear the database and load the demo data again |
| `npm test` | Run the complete `node:test` suite |

## Usage

### Webhook inspector

1. Open **Webhooks → New webhook**.
2. Choose a name and slug. Optionally set a project, auth, an HMAC provider, a
   rate limit, or forwarding rules.
3. Point the provider at `http://localhost:4601/<slug>`.
4. Inspect each request in the endpoint's live feed.

```bash
curl -i -X POST http://localhost:4601/example-webhook \
  -H 'content-type: application/json' \
  -d '{"event":"checkout.completed","id":"evt_123"}'
```

Forwarding rules can **forward**, **drop**, **respond**, **tag**, or **transform**
a request. Invalid credentials and signatures fail closed: an empty value never
matches. From the inspector you can replay a request, compare two requests side
by side, or export the history as JSON.

### HTTP mock servers

Create one from **Mock Servers → New mock server → HTTP API**, or from a document,
and add routes to it. Other methods return `405` and other paths return `404`. The bare address
`/<slug>` also answers while a mock has a single route. The
[mock guide](docs/mocks.md) covers imports, recording, templates and stored values.

Each route holds named **response scenarios**:

- **Single** mode always returns the active scenario.
- **Sequential** mode goes through scenarios in order.
- **Matching rules** pick a scenario by header, body field, query parameter,
  method, path, path parameter or stored value, alone or combined.

```bash
curl -i -X POST http://localhost:4601/mock-payments/v1/charges \
  -H 'authorization: Bearer <token>' \
  -H 'x-test-scenario: decline' \
  -H 'content-type: application/json' \
  -d '{"amount":4990,"currency":"brl"}'
```

The **Requests** tab records each request together with the response that was
returned.

### Async callbacks

Attach events to a scenario to have Sidegate call another service after the mock
responds, as a provider would. The client response is never held open while
callbacks run.

- Events run in order, with a delay, optional repeats, and retries.
- Delivery is at-least-once. Only network errors, timeouts, `408`, `425`, `429`,
  and `5xx` responses are retried.
- Each run keeps an immutable snapshot of its configuration, so editing an event
  never redirects a delivery that is already scheduled.
- Credentials and secret-looking fields are redacted in delivery history.

URLs, headers, and bodies accept [templates](docs/mocks.md#templates).
Callback origins are fixed, redirects are refused, and timeouts are bounded.

### WebSocket, Socket.IO, and GraphQL

Choose a realtime protocol under **Mock Servers → New mock server**.

- **WebSocket** listens on `ws://localhost:4601/<slug>` and follows an ordered
  script of expected messages and actions.
- **Socket.IO v4** uses the slug as a namespace and the fixed Engine.IO path
  `/_sidegate/socket.io/`:

  ```js
  import { io } from 'socket.io-client';

  const socket = io('http://localhost:4601/orders', {
    path: '/_sidegate/socket.io/',
    transports: ['websocket', 'polling'],
  });
  ```

- **GraphQL** accepts HTTP operations at the slug and subscriptions over
  `graphql-transport-ws`. Define an SDL schema and deterministic fixtures in the
  endpoint configuration.

Sessions and messages are persisted with redacted payload previews. **Run test
flow** plays a scripted conversation without an external client. Live sockets
are closed, not resumed, when the process restarts.

### Workspaces and projects

Workspaces keep clients, environments, or integrations fully apart: endpoints,
requests, and settings are never shared between workspaces. Inside a workspace,
projects group related endpoints. Switch workspaces from the menu at the top of
the sidebar.

### Exposing endpoints

Use Funnel when a real provider or a deployed service must reach an endpoint on
your machine. Funnel exposes **only the ingest listener** (`4601`); the admin UI
and API (`4600`) stay local.

1. [Install Tailscale](https://tailscale.com/docs/install) and run
   `tailscale up`.
2. Make sure your tailnet allows Funnel (MagicDNS, HTTPS certificates, and the
   Funnel node attribute). See the
   [Funnel guide](https://tailscale.com/kb/1223/funnel).
3. Start Sidegate and confirm the endpoint answers locally.
4. Turn Funnel on from the **Public access** screen, or run:

   ```bash
   tailscale funnel --bg 4601
   tailscale funnel status
   ```

   Endpoints are then reachable at `https://<machine>.<tailnet>.ts.net/<slug>`.

5. When the test is over, turn it off:

   ```bash
   tailscale funnel 4601 off
   ```

Sidegate runs the same commands through its admin API, polls the status, and
records the exposure history. It never runs a global `tailscale funnel reset`,
so other Funnel configurations on the machine are left alone. To keep an
endpoint reachable only inside your tailnet, use
[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) instead.

Without Tailscale, choose Cloudflare Tunnel (`cloudflared`) or ngrok (`ngrok`) on the
same screen. The tool must be installed; the tunnel closes when Sidegate stops, and a
Cloudflare quick tunnel gets a new address each time.

> [!WARNING]
> Treat a public URL as public. Keep the admin port private and enable endpoint
> authentication or signature validation before exposing anything.

## Configuration

Every setting is optional and read from the environment.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SIDEGATE_HOST` | `127.0.0.1` | Admin bind host |
| `SIDEGATE_PORT` | `4600` | Admin UI and API port |
| `SIDEGATE_INGEST_HOST` | `0.0.0.0` | Ingest bind host |
| `SIDEGATE_INGEST_PORT` | `4601` | Ingest and Funnel port |
| `SIDEGATE_HOME` | the data folder of your system | Where the database and tokens are kept |
| `SIDEGATE_DB` | `sidegate.db` in that folder | SQLite path; `:memory:` is supported. A database next to the source is still used if present. Files, folders and settings with the former name, Sidedoor, keep working |
| `SIDEGATE_ADMIN_TOKEN` | none | Sign-in token for the UI and API. Created automatically when the admin listener is not bound to localhost |
| `SIDEGATE_TRUST_PROXY` | off | Set to `1` behind a reverse proxy that sets `X-Forwarded-*` |
| `SIDEGATE_MAX_BODY` | `5242880` | Maximum captured HTTP body, in bytes |
| `SIDEGATE_MAX_INFLIGHT` | `134217728` | Request-body bytes held in memory at once, across all requests |
| `SIDEGATE_ALLOWED_HOSTS` | none | Extra host names the admin UI may be opened with, comma separated |
| `SIDEGATE_MAX_REALTIME_FRAME` | `16777216` | Process-wide realtime frame limit, in bytes |
| `SIDEGATE_TAILSCALE_BIN` | `tailscale` | Path to the Tailscale executable |
| `SIDEGATE_FUNNEL_POLL_MS` | `10000` | Funnel status poll interval; `0` disables polling |

```bash
SIDEGATE_PORT=4700 SIDEGATE_INGEST_PORT=4701 SIDEGATE_DB=/tmp/sidegate.db npm start
```

The database file is ignored by Git. Use `SIDEGATE_DB=:memory:` for a throwaway
instance.

## Admin API

The UI is a client of a REST API served on the admin listener at
`http://127.0.0.1:4600/__sd/api`.

```bash
curl http://127.0.0.1:4600/__sd/api/state
curl 'http://127.0.0.1:4600/__sd/api/endpoints?protocol=http'
```

`/__sd/api/v1` is the stable prefix, described by the OpenAPI document at
`/__sd/api/v1/openapi.json`. Changes are announced on the event stream at
`/__sd/api/events`.

## Architecture

```text
Browser ─────────────► Admin   :4600 ──► REST / SSE ───────► SQLite
Provider or client ──► Ingest  :4601 ──► endpoint runtime ─► SQLite
Tunnel ──────────────► Ingest  :4601 only
AI agent ─► sidegate mcp ─► Admin :4600/mcp (permissions, approvals)
```

The two listeners share one store but never each other's routes: the admin
surface configures and observes endpoints, and the ingest surface only handles
traffic.

```text
src/server.js         process entry point and listener lifecycle
src/api/              admin REST router and route handlers
src/ingest/           HTTP webhook and mock dispatch, GraphQL over HTTP
src/mcp/              agents: tools, permissions, approvals, bridge, installers
src/packs/            ready-made servers
src/sdk.js            embedded use in tests
src/lib/              auth, HMAC, matching, validation, realtime, delivery helpers
src/realtime-hub.js   WebSocket, Socket.IO, and GraphQL WS coordination
src/event-dispatcher.js  durable async callback queue
src/store.js          SQLite persistence and migrations
public/               dependency-free browser UI
test/                 unit, API, transport, persistence, and UI tests
docs/adr/             architecture decision records
```

Design decisions are recorded in [`docs/adr`](docs/adr):

- [0001 — Durable scenario event queue](docs/adr/0001-durable-scenario-event-queue.md)
- [0002 — Realtime protocol multiplexer](docs/adr/0002-realtime-protocol-multiplexer.md)
- [0003 — Agents over MCP](docs/adr/0003-agents-over-mcp.md)
- [0004 — Routes of a mock](docs/adr/0004-mock-routes.md)

## Security

- The admin API binds to localhost by default and is never exposed through a tunnel.
  It refuses cross-origin browser requests and unknown host names, and Sidegate's
  own forwarding, replay, and callbacks cannot target it.
- A webhook is stored before it is answered. If it cannot be stored, the sender
  gets `503` so that it retries.
- Agents have their own tokens and permissions; see [the agent guide](docs/agents.md).
- Auth and HMAC checks fail closed, and HMAC comparisons are timing-safe.
- Callback destinations must be absolute HTTP(S) URLs without embedded
  credentials. Redirects, hop-by-hop headers, and `Host` overrides are rejected.
- Credentials, signatures, cookies, authorization headers, and sensitive JSON
  fields are redacted before delivery and realtime history is stored.
- The SQLite file holds endpoint configuration and may hold credentials. Keep it
  local and never commit it.
- Do not run Sidegate as an internet-facing production service without adding
  authentication, access control, backups, and a data-retention plan.

## Development

```bash
npm ci
npm test
npm run lint
npm run test:e2e   # browser tests; needs `npx playwright install chromium`
```

The `node:test` suite covers auth and HMAC providers, rate limiting, matching and
validation, SQLite migrations and cascades, the REST API, HTTP ingest, async
delivery ordering, retries, redaction, and recovery, WebSocket and Socket.IO
transports, GraphQL over HTTP and WS, and the browser UI helpers. Tests use
ephemeral ports and temporary databases and need neither Tailscale nor provider
credentials.

When you change runtime behavior, update the closest test and keep the boundary
between the admin and ingest listeners intact. Record a short ADR in `docs/adr/`
for a new persistence model, external dependency, or module boundary.

## License

Sidegate is released under the [MIT License](LICENSE).
