# Reference

- [Commands](#commands)
- [Settings](#settings)
- [Configuration file](#configuration-file)
- [HTTP API](#http-api)
- [Workspaces and projects](#workspaces-and-projects)
- [Data, limits and backups](#data-limits-and-backups)
- [Keyboard](#keyboard)
- [Coming from Sidedoor](#coming-from-sidedoor)

## Commands

| Command | Purpose |
| --- | --- |
| `sidegate start` | Start Sidegate. This is what `sidegate` alone does |
| `sidegate seed` | Load demo data into an empty database; `--reset` replaces what is there, after a backup |
| `sidegate backup` | Copy the database next to itself |
| `sidegate apply [file]` | Create or update endpoints from `sidegate.yaml` |
| `sidegate export [file]` | Write the endpoints as a configuration file, or print it |
| `sidegate import <file>` | Create a mock from OpenAPI, Swagger, Postman, HAR or curl |
| `sidegate send <provider> [event] --to <slug or address>` | Send a provider event; without arguments, list them |
| `sidegate test [name…]` | Run [tests](tests.md#in-a-file-and-in-ci) of the running Sidegate, or of a file |
| `sidegate mcp install --client <id>` | Add Sidegate to an agent |
| `sidegate mcp uninstall --client <id>` | Remove it again |
| `sidegate mcp clients` | List the supported agents |
| `sidegate mcp list` | List the connected agents |
| `sidegate mcp stop` | Pause every agent; they are resumed on screen |
| `sidegate mcp doctor` | Check the connection |

| Option | Used with | Purpose |
| --- | --- | --- |
| `--port <n>` | `start`, `test` | Port of the interface and API (4600) |
| `--ingest-port <n>` | `start`, `test --file` | Port of webhooks and mocks (4601) |
| `--db <path>` | `start`, `seed`, `backup` | Database file, or `:memory:` |
| `--config <file>` | `start` | Apply this file before reporting ready |
| `--open` | `start` | Open the interface in the browser |
| `--dry-run` | `apply`, `import`, `mcp install` | Show the change without making it |
| `--prune` | `apply` | Delete endpoints the file does not have |
| `--name <name>` | `import` | Name of the new mock |
| `--no-autostart` | `mcp` | Do not start Sidegate for the agent |
| `--file <file>` | `test` | Run the tests of this file in a Sidegate of its own, in memory |
| `--suite <name>`, `--tag <name>` | `test` | Only these tests; may be repeated |
| `--workflow <name>` | `test` | Run this workflow, in its order |
| `--env <name>` | `test` | Environment to use |
| `--var <name=value>` | `test` | Set a variable; may be repeated |
| `--start <command>` | `test` | Start your app before the tests and stop it afterwards |
| `--wait-for <url>`, `--wait-seconds <n>` | `test` | Begin when this address answers; give up after 60 seconds or *n* |
| `--reporter <name>`, `--out <file>` | `test` | `pretty`, `junit`, `json` or `html`, printed or written to a file |
| `--bail` | `test` | Stop after the first test that fails |
| `--verbose` | `test` | Show the steps of tests that passed too |

`apply`, `export`, `import` and `send` talk to a Sidegate that is already running. A
failure ends with code 1. `test` ends with 1 when a test failed and with 2 when they could
not be run.

From a copy of the repository, `npm start`, `npm run seed` and `npm run reset` do the
same as `start`, `seed` and `seed --reset`; `npm run dev` restarts on changes.

## Settings

All are optional and read from the environment.

| Variable | Default | Purpose |
| --- | --- | --- |
| `SIDEGATE_HOST` | `127.0.0.1` | Address the interface and API listen on |
| `SIDEGATE_PORT` | `4600` | Port of the interface and API |
| `SIDEGATE_INGEST_HOST` | `0.0.0.0` | Address webhooks and mocks listen on |
| `SIDEGATE_INGEST_PORT` | `4601` | Port of webhooks and mocks |
| `SIDEGATE_HOME` | see [below](#data-limits-and-backups) | Folder of the database and tokens |
| `SIDEGATE_DB` | `sidegate.db` in that folder | Database file; `:memory:` keeps nothing |
| `SIDEGATE_ADMIN_TOKEN` | none | Token to sign in to the interface and API |
| `SIDEGATE_ALLOWED_HOSTS` | none | Other host names the interface may be opened with, separated by commas |
| `SIDEGATE_TRUST_PROXY` | off | `1` behind a reverse proxy that sets `X-Forwarded-*` |
| `SIDEGATE_MAX_BODY` | `5242880` | Largest body accepted, in bytes; larger ones get `413` |
| `SIDEGATE_MAX_INFLIGHT` | `134217728` | Bytes of bodies held in memory at once |
| `SIDEGATE_MAX_REALTIME_FRAME` | `16777216` | Largest WebSocket or Socket.IO message, in bytes |
| `SIDEGATE_TAILSCALE_BIN` | `tailscale` | Path of the Tailscale program |
| `SIDEGATE_FUNNEL_POLL_MS` | `10000` | How often the Funnel status is read; `0` never |
| `SIDEGATE_SIGNING_SECRET` | none | Secret used by `sidegate send` |
| `SIDEGATE_MCP_TOKEN` | none | Token of an agent that cannot be approved on screen |
| `SIDEGATE_URL` | found by itself | Address of the Sidegate an agent connects to |

```bash
SIDEGATE_PORT=4700 SIDEGATE_INGEST_PORT=4701 SIDEGATE_DB=/tmp/sidegate.db sidegate start
```

When the interface listens on more than this computer, as in a container, a token is
required. If you set none, one is created in the file `admin-token` of the data folder
and its place is shown at start.

## Configuration file

`sidegate.yaml` describes endpoints, so that they can live in Git. **Settings → This
workspace as a file** downloads and applies it, like `sidegate export` and `apply`.

![Settings, with the workspace as a file and the limits of the history](screenshots/config-file.webp)

- Endpoints are recognised by `slug`, so applying twice changes nothing.
- Everything about an endpoint comes from the file; those it does not mention are left
  alone, unless you use `--prune`.
- `${NAME}` is replaced from the environment. Exported credentials are always written
  this way. A secret that is not set keeps the stored value. Write `$${NAME}` for the
  text itself.

```yaml
sidegate: 1
endpoints:
  - slug: stripe-events
    name: Stripe events
    type: inspector              # a webhook
    project: Payments
    signature: { provider: stripe, secret: "${STRIPE_WEBHOOK_SECRET}", reject: true }
    forwardTarget: http://localhost:3000/webhooks/stripe
    ruleMatch: any
    rules:
      - { when: body, key: type, op: equals, value: charge.refunded, action: drop }
    retention: { maxAgeDays: 7 }

  - slug: payments
    name: Payments
    type: mock
    auth: { method: bearer, token: "${PAYMENTS_TOKEN}" }
    rate: { limit: 60, window: minute, key: ip }
    routes:
      - name: New charge
        methods: [POST]
        path: /charges
        validation:
          reject: true
          schema: { type: object, required: [amount] }
        scenarios:
          - name: Created
            status: 201
            body: { id: "ch_{{uuid}}", amount: "{{request.body.amount | number}}" }
            callbacks:
              - name: Paid
                request:
                  url: http://localhost:3000/webhooks/payments
                  payload: '{"type":"charge.paid","id":"{{response.body.id}}"}'
                  signature: { provider: standard, secret: "${CALLBACK_SECRET}" }
                schedule: { delayMs: 2000, retryCount: 3 }
          - { name: Declined, status: 402, body: { error: card_declined } }
        rules:
          - { when: body, key: amount, op: ">", value: "100000", then: Declined }
```

| Part | Keys |
| --- | --- |
| Every endpoint | `slug`, `name`, `type` (`inspector`, `mock`), `protocol` (`websocket`, `socketio`, `graphql`), `project`, `auth`, `signature`, `rate`, `retention` |
| Webhook | `forwardTarget`, `forwardOptions`, `rules`, `ruleMatch`, `answer`, `validation` |
| Mock | `routes`, `record` |
| Route | `name`, `methods`, `path`, `pathMode` (`exact`, `prefix`), `mode` (`single`, `sequence`), `selection`, `validation`, `enabled`, `scenarios`, `rules` |
| Scenario | `name`, `status`, `active`, `delay`, `contentType`, `headers`, `body`, `behavior`, `callbacks` |
| Tests | `environments` and `tests`, beside `endpoints`. See [the guide](tests.md#all-the-words) |
| Realtime | `realtime`, `scripts`; `sdl` and `fixtures` for GraphQL. See [the guide](realtime.md) |

The easiest way to learn a part is to set it on screen and export it.

## HTTP API

The interface uses the same API, at `http://127.0.0.1:4600/__sd/api/v1`. Every
operation is described by the OpenAPI document at `/__sd/api/v1/openapi.json`, which
you can open in Postman or generate a client from.

```bash
curl http://127.0.0.1:4600/__sd/api/v1/endpoints
```

```bash
curl http://127.0.0.1:4600/__sd/api/v1/endpoints \
  -H 'content-type: application/json' \
  -d '{"type":"inspector","name":"Orders","slug":"orders"}'
```

| Area | Paths |
| --- | --- |
| Endpoints | `/endpoints`, `/endpoints/:id`, `/endpoints/:id/secrets` |
| Mocks | `/endpoints/:id/routes`, `/scenarios`, `/match-rules`, `/state`, `/reset` |
| Requests | `/endpoints/:id/requests`, `/requests/:id`, `/requests/:id/replay`, `/requests/diff`, `/search` |
| Checks for tests | `/endpoints/:id/requests/verify`, `/endpoints/:id/requests/wait` |
| Events | `/events/catalog`, `/events/send`, `/events/simulate` |
| Tests | `/tests`, `/test-environments`, `/test-runs`, `/test-results/:id`, `/test-runs/:id/report` |
| Documents | `/import`, `/packs`, `/config`, `/config/diff`, `/config/apply` |
| System | `/storage`, `/funnel`, `/agents`, `/approvals` |

- Errors have the form `{"error": "…", "fields": {"path": "Required"}}`.
- Credentials never appear in normal answers, only in `/endpoints/:id/secrets`.
- `/__sd/api/events` is a stream of changes. After a reconnection, `Last-Event-ID`
  brings what was missed.
- With an admin token, send `Authorization: Bearer <token>`.

## Workspaces and projects

A workspace keeps a client, an environment or an integration apart: endpoints,
requests and settings are never shared between workspaces. Switch at the top of the
sidebar. Inside a workspace, projects group what belongs together.

![Webhooks grouped by project](screenshots/webhooks.webp)

Addresses are shared by all workspaces, so a slug can be used once.

## Data, limits and backups

Everything is in one SQLite file, readable only by you:

| System | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/Sidegate` |
| Linux | `~/.local/share/sidegate`, or `$XDG_DATA_HOME/sidegate` |
| Windows | `%APPDATA%\Sidegate` |
| Container | `/data` |

History is kept for 30 days, up to 5,000 requests per endpoint and 1 GB in all. Change
it under **Settings**, or per endpoint with `retention`; `0` means no limit. Pinned
requests stay.

A backup is made before the database is converted by a new version, before a reset, and
when you ask. The last three are kept. To restore one, stop Sidegate and put the file
in place of the database.

## Keyboard

| Key | Action |
| --- | --- |
| <kbd>Ctrl</kbd> <kbd>K</kbd> | Search anything |
| <kbd>/</kbd> | Search the requests |
| <kbd>J</kbd> <kbd>K</kbd> | Next and previous request |
| <kbd>Enter</kbd> | Open the selected request |
| <kbd>X</kbd> | Choose a request to compare |
| <kbd>P</kbd> | Pause or resume the list |
| <kbd>Ctrl</kbd> <kbd>Enter</kbd> | Run the open test |
| <kbd>Ctrl</kbd> <kbd>S</kbd> | Save the open test |
| <kbd>?</kbd> | Show this list, with the keys of the [canvas](workflows.md#keys) |
| <kbd>Esc</kbd> | Close |

## Coming from Sidedoor

Sidegate was called Sidedoor. What you have keeps working: the database and its
folder, `SIDEDOOR_` settings, files that start with `sidedoor: 1`, the Socket.IO path
`/_sidedoor/socket.io/`, the header `X-Sidedoor-Delivery-Id`, and agents already
connected. Where both names exist, the new one wins.

What changed is the command, now `sidegate`; the import, now
`import { startSidegate } from 'sidegate'`; and error codes, which start with
`SIDEGATE_`. If you add Sidegate again to an agent through its command line, remove the
old `sidedoor` entry there.
