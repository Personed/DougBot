# doug-0133: MCP Apps show inline, in the same sandbox with no network, and can only propose

Status: accepted (2026-12-04). This instance's own; amends ADR 0016, 0019, 0113 and 0117.

## Context

MCP servers may ship an interactive view of a tool's result (MCP Apps, SEP-1865): the tool names a `ui://` resource
of type `text/html;profile=mcp-app`, and a host runs that page in a frame and talks to it in JSON-RPC over
`postMessage`. TALOS showed only the result's words. The page is third-party code, and what it shows comes from
third-party data, so it must get no more than a live block gets.

## Decision

### Off unless the installation turns it on (`MCP_APPS`)

- `MCP_APPS` is `off` by default; `on` enables everything below.
- `off`: agents' sessions advertise no UI capability, no view is read with `resources/read`, one sent with an answer is
  dropped, and no card is made or kept: the call answers with its words.
- Either way a tool whose `_meta.ui.visibility` leaves out `model` is offered to no model, and an embedded page is never
  part of what the model reads.
- Cards kept while it was on stay on their replies.
- The sessions the settings screens open to connect a server and list its tools advertise no UI capability either way.

### Capture (`connectors/mcp.ts`, `connectors/mcp-apps.ts`)

- With `MCP_APPS=on`, every session an agent's tools open advertises `capabilities.extensions["io.modelcontextprotocol/ui"] = {mimeTypes:
  ["text/html;profile=mcp-app"]}`.
- A listed tool keeps `_meta.ui.resourceUri` (or the older `_meta["ui/resourceUri"]`), only as a `ui://` address of
  at most 2048 characters. A tool whose `_meta.ui.visibility` leaves out `model` is for its view alone and is offered
  to no model.
- After a call answers without an error, its view is the `ui://` resource of that MIME type embedded in the result,
  else the tool's own resource read with `resources/read` on the same session (5 s). Any other MIME type, another
  address, an empty page or one over 512 KiB is left out. A view never fails a call, never sends it again, and the
  call's words stand. An embedded page is never part of what the model reads.
- The view is kept with the call's arguments (64 KiB), the answer's text (64 KiB) and `structuredContent`
  (256 KiB, 32 levels, 20,000 values), past which each is cut or left out. Header values the session was opened with
  are masked in all of it. No header, token or signed statement is ever part of it.
- A view from a person's own connection (ADR 0099) is kept only in a direct message whose one person is its owner: a
  card shows the whole answer, which the agent's words may not.
- At most 8 views a run. A background run keeps none.
- A view takes nothing back on the server either: block state, draws and replies sent through one are refused
  (`refuseAppView`). An older phone build, which doesn't know the kind, offers to run the page as an agent's own; this
  holds there too.

### Storage

No migration. Each call's view is a new conversation block (ADR 0113): an artifact of kind `block`, `in_drive` false,
`untrusted`, whose content is `{kind: "block", html, subtitle, app}` and whose visibility is its conversation's. Only
the server makes one (`createMcpAppArtifact`); `updateArtifact` refuses to replace one, so every card keeps its own
call. It goes on the run's reply through `meta.artifacts` with `app: true`, an approved call's included. It is not
counted as a file the run saved, nor sent to WhatsApp. An agent that opens it reads the call and its answer, never
the page. People may keep it in the Drive, as any block.

### Running (`packages/client/src/lib/mcp-apps.ts`)

The page runs only inside `isolatedPage()`: `sandbox="allow-scripts allow-forms"` with no `allow-same-origin`, and
the policy with `default-src 'none'`, `form-action 'none'`, `webrtc 'block'` and no DNS prefetch. A page that loads
anything from the network doesn't get it. Resource `_meta.ui.csp`, `permissions` and `domain` are ignored. Unlike a
block that is the agent's own page (ADR 0113), it runs as soon as it shows: its code is the connected server's, not
written by an agent that may have been led astray, and it is meant to have no way out of its frame but the bridge
below. The limit ADR 0113 records holds here too: a browser that doesn't know `webrtc 'block'` (Chrome today) lets a
page that sets out to do it leak a little through a STUN or TURN server of its choosing. What a view holds is the one
call its own server answered, plus what a person writes in it.

Its frame loads it from a `data:` URL, never a `blob:` one: in a sandboxed blob frame `location.origin` still reads
as the app's own address, and libraries in apps built with the official SDK take that for a real one and fail.

The bridge speaks a subset of SEP-1865:

| From the page | What happens |
|---|---|
| `ui/initialize` | Host info `TALOS`, protocol `2026-01-26`, theme, locale, `inline`, size |
| `ui/notifications/initialized` | `ui/notifications/tool-input`, then `tool-result`, once for each `ui/initialize`. A page that never says it gets them 1.5 s after the answer |
| `ui/notifications/size-changed` | The frame's height, 24 to 8000 px. A shim measures pages that report none, and marks growth that only follows the frame's own (`100vh` and a margin), which isn't followed. As a backstop, a page growing by the very same step over 40 quick times in a row stops growing |
| `ui/message` | A proposal: plain text, at most 4000 characters, control, format (invisible and reordering) characters removed. Right after the person's own click or tap inside the frame, one message for each, it goes into the conversation's message box, after what it holds. Otherwise it waits under the frame with a button. Where nothing can be written, it can be copied. It is never sent |
| `ui/open-link` | Only `http` and `https`, with no name or password. The whole address shows under the frame and opens on the person's click, with `noopener,noreferrer` |
| `ui/request-display-mode` | `inline` |
| `ping` | Answered |
| `tools/call`, `resources/*`, `ui/update-model-context`, sampling and anything else | `-32601 Method not found` |

The theme goes to a running page as `ui/notifications/host-context-changed`.

The browser alone can't say a click was inside the frame: any page may take the focus without one, and the click or
key the person just made beside it then looks like its own. So the shim, which runs before any of the page's scripts,
tells each real pointer press (`isTrusted`) with a random word the page can't read. A key pressed in the view counts
for nothing here: words proposed that way wait under the frame.

A page that takes the focus from a field the person is writing in, with no press inside it and no Tab into it, gives
it back at once; the second time, its view is taken down and says so, with a button that shows it again. Nothing set
on a frame keeps its own page from calling `focus()`.

The phone app doesn't run the page: it shows the card with the answer as text and says to open it on the web.

## Consequences

- No view can call a tool, so approvals and the Tool Gateway are never bypassed. Views that depend on calling back
  into their server show only what the call gave them.
- Views that load libraries, fonts or pictures from the network show broken. A server must inline them.
- A view over 512 KiB isn't shown. The small example apps of the official SDK 2 are already 240 to 450 KiB; ones that
  bundle a large library (its PDF viewer example is 4 MB) answer in words only.
- Not covered: views from Composio sessions and our own native connectors, and `ui/download-file`.
