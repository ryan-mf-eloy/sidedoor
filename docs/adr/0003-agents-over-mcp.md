# ADR 0003: Agents use the admin API through MCP, with permission decided here

## Context

Agents should be able to do what a person does in Sidedoor. They also read data
written by strangers, and their clients differ in how, or whether, they ask the
person before acting.

## Decision

- MCP is served at `/mcp` on the admin listener only. The ingest listener, which
  can be public, answers 404.
- Tools call the same handlers as the UI, through `callRoute`, so validation and
  change events are shared. A test fails when a route is neither offered by a tool
  nor listed, with a reason, as kept from agents.
- Permission is enforced by Sidedoor and never delegated to the client. An approval
  is tied to the tool, its arguments and the state that was shown, and is made only
  by the UI.
- Clients start `sidedoor mcp`, a bridge over stdin and stdout. It holds the token in a
  private file, so that no client configuration contains one.
- Captured content is returned under `untrusted`, and reading it makes later
  sensitive actions ask again.

## Consequences

- Behaviour is the same in every client, including those without prompts.
- A person must open Sidedoor to approve. That is slower, and intended.
- A program running as the same user can read the token file and the database. The
  design protects against a misled agent, not against malware on the computer.
