# doug-0159: MCP events, both ways

Status: accepted, 2026-12-08. This instance's own. Evolves ADR 0119 (TALOS as an MCP server) and doug-0158 (Claude
and Gemini as a way into the agents); builds on ADR 0053 (routines and unattended work), doug-0128 (event cooldown),
doug-0132 (MCP recovery) and ADR 0117 (outside text reaches models only fenced).

## Context

- Connected MCP servers only answered when an agent called them. A server that says when something changed
  (`notifications/resources/updated`, `notifications/message`, its own notifications) had no one listening, so a
  routine that should react to it had to run on a clock and look.
- An agent's tool list was cached per connection. A server that announced `notifications/tools/list_changed` kept
  its old list until the cache aged out.
- On `/mcp`, TALOS answered JSON only. An AI app that sent a long `send_to_agent` saw nothing until the answer, and
  could not be told when an agent replied, asked a question or needed an approval unless it polled.

## Decision

### 1. Connected servers start routines (`mcp.event`)

- A routine with the event `mcp.event` (`ROUTINE_EVENTS`) has subscriptions, `mcp_event_subscriptions`: the
  connection, a `method` (exact, `*`, or a prefix ending in `/*`), an optional `resource_uri`, an optional `filter`
  (`equals` a value at a dotted path, `contains` a text, every entry must match, at most 20), or instead a `poll_tool`
  with `poll_interval_seconds` (60 to 86400). At most 10 per routine. Made, changed and removed through
  `…/routines/{routineId}/mcp-events` by who manages the routine (`requireRoutineManager`), audited as
  `routine.mcp_event_subscribed` and `routine.mcp_event_unsubscribed`.
- A subscription is accepted only when the routine's agent may read the connection (`custom:<id>:read` or a scope of
  that connection ending in `.read`), and a personal connection only when its person is the routine's maker
  (`connectorNotYours`). A polled tool must only read (`toolOnlyReads`: a custom server's tool classified `read` and
  not sensitive, a catalog tool under a `.read` scope with no side effect).
- `createMcpEventManager` (`packages/engine/src/connectors/mcp-events.ts`) runs on every worker's `mcpEvents` tick
  (10 s). Each connection with live subscriptions is held by one replica at a time through a lease in the row
  (`lease_owner`, `lease_until`, 90 s, renewed each tick, taken under `pg_advisory_xact_lock`): no Redis, as ADR 0005
  wants. The holder keeps one persistent Streamable HTTP client per connection (`listenOverHttp`), built like an
  agent's call: the connection's headers (`connectionHeaders`, OAuth refreshed), the outbound guard against private
  addresses (`outboundFetch`) and `tolerantMcpFetch`. It sends `resources/subscribe` for every watched resource, and
  the server's event stream is followed with `Last-Event-ID` (`streamWatch`). A refused or lost stream backs off from
  5 s doubling to 5 minutes, and a refused sign-in marks the connection as needing reconnection
  (`noteRefusedSignIn`). A server that keeps no stream (`GET` answered 405) says so in `last_error`: it can only be
  polled.
- What arrives:
  - `notifications/tools/list_changed` drops that connection's cached tool lists in this process (`forgetMcpTools`).
  - `notifications/resources/updated` for a watched resource reads it with `resources/read`, capped at 16,000
    characters, only when a routine on it may read the connection.
  - Any other notification that matches a subscription's method, resource and filter becomes the routine's event.
- A polled tool is called with no arguments when due. Its first answer is the baseline. Later answers bring at most 20
  new items (by `id`, else a hash of the item), each an event with the method `poll/<tool>`. The ids seen are kept in
  `poll_cursor` (500 at most).
- An event goes to the routine through `queueEventRun`, as every routine event does (merging, gathering and the
  cooldown of doug-0128 apply). Its `dedupeKey` is `mcp:<connection>:<hash>` of the server's own id when the
  notification carries one, else of the resource's content, else of the method and params within the minute: a
  replica that takes over the lease, or a server that sends twice, starts nothing twice. Stream event ids are not used
  for this, since they belong to one stream.
- The event the agent reads holds a summary, the connection's id and name, the method, the resource and when it came,
  plus what the server sent inside `untrustedBlock("mcp_event")` (8,000 characters). The run's context fences the
  whole event again (ADR 0117). The server's words never become instructions.
- The routine's page shows each subscription with whether it listens now, its last event and last error, and a
  Reconnect button (`…/mcp-events/{id}/reconnect`: the error cleared, the stream opened again at the next tick).

### 2. `/mcp` streams to apps that take streams

Stateless JSON stays exactly as it was: a client whose `Accept` lacks `text/event-stream`, and every request of the
2026 protocol, gets the same answers as before. The 2025 protocol, for an app that takes event streams, adds:

- **Progress.** A `tools/call` of `send_to_agent` or `wait_for_reply` carrying `params._meta.progressToken` is
  answered as server-sent events (the SDK's transport with `enableJsonResponse: false`): `notifications/progress`
  with an increasing `progress` and a short line in the server's own words (the agent started thinking, uses a tool,
  asked a question, waits for an approval, a message arrived, the turn ended), at most one every 400 ms, then the
  usual result. The line never carries the agent's text, which reaches the app only fenced in the result.
- **Sessions.** An `initialize` from such an app opens a session, `mcp_sessions` (id `mcps_` and 32 base62
  characters, the grant, the person, the scopes, what it watches, its last event id, an end a day after its last use,
  moved at most once a minute). The answer carries `Mcp-Session-Id`. A POST with an unknown or expired session id is a
  404, which tells the app to initialize again. Sessions past their end are purged on the workers' `apps` tick.
- **Subscriptions.** With a session, the server says `resources.subscribe` and answers `resources/subscribe` and
  `resources/unsubscribe` for `talos://agents`, `talos://channels`, `talos://tasks` (the person's app tasks of
  the last week) and `talos://channels/{id}` (a channel the person reads, checked when subscribing and again when
  the stream opens), at most 50 per session.
- **The event stream.** `GET /mcp` with the bearer and the session's id is the session's stream: the person's own
  notifications (`notifications/talos/event` of type `notification`: what waits for them, replies), and for what the
  session watches `notifications/resources/updated` plus `notifications/talos/event` of types `message`,
  `run_finished`, `question` and `approval_requested`, with ids, the place's address and a preview of at most 500
  characters in `untrusted_text` with the notice that it is content. Approvals are decided only inside TALOS. Every
  frame has an `id`, a comment goes out every 25 s on a quiet stream, at most 3 streams per connection and 500 per
  process. A channel the person may no longer read is dropped from what the stream follows.
- **Ending.** `DELETE /mcp` with the session's id ends it (204) and closes its streams. `GET` and `DELETE` without a
  session, or with an integration app's token (ADR 0251), stay 405 with `Allow: POST`.

### 3. Data

- `mcp_event_subscriptions` and `mcp_sessions` are made at boot through `EXTRA_COLUMNS`, both with `org_id`, both
  erased by a workspace reset (`RESET_ERASES`): a subscription without its routine, or a session without its grant,
  has nothing to keep.

## Consequences

- Routines can wait on any MCP server that notifies, and on any read-only tool of one that doesn't, without a clock.
- One replica holds each connection's stream. A replica that stops lets its lease run out and another takes the
  stream within 90 s. The deduplication keys keep the gap from starting a run twice.
- The Reconnect button reaches the replica that serves the request. Another replica holding the lease opens the stream
  again at its own pace (its backoff ends within 5 minutes).
- Apps that take streams see their work move and hear about replies without polling. Apps that only take JSON, and the
  2026 protocol, are untouched.
