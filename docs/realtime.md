# Realtime and GraphQL

Under **Mock servers → New mock** choose WebSocket, Socket.IO or GraphQL. Webhooks can
also listen on these protocols, to record without answering.

![Messages of a WebSocket session, with the token hidden](screenshots/realtime.webp)

## WebSocket

The address is `ws://localhost:4601/<slug>`. A script says what to send when someone
connects and how to answer each message:

```yaml
sidegate: 1
endpoints:
  - slug: support-chat
    name: Support chat
    type: mock
    protocol: websocket
    scripts:
      - name: Greeting
        connectActions:
          - { type: send, payload: { type: welcome, agent: Ana } }
        steps:
          - match: { payload: { type: login } }
            actions:
              - { type: send, payload: { type: ready, queue: 2 } }
          - match: { payload: { type: message } }
            actions:
              - { type: send, delayMs: 400, payload: { type: message, text: "You said {{message.text}}" } }
```

Steps are followed in order. A step matches a text, or a JSON message that contains
the given fields. A message that does not fit the next step, or comes after the last
one, ends the session: the client is told `SIDEGATE_SCRIPT_MISMATCH` and the connection
closes with code 1008.

| Action | Effect |
| --- | --- |
| `send` | Send a message |
| `emit` | Send a named event (Socket.IO) |
| `ack` | Answer the client's acknowledgement (Socket.IO) |
| `close` | Close with a code and a reason |
| `terminate` | Cut the connection without a goodbye |

Each may wait with `delayMs`, and use [templates](mocks.md#templates).

## Socket.IO

Version 4. The slug is the namespace and the path is always `/_sidegate/socket.io/`:

```js
import { io } from 'socket.io-client';

const socket = io('http://localhost:4601/orders', {
  path: '/_sidegate/socket.io/',
  transports: ['websocket', 'polling'],
});
```

In a script, match an event with `{ kind: event, event: "order:create" }`.

## GraphQL

Operations go to `http://localhost:4601/<slug>` and subscriptions to the same address
over `graphql-transport-ws`. Requests are checked against your schema and answered by
the first fixture that fits; one that names variables comes before one that does not.
Without a fixture that fits, the answer is an error.

![A GraphQL schema with example answers](screenshots/graphql.webp)

```yaml
sidegate: 1
endpoints:
  - slug: catalog
    name: Catalog
    type: mock
    protocol: graphql
    sdl: |
      type Product { id: ID! name: String! }
      type Query { product(id: ID!): Product }
      type Subscription { stock(id: ID!): Int }
    fixtures:
      - name: Shirt
        variablesMatch: { id: "1" }
        response: { data: { product: { id: "1", name: Shirt } } }
      - name: Any other
        response: { data: { product: null } }
      - name: Stock
        operationType: subscription
        subscriptionEvents:
          - { data: { stock: 5 } }
          - { data: { stock: 4 } }
```

## Try it and look back

**Try it** plays a conversation without a client of your own. Each session is kept
with its messages under **Traffic**; tokens and passwords in them are hidden. Open
connections are closed when Sidegate stops, and are not resumed.

Limits for connections, message size, message rate, idle time and allowed origins are
under **Settings** of the endpoint.
