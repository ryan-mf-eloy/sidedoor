# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [1.2.0] - 2026-12-30

### Added
- Steps of a test [run at the same time](docs/tests.md#at-the-same-time): put one beside another,
  with several steps in a lane if needed, and say how many must pass and when it ends. For
  races, for what arrives while a request is still running, and to save time. In a file it is
  `together`; branches of a workflow can run at the same time as well.
- The steps of a test are a picture: cards on a line, side by side where they run together, in
  a frame where they repeat. Add one between two others, and move them by dragging, by choosing
  a place, or with the keyboard. After a run, bars show when each one ran.
- An example for it that works without an app of your own.
- [Workflows](docs/workflows.md): a canvas with your tests in the order they run, the
  webhooks, mocks and servers they call, and what happened in each run. Drag from one test to
  the next to connect them, choose whether it runs when the first passed, failed or either
  way, and hand on what was saved. Steps are edited, mocks switched and requests read beside
  the canvas. With undo, notes, values for each card, a list for phones, and everything within
  reach of the keyboard.
- Workflows in `sidegate.yaml`, `sidegate test --workflow` for CI, on a schedule, and three
  tools with which an agent builds, changes and runs the same canvas.
- A test, a webhook and a mock say which tests and workflows use them.
- Agents can set what was only possible on screen: the answer of a webhook with the address
  check of Meta and Slack, the check of bodies against a schema, recording a real API, random
  responses on the first route of a mock, forwarding options, history per endpoint, signatures
  of your own making and the rotation of a secret, and how long a callback waits.
- An agent can send signed events straight to your app, sign a callback the way the webhook it
  goes to expects, send the callbacks of an earlier run again, and compare headers, query and
  answers of two requests.
- A simulation says whether its events were signed.
- Code, JSON and long texts have one frame everywhere: they scroll inside, their lines wrap or
  not (the choice is kept), they can take their full height, and they can be copied.

### Changed
- Less to read: what explains a field or a part of a page waits behind a small sign, and shows
  when it is pointed at, tapped or reached with the keyboard. What a step does besides is
  switched on where it was unfolded before.
- Finding one's way: every screen has a **Back** that names where it leads and is always in the
  same place, and a path in which every level is a link. Going back brings the screen as it was
  left, with its filters, its tab and its position. From an endpoint or a test one can go
  straight to another one.
- Number fields, search, tick boxes, sections that fold and progress are our own components
  too, like the selectors. Nothing on screen is drawn by the browser any more.
- Repeated deliveries are called that, and a connection that failed says why in words.

### Fixed
- An agent that was allowed to save or run a test it had written was asked again each time.
- `sidegate test` that is stopped while your app is still starting begins no test any more.
- A pattern in a rule or a check has its answer on a busy computer too. It could count as too slow
  although it had hardly been looked at.
- A custom signature accepts `{{timestamp}}.{{body}}` as well as `{timestamp}.{body}`. The
  first is what the form showed as an example, and it never matched.
- Callbacks sent again are filled from the request that caused them. Those with values of the
  request in them failed.
- A try of callbacks knows the values of the path, such as `{{params.id}}`.
- The limit in megabytes of one endpoint is applied. It could be set and did nothing.
- What a request brings cannot lead a callback or a forwarded call to another path than the
  one that was set up.
- Agents are asked about more that weakens a protection or passes credentials on, texts are
  masked before they are cut to a part, and options that would do nothing are refused.

## [1.1.0] - 2026-12-30

### Added
- [End-to-end tests](docs/tests.md). A test calls your API, sends signed events, waits for
  what your app sends to a mock or webhook, steers mocks, talks over WebSocket, and checks
  all of it. With saved values, environments with secrets, rows of data, loops, retries,
  conditions, reused tests and a clean-up that always runs.
- An editor that runs a test before it is saved and shows what happened to each step.
  Click a value of an answer to check it or to use it later.
- Tests from Postman, Insomnia, Hoppscotch, Bruno, OpenAPI, HAR, `.http` files and curl,
  and from requests that were captured.
- `sidegate test` for the command line and CI: it can start your app, wait for it, and
  write JUnit, HTML or JSON. Tests and environments are part of `sidegate.yaml`.
- Tests on a schedule, `test` and `runTests` in the library, and seven tools for agents.
- Every endpoint shows what happens to a call, in order, and each part leads to where it is
  changed. New endpoints show it while the form is filled in.
- **How it works**: a page with what Sidegate does, the words used in it and the shortcuts.
- A call to a mock says which response was used and why, and what became of its callbacks,
  which can be sent again. Compare also shows the answers.
- Sample data that shows a mock, a webhook and a test working together, and can be removed.
- A README and guides with a picture of each feature.

### Changed
- Screens with nothing in them yet say what they are for and what to do first. The menu keeps
  its labels on laptops, public access is a list of steps, and the parts of a mock route are in
  the order a call goes through them.
- A result comes first and says what to do about it: a missing signing secret, an app that is
  not running, unsaved changes, the step of a test that failed and why.
- A callback to a webhook of Sidegate can be signed the way that webhook expects, with one
  click. A request that failed and arrived when it was sent again says so.
- Requests sent from Sidegate are marked in the list. Lists of a mock show the path.
- Addresses may be written without `http://`.
- Connecting an agent asks what it may do instead of starting with a choice.
- Every selector is the program's own component instead of the browser's: lists,
  suggestions while typing, tick boxes and number fields look and behave the same
  everywhere, with keyboard and screen reader support.
- The repository is now `ryan-mf-eloy/sidegate`. GitHub redirects the former address.

### Fixed
- Menus and lists open on top of everything and stay whole on screen. Some opened
  under the navigation.

## [1.0.0] - 2026-12-30

The first version on npm.

### Added
- Documentation for every part, with a reference of commands, settings and the
  configuration file. Its links and examples are tested.
- A new interface: light and dark themes, keyboard and phone support, notes,
  selection, saved searches and a command palette.
- Mock servers with many routes and path parameters, stored values, sequences
  per key, combined conditions, connection faults and event streams.
- Mocks from OpenAPI, Swagger, Postman, HAR and curl, or recorded from the real
  API; ready-made Pix, chat completion and unreliable servers.
- `sidegate.yaml`: export, compare and apply, also with `start --config` in CI.
- Provider events with valid signatures, and simulated deliveries with
  duplicates, retries, disorder and forged signatures.
- `import { startSidegate } from 'sidegate'` for tests.
- JSON Schema checks, notes on requests, search across endpoints, Cloudflare
  Tunnel and ngrok, templates in realtime scripts.
- AI agents over MCP: 38 tools, ready-made prompts, one-command setup for 13
  clients, permission presets, approvals on screen, masking of credentials, an
  activity record and a switch that pauses every agent.
- `POST /endpoints/:id/requests/verify` and `/wait` for tests.
- Exact capture: original bytes, header order and case, repeated query values,
  duration, and decoded gzip, brotli, form and multipart bodies.
- Signature providers: Standard Webhooks, Meta, Mercado Pago, PagBank, Woovi and
  Discord, a previous secret for rotation, and custom signed-payload templates.
- Retention limits, storage report, backups, and pinned requests.
- `sidegate` command, per-user data folder, Docker image, and `/__sd/api/v1`
  with an OpenAPI document at `/__sd/api/v1/openapi.json`.
- Change events with their author, and replay of events missed while offline.
- Admin sign-in token, created automatically when the admin listener is not
  bound to localhost.
- Socket.IO acknowledgement payloads and abrupt disconnects in scripts.

### Changed
- The program is now called Sidegate; it was Sidedoor. The command is `sidegate`,
  the configuration file `sidegate.yaml`, and settings start with `SIDEGATE_`.
  Existing data, `SIDEDOOR_` settings, `sidedoor: 1` files, the old Socket.IO path,
  the `X-Sidedoor-Delivery-Id` header and connected agents keep working. Error
  codes now start with `SIDEGATE_`. If an agent was added through its own command
  line, remove its `sidedoor` entry after adding `sidegate`.
- The mock editor has one tab each for responses, rules, callbacks and the
  address; new rules work as soon as they are saved.
- Deleting a request can be undone. Dropped connections are no longer recorded as
  successful, and network errors say what to do.
- Approvals show what would happen apart from what the agent sent, and offer a
  15-minute permission only where one applies.
- Requests are stored before they are answered.
- Forwarding appends the path and query of the original request.
- Credentials are write-only in API responses; `GET /endpoints/:id/secrets`
  returns them.
- Callbacks of different runs are delivered in parallel, in order within a run.
- The default database moved out of the program folder. A
  database next to the program is still used.
- Node.js 24.2 or newer is required.

### Fixed
- A forwarding rule in a file or sent to the API without `enabled` is on, as a rule of
  a mock already was.
- Twilio signatures, Stripe secret rotation, and forwarded compressed responses.
- Lost webhooks, crashes and freezes caused by unusual payloads.
