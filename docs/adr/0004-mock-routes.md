# ADR 0004: The first route of a mock stays on the endpoint

## Context

A mock answered one method and path. An API has many, and giving each its own slug
meant that a client could not be pointed at a single base address.

## Decision

Additional routes live in `mock_routes`; scenarios and rules carry an optional
`route_id`. The original route keeps its columns on `endpoints`, and items without a
`route_id` belong to it. Matching ranks routes by how specific they are.

## Consequences

- Existing mocks, addresses and API clients keep working without a data conversion.
- Code that lists every scenario has to look in two places; `getEndpoint` returns
  both, and exports treat them alike.
