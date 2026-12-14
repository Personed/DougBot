# doug-0149: Sharing a page an agent serves on its computer

Status: proposed, 2026-12-07. This instance's own. Builds on ADR 0025 (connected computers dial out), ADR 0058 (streams
over a data socket), ADR 0176 (`keep_running`), docs/adr/doug-0080-contained-runner.md and
docs/adr/doug-0108-contained-runner-everywhere.md (the runner's box), docs/adr/doug-0040-proof-on-delivery.md.

## Context

An agent that builds a site, an app or a dashboard starts a dev server on its computer (`task_start`, a `shell` task)
and wants a person to open it, often on a phone. Today there is no way to do that, and the agent can't tell.

**What we measured (2026-12-07).** In the network the production runner lives in (its box: pasta with `-t none -u none`,
`-T` only for the server's port, the same flags as `pastaArgs` in `apps/server/runner/box-plan.ts`) a
server on `0.0.0.0:8766` answered `200` to `curl http://127.0.0.1:8766/` from inside, and nothing (connection refused)
from the same computer's loopback, its public address and its Tailscale address. The box takes no inbound port by
design: that is what keeps a dev server or a debugging port from becoming a door into the computer. So every agent on
a contained runner (production, and every Linux user install since doug-0108) that checks its own page gets `200` and
then sends a link nobody can open. On a Mac or Windows computer with no box the result depends on the computer's
firewall (Windows refuses inbound by default), and on the person's phone being on the same network or tailnet.

A second team reported the same trap in public the same week: the agent's own check passed, the phone got nothing, and
part of the routes failed because the server was tied to the session that started it. The last part is already solved
here: `task_start` runs a command detached from the turn and the CLI, `endProcessGroupOnExit` spares detached dev
servers (docs/adr/doug-0095-idle-cli-sessions-and-process-cleanup.md) and `keep_running` holds a process while nobody
uses the computer (ADR 0176).

Proof on delivery does not make it worse: `runProof` only takes `https` pages a service named (`proofUrl`), so a
private `http://100.x.y.z:3000` is never shown as proof. But the reply's text still says "open it here", and nothing
checks it.

Opening an inbound port is not the answer. It undoes the box, it would need the person's router, firewall or tailnet on
every phone, and the computer would have to be reachable at all, which a laptop behind NAT never is. The computer
already keeps one connection open to the server (ADR 0025), and the server already carries bytes between a person and
a stream the runner opens (desktops and terminals, ADR 0058; browser frames, ADR 0040 §7.1; borrowed internet,
docs/adr/doug-0073-internet-emprestada.md). A page on the computer's loopback is one more such stream.

## Decision

### 1. What the agent does

A new tool on computers, `share_port {port, what, path?}` (`packages/engine/src/sandbox-tools.ts`, area `sandbox` in
`run-policy.ts`, offered with Run code). It:

- asks the runner to check that the port answers on the computer's loopback and belongs to a process of this agent
  (§3), then fetches `path` (default `/`) through the whole chain a person's browser will use (server → data socket →
  runner → `127.0.0.1:<port>`) and returns that status, so "it works" means "it works from outside";
- makes a preview (one row per agent and port, `port_previews` in `EXTRA_COLUMNS`: org, agent, machine, run, channel,
  port, `what`, created, last used, ends) and posts it in the conversation as a card (`meta.preview`) with the link,
  its QR code on the web, and Stop;
- answers with the link `PUBLIC_URL/preview/<id>`: the TALOS address the person already opens, on the web or the
  phone app.

The agent reads one line beside Run code: a page it serves on its computer reaches people only through `share_port`;
never send a `localhost`, private, CGNAT or `.ts.net` address; bind the server to `127.0.0.1`; the check
`share_port` returns is the one that counts.

A reply that still carries such a link (host `localhost`, a loopback, private, link-local or CGNAT address, or a name
under `.local`, `.internal`, `.lan`, `.ts.net`; the address tests in `net-guard.ts`) from a run on a computer is sent
back once before it posts, with that line (a deterministic check in `executor.ts`, like the turn-end nudges of
docs/adr/doug-0080-instinct-mode.md; never a model call).

### 2. What the person does

They tap the link or the card. `GET /preview/<id>` on the app's origin checks the session and that they may read the
preview's conversation (`requireChannelAccess`, so the same people who see the agent's reply), then redirects to the
preview's own origin with a one-use ticket (`socket-ticket.ts`'s pattern, 60 s). The preview origin trades the ticket
for a cookie of its own (host-only, `HttpOnly`, `Secure`, `SameSite=Lax`, as long as the preview) and serves the page.
Anyone without access gets the app's own refusal page; nothing of the agent's page is served to them. People outside
the workspace are out of scope here.

### 3. Safety

- **A separate origin.** The agent's page is code the agent wrote or ran, so it never runs on the app's origin: each
  preview is served at `https://<id>.<PREVIEW_DOMAIN>` (`<id>` 128 random bits, base32). The app's session cookie is
  host-only (Better Auth without cross-subdomain cookies), so it never reaches a preview, and every state-changing app
  route already refuses a request whose `Origin` isn't the app's (`requestOriginAllowed`). A registrable domain apart
  from the app's is recommended (then the two are not even same-site); a subdomain of it is allowed.
- **Only the agent's own port.** The runner dials only `127.0.0.1`/`::1` and only a port whose listening socket
  belongs to a process of that agent (Linux: `/proc/net/tcp*` inode to the owning pid, under the agent's tasks or its
  OS user in system mode; a Mac: `lsof -nP -iTCP:<port> -sTCP:LISTEN`; Windows: `Get-NetTCPConnection`). The runner's
  own listeners (the browser's DevTools port, the egress proxy, the desktop's sockets) are refused by name whatever
  owns them. A process that was not the agent's (the person's own apps on their computer) is never shared.
- **Nothing opens inbound.** The box, its firewall and pasta's flags are unchanged: the runner is inside the box and
  reaches the box's loopback itself; on a Mac, on Windows and in system mode it dials the computer's loopback, which no
  firewall stands in front of.
- **Bounded.** A preview ends when the agent stops it, a person presses Stop, the port stops answering for 10 minutes,
  the agent leaves the computer, or at `ends` (24 hours, renewed by `share_port` again up to 7 days, like
  `keep_running`). Requests and bytes count against `STREAM_LIMITS`-style caps per preview and per workspace; the
  audit log has `preview.shared`, `preview.opened` (first open per person) and `preview.stopped`. The operator API
  reads counts only.

### 4. The bytes

`stream.open` takes a new kind, `{kind: "port", port}` (protocol 82, `PORT_SHARE_PROTOCOL`); the runner dials a data
socket for it (`stream.hello` as today) and copies bytes between it and `127.0.0.1:<port>`. The preview origin is an
HTTP/1.1 reverse proxy in the server process (`apps/server/src/realtime/previews.ts`): one stream per kept-alive
connection, a small pool per preview, WebSocket upgrades piped as bytes (a dev server's hot reload). It sends
`Host: localhost:<port>` upstream with the real host in `X-Forwarded-Host` and `X-Forwarded-Proto: https`, since dev
servers refuse hosts they don't know (Vite's `allowedHosts`). A runner older than protocol 82 answers
`runner_outdated`, and `share_port` says the computer needs its update.

### 5. Where the preview domain comes from

`PREVIEW_DOMAIN` (`packages/config/src/schema.ts`): a wildcard DNS name and certificate pointing at the server, which
serves every host under it as a preview. Without it, `share_port` is not offered, and the agent shows its work the way
it can today: its browser on the page with the person watching (ADR 0040), screenshots or a recording. TALOS's own
servers set it; a self-hosted server sets it beside its domain (Caddy's on-demand wildcard needs a DNS challenge), or
gets one with its public address once docs/adr/doug-0146-public-address-through-talos.md lands.

## Consequences

- The agents' "it works" is checked on the person's path, and the conversation carries a link that opens on a phone
  with no VPN, no firewall change and no port opened on the computer.
- Every runner learns one stream kind; the server runs one more proxy, and pays its bandwidth (counted).
- A preview is only as private as the conversation it was shared in: everyone who reads that conversation may open
  it, and the page can't read the app's session.

## Open questions for the owner

1. The preview domain for TALOS's own servers (a registrable domain of its own, recommended, or a subdomain of the
   app's).
2. Whether people outside the workspace (a client) may ever open a preview, and how (a link with its own token, as the
   approval portal's `/p/<token>`, docs/adr/doug-0031-embedded-approval-portal.md).
3. Whether the reply check of §1 should also cover a run with no computer (a link the agent copied from somewhere).
