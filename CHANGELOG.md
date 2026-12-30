# Changelog

All notable changes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- AI agents over MCP: 32 tools, ready-made prompts, one-command setup for 13
  clients, permission presets, approvals on screen, masking of credentials, an
  activity record and a switch that pauses every agent.
- `POST /endpoints/:id/requests/verify` and `/wait` for tests.
- Exact capture: original bytes, header order and case, repeated query values,
  duration, and decoded gzip, brotli, form and multipart bodies.
- Signature providers: Standard Webhooks, Meta, Mercado Pago, PagBank, Woovi and
  Discord, a previous secret for rotation, and custom signed-payload templates.
- Retention limits, storage report, backups, and pinned requests.
- `sidedoor` command, per-user data folder, Docker image, and `/__sd/api/v1`
  with an OpenAPI document at `/__sd/api/v1/openapi.json`.
- Change events with their author, and replay of events missed while offline.
- Admin sign-in token, created automatically when the admin listener is not
  bound to localhost.
- Socket.IO acknowledgement payloads and abrupt disconnects in scripts.

### Changed
- Requests are stored before they are answered.
- Forwarding appends the path and query of the original request.
- Credentials are write-only in API responses; `GET /endpoints/:id/secrets`
  returns them.
- Callbacks of different runs are delivered in parallel, in order within a run.
- The default database moved out of the program folder. An existing
  `sidedoor.db` next to the program is still used.
- Node.js 24.2 or newer is required.

### Fixed
- Twilio signatures, Stripe secret rotation, and forwarded compressed responses.
- Lost webhooks, crashes and freezes caused by unusual payloads.
