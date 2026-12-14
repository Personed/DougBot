# doug-0062: The Doug's browser on the server, and `web_task`

Status: accepted (2026-11-23) · This instance's own · Builds on ADR 0040 (the agent browser on `agent-browser`), ADR
0054 (the screen layer: plans, targets in words, a judge that checks), ADR 0175 (the right hand's computer: a seat per
person) and ADR 0087 (OpenRouter)

## Context

The Doug (the workspace's right hand) has a computer only as a seat on the workspace's own computer (ADR 0175): it
needs one connected, in system mode, and it works there only for what a person asks in their own conversation. A
workspace without that computer, a channel, a routine, or a run nobody asked for in a DM: the Doug has no browser, and
every refusal told it to hand the work to an agent that has one. So the most common thing people ask it (look
something up on a site, compare prices, fill a form) went to another agent, slowly, or didn't happen.

Its browser tools were also slow for this work: every round is a turn of the Doug's own model (a frontier model, 3 to
9 s a turn, ADR 0054), which reads the page and decides each step.

## Decision

### 1. A browser on the server, for the Doug

The server runs `agent-browser` (the release the runner pins, ADR 0040 §2) itself: `apps/server/src/server-browser/`.

- **One headless Chrome per key**, with a profile folder of its own: a person's own requests to the Doug get theirs
  (`<org>:<doug>:<person>`), everything else the workspace's shared one (`runSeat`, else `SHARED_SEAT`), the same split
  as the seats. Keys become short session names (a socket's path has at most 103 bytes). Past
  `SERVER_BROWSER_SESSIONS` (default 3) the Chrome used longest ago closes; each also closes after 10 idle minutes.
  Profiles live in `SERVER_BROWSER_DIR` (default `/tmp/talos-browser`, gone with the container).
- **Out only through a proxy in this process** (`proxy.ts`): Chrome starts with `--proxy` to a loopback HTTP proxy with
  a random password and `--proxy-bypass <-loopback>` (loopback goes through it too). The proxy resolves each host once,
  refuses private, loopback, link-local (cloud metadata) and reserved addresses (`publicHostAddress`, the same guard as
  a database's host), connects to the address it checked, takes ports 80, 443, 8080 and 8443 only, and sends one
  request per plain-HTTP connection. WebRTC sends no UDP around it.
- **Nothing of the server's in its processes**: `agent-browser` and Chrome get `PATH`, a `HOME` of their own and their
  switches, never this process's environment (keys, the database's address).
- **Only the screen layer's commands** (`browser/surface.ts`): open (http and https only, never `file:` or `chrome:`),
  click, fill, select, keys, scroll, waits, the settle scripts and the snapshot; the capture for Jev's vision. No flag a
  command doesn't need (no `--cdp`, `--profile`, `--args`).
- On when `agent-browser` and a Chrome are found (`SERVER_BROWSER`, default on). The image ships Debian's Chromium and
  the pinned release, checked by its SHA-256 (a test holds the Dockerfile to `AGENT_BROWSER_VERSION`).

### 2. `web_task`: a fast navigator, Jev to find and check

The Doug gets one tool, `web_task {task, url?}` (`packages/engine/src/web-task.ts`), under `browser:use`: it writes
the whole task in words and gets the answer back. Inside, round by round (at most 12 rounds, 4 minutes):

1. The **navigator** reads the task, what was done so far and the page (its text, 12,000 characters, inside
   `untrustedBlock`), and answers one JSON object: the steps it can plan on this page (at most 8, the browser's verbs
   without secrets), `done` with the answer, or `stuck` with why.
2. The **screen layer** runs the steps (`runPlan`): Jev finds each target named in words, on the text or on the image
   (ADR 0054), and checks each `expect`.
3. The report and the page go back to the navigator.

The navigator is a fast model on OpenRouter, fastest first (`NAVIGATOR_MODELS`, default
`inception/mercury-2.5,openai/gpt-oss-120b`): Mercury is a diffusion model (about 1,000 tokens a second), and a model
that fails (no provider serves it, an outage) rests 10 minutes while the next one answers. Its calls go through the
Model Gateway as the Doug's (`GatewayCall.navigator`): reserved and recorded against the Doug's budget at the
navigator's model, with the person's month checked, on the server's own key (`NAVIGATOR_OPENROUTER_KEY`) or else the
workspace's OpenRouter key, never a platform key or the Doug's own credential. Without either key the tool isn't
offered.

What the navigator says is read from page text: the Doug reads its answer inside `untrustedBlock`, like a page.

### 3. Where it runs: the seat first

Where the Doug has its seat for the run (ADR 0175) and that computer is online, the steps run in the seat's browser,
with that person's sign-ins (`createBrowserToolSource(...).seatLink`). Only when it has no computer for the run (none,
no seat, not in system mode, offline: `noComputer`) do they run on the server. A seat that refuses for another reason (a
person driving it, a profile in use) is said as it is, never quietly replaced by the server's browser.

### 4. What the Doug is told

`rightHandTools` says that a website's task is the Doug's even with no computer, through `web_task`, and that it never
hands one to another agent for want of a computer; every "no computer" refusal (`NO_SEAT_MESSAGE`,
`UNASKED_SEAT_MESSAGE`, `NO_HOME_MESSAGE`, `notSystemMessage`) ends with the same.

## Consequences

- The Doug does a website's task itself in every workspace, every channel and every routine, without a connected
  computer; a task of a few pages takes seconds of navigator time instead of a frontier model's turns.
- **Chrome runs in the server's container.** In Docker, Chrome's own sandbox can't start (no user namespaces under the
  default seccomp profile, `cap_drop: ALL`), so `agent-browser` starts it without one there: a page that broke Chrome
  would run as the server's user, in its container. The proxy keeps Chrome off the private network, and its processes
  hold none of the server's keys, but the server's own process is readable by that user. A separate container for the
  browser, on a network of its own, closes that, at the cost of one more service; it is the next step if this browser
  is offered to every workspace of a shared server.
- Every Chrome takes about 300 MB of the container's memory (`AGENTES_MEMORY`), at most `SERVER_BROWSER_SESSIONS` at
  once.
- The server's browser keeps no sign-in a person made elsewhere: a site that needs one is `stuck`, and the Doug says so
  (or does it in the person's seat, where there is one).
- No live view of the server's browser yet: people see the steps' result, not the page.
- Profiles under `/tmp` go with the container; one kept on a volume stays until it is removed by hand (a deleted
  workspace's profiles included).

## Addendum 2026-12-09: Mercury on Inception's own API

OpenRouter lists `inception/mercury-2.5` with no provider serving it, so every navigator turn fell to the next model.
Mercury now comes from Inception itself: the provider `inception` (plain Chat Completions at
`https://api.inceptionlabs.ai/v1`, `createOpenRouterProvider`'s compatible mode) and the catalog row `mercury-3` at its
list prices, offered to no picker. With `INCEPTION_API_KEY` the server puts `MERCURY_NAVIGATOR` before
`NAVIGATOR_MODELS`. Its calls go with no thinking (`effort: "none"`, sent as Mercury's `reasoning_effort: "instant"`):
measured with the navigator's prompt, about 0.4 s and 30 output tokens a round, against 0.9 to 2 s and 400 to 1,100
reasoning tokens at `low`. The key is the server's: its own expense, or, where the server reaches Doug Wallet itself,
the workspace's wallet while it is ready (doug-0135 §8.5, addendum 2026-12-09). A model with no key for the workspace
hands the round to the next one (`navigate` in `web-task.ts`), so a workspace with its own OpenRouter key and an empty
wallet still navigates.

## Addendum 2026-12-12: a clean screenshot fallback for workspace agents

`take_screenshot` may use the server's browser when the agent's computer is otherwise ready but its own Chrome cannot start (the common container case). That fallback is narrower than `web_task`: it opens only the public URL the agent already validated, takes an unannotated PNG, writes the bytes back through the machine sandbox of the computer the file belongs to and says the server browser has none of the computer's sign-ins. It is never used for an explicit remote `computer` or a shared browser profile. The same proxy, command whitelist, per-key profiles, session cap and idle close above still apply, so offering the tool keeps no Chromium permanently alive. ADR 9011 carries the tenant-workspace product decision.
