# doug-0126: Meeting bot for external calls (listen-only V1)

Status: accepted (2026-12-04) · This instance's own

## Context

Teams run external calls on Google Meet and Microsoft Teams and want the Doug to join as a visible note-taker,
transcribe in near real time, answer questions about what is being discussed on demand, and publish structured meeting
minutes plus the full transcript to the Drive when the call ends.

A meeting bot needs a full browser with audio capture, which cannot live inside the main server process:
- Chromium in Docker under `cap_drop: ALL` runs with `--no-sandbox` (ADR doug-0062), so the browser must sit in its own
  container with strict network isolation.
- Calls last up to 4 hours, outliving server restarts and auto-updates (ADR doug-0077).
- Provider keys (OpenAI, Groq, ElevenLabs, fixed-IP proxy credentials) must never enter a browser container.
- External participants' speech and names are untrusted input and must never gain workspace authority.

### Viability spike measurements (2026-12-03, OVH VPS)

Measured with Chrome 156 + Xvfb + authenticated TCP-only egress proxy (`disable_non_proxied_udp`, without any
`AutomationControlled` stealth flag):
- Real Chrome memory (cgroup PSS via `/proc/*/smaps_rollup`): 477 MB (WebRTC fixture), 579 MB (Meet pre-join),
  530 MB (Teams pre-join), 798–820 MB (active Meet call) — well inside a 2 GB per-container budget.
- Google Meet guest flow (`Continuar como convidado` -> `Pedir para participar`): entered without CAPTCHA or login
  redirect; transparency notice sent and read back; 2,172 audio packets (241 KB in 90 s ≈ 10.6 MB/h audio only).
  Inbound remote video consumed ~580 MB/h when left on, confirming remote video must be disabled to stay under 200 MB/h.
- Microsoft Teams (`teams.live.com/light-meetings/launch`): required CDP re-attach across COOP/COEP navigation and up to
  90 s hydration wait; reached lobby cleanly without CAPTCHA or sign-in redirect.
- Local WebRTC fixture (`RTCPeerConnection`): `notes stop` detected in 40–127 ms (target ≤ 5 s); `chat_closed` failed
  closed immediately; SSRF (`169.254.169.254`), blocked ports (`8080`), and `strict_upstream` failure all enforced.

## Decision

### 1. Optional adapter behind `MeetingBridge` and pull protocol

The core server stays PostgreSQL-only (ADR 0005). External meeting support is enabled only when `MEETING_BRIDGE_URL`
(one or more comma-separated worker URLs) and `MEETING_BRIDGE_KEY` are configured.

Communication is **strictly unidirectional pull** (`talos -> meeting-egress -> meeting-bot`):
- No webhooks, no `callbackUrl`, no `callbackToken`, no `MEETING_HOOK_URL`, and no raw audio stored in PostgreSQL.
- `meeting-bot` buffers events and WebM/Opus chunks in `tmpfs` (up to 64 MiB per session, ~6 h at 24 kbps).
- The server pulls via a 30 s row lease on `meeting_sessions` **outside the outbox**, so 4 h calls never block
  `SIGUSR2` / `restart: ready` (ADR doug-0005). After transcribing and persisting a segment, the server calls
  `POST /v1/sessions/:id/ack` and the sidecar frees the chunk.
- If the server is unreachable for 10 min, the sidecar stops capture and leaves the call. If a worker restarts
  (`bootId` changes), the session ends as `interrupted` (`worker_lost`) and publishes partial minutes without rejoining.

### 2. Three-network container topology and 1 session per container

`MEETING_MAX_SESSIONS=1` per `meeting-bot` container: PulseAudio sinks inside one daemon are not a security boundary
under `--no-sandbox`. Horizontal scaling runs multiple `(meeting-egress, meeting-bot)` pairs listed in
`MEETING_BRIDGE_URL`.

```text
talos ──(meeting-control, internal)── meeting-egress ──(meeting-media, internal)── meeting-bot
                                              └──(meeting-egress-net)── internet / fixed IP
```

- `meeting-bot` shares **no network** with `talos`, `postgres`, `speech`, or other bots, and has no direct internet
  route. It cannot reach the Operator API or cloud metadata.
- `meeting-egress` proxies control traffic on `meeting-control` (Bearer `MEETING_BRIDGE_KEY`) and serves an
  authenticated HTTP CONNECT proxy on `meeting-media` with SSRF checks (`publicHostAddress`), restricted ports
  (`MEETING_EGRESS_PORTS`, default `80,443`), no 60 s idle timeout on quiet calls, and fail-closed `strict_upstream`.
- Credentials for `fixed_ip` (ADR doug-0075) never enter `meeting-bot`. The tunnel mode (`direct` or `fixed_ip`) is
  fixed for the entire call; `fixed_ip` failures end the session with `egress_lost` and never silently fall back to
  direct or trigger workspace IP replacement.
- Borrowed internet (ADR doug-0073) is never used for meetings.
- `dialUpstream` (SOCKS5) encodes literal IPv4 (`0x01`) and IPv6 (`0x04`) addresses properly for TURN servers.

### 3. Zero disguise, zero evasion, and fail-closed Transparency Gate

- Chromium uses its own explicit flag list with a unit test forbidding `AutomationControlled`.
- The bot joins openly as `TALOS Notes` (configurable without parentheses; never a person's name), optionally exposing
  a static 1 FPS virtual camera frame bearing the TALOS logo and `"TALOS Notes · Transcrevendo"`.
- CAPTCHA, platform bot blocks, or sign-in walls immediately terminate the session (`captcha`, `bot_blocked`,
  `signin_required`); the server never retries over another IP.
- **Transparency Gate (fail-closed):** capture starts only after posting the notice in the call chat (teaching
  `notes stop` without `@`, sent via button click rather than Enter) and verifying all three conditions: (1) the bot's
  own message containing the short session code is read back from the chat DOM, (2) the input cleared, and (3) no send
  error appears after 3 s.
- **Continuous enforcement:** if the chat closes or becomes unreadable for 30 s, capture stops and the bot leaves
  (`chat_closed` / `notice_unconfirmed` / `chat_lost`).
- **Late joiners:** reposts in a single window `max(arrival + 10 s, lastNotice + 60 s)` (≤ 60 s worst case, stated on
  the live card). If the participant list is unreadable, reposts every 5 min. In `paused` state, audio is discarded.
- **V1 chat scope:** chat text is matched strictly inside `meeting-bot` for `notes stop` (case/space/`@` normalized,
  messages after join by non-self senders only) and discarded; only `stop_requested` leaves the container.

### 4. Server-side sequential STT and speaker-change chunking

- Zero provider API keys live in `meeting-bot`.
- The sidecar captures the dedicated PulseAudio null-sink (`module-suspend-on-idle` disabled), tracks sample clock vs
  monotonic clock (correcting > 200 ms drift), and cuts WebM/Opus chunks on DOM active-speaker changes (min 3 s, target
  6–12 s, max 20 s, 300 ms overlap deduplicated lexically on the server).
- The server transcribes sequentially (one engine at a time, avoiding `firstWords` double billing), excluding async
  polling providers (`assemblyai`, `soniox`) from live meetings.
- Workspace setting `meeting_speech`: `"local_only" | "chain"` (defaults to `"local_only"` when `local` is first in the
  chain, so local-speech failure produces a gap marker rather than leaking audio to a paid external engine).
- `extensionOf("audio/ogg")` in `speech.ts` is fixed to `"ogg"`.

### 5. Governance, multi-tenancy, Drive minutes, and Doug controls

- Tables created via `EXTRA_COLUMNS` (`packages/db/src/client.ts`), all carrying `org_id`:
  - `meeting_sessions` and `meeting_segments` (`RESET_ERASES`). Meeting URLs are strictly validated, canonicalized, and
    stored sealed (`sealSecret`), never written to logs or `audit_log`.
  - `meeting_usage` (`RESET_KEEPS`) tracks minutes, starts, and STT cost so workspace resets never clear quotas.
- Workspace limits: 1 active session (same active URL deduplicates), 6 joins/hour, 8 hours/day. Workspace suspension,
  deletion, and reset immediately stop active sessions.
- `meeting_join` is in `asksByChoice` (not bypassed by "Nunca perguntar"); approval is waived only when the person
  pasted the exact meeting URL in the triggering message or clicked directly in the UI.
- All transcript text and participant display names (sanitized single-line, ≤ 80 chars, labeled as unverified meeting
  names) pass through `untrustedBlock` with `readOutside: true`. Final notices never instruct agents to execute actions
  promised in external speech.
- While live, the Doug's prompt receives a single lightweight line pointing to `meeting_read_live`, alongside
  `meeting_join`, `meeting_leave`, and `meeting_status`. Users also control sessions directly from chat live cards, the
  conversation menu, and Settings › Voice.
- On end (`ended`, `interrupted`, `limit`), one atomic transaction marks the session done, writes the full transcript
  to a Drive document (same audience as the source conversation, excluded from `context_items`), builds map-reduce
  minutes across 20–30 min windows citing `[#seq]` segments, and delivers `wait_result` to the Doug.

### 6. Updater separation (ADR doug-0077)

`deploy/updater/update.sh` excludes `meeting-bot` and `meeting-egress` from `services()` so an unhealthy bot never rolls
back `talos` or drops an active call. Meeting services are updated in a separate non-blocking pass only when `/health`
reports `busy: false`.

## Consequences

- V1 ships listen-only with Google Meet and Microsoft Teams (beta, per-platform kill-switch) and a real
  `RTCPeerConnection` CI fixture (no Jitsi in V1).
- Google Calendar opt-in (`ask_first`) moves to V1.1 with a dedicated reader supporting personal connections, `eventId`,
  `attendees`, and full location URLs.
- Voice interjection (V2) reuses the same PulseAudio container and `MeetingBridge` by adding a virtual mic source.

## Addendum 2026-12-06: the images are published

The compose file's `meetings` profile pulled `ghcr.io/talosapp/meeting-egress` and `ghcr.io/talosapp/meeting-bot`,
but nothing built or published them, so no server could turn the bot on, talos.app included, and the Meetings page
only said the bot wasn't on. `deploy/publish-meeting-images.sh` now builds both from `deploy/meeting-egress` and
`deploy/meeting-bot` for amd64 and arm64 in the same buildx builder as `deploy/publish-image.sh`, tagged
`doug-<commit>` and `latest`, and talos.app's update runs it beside the app's image. talos.app runs the profile
since this date (`MEETING_BRIDGE_URL=http://meeting-egress:8090`, a generated `MEETING_BRIDGE_KEY`).

Turning it on still takes the profile and the two variables by hand. Doing it with no configuration (the key made and
shared by the containers, the app finding the bridge itself, a button in the Meetings page through the updater, a
question in the installer, the "Doug entra" switch off while there is no bot) is the next step, in its own addendum.

## Addendum 2026-12-10: on in every install

A self-hosted server now has the meeting bot as DougBot's own servers do. The compose file drops the `meetings`
profile, so `meeting-egress` and `meeting-bot` run in every Docker install, and the app gets
`MEETING_BRIDGE_URL=http://meeting-egress:8090` with `MEETING_BRIDGE_KEY`, or else `POSTGRES_PASSWORD`, as the key
both sides use (the same fallback the WhatsApp gateway took, doug-0001 addendum 2026-12-10). Anything in `.env` wins.

- The key's 16-character minimum moved from the config schema to `meetingBridgeOf` (`apps/server/src/start.ts`): a
  shorter key leaves the bot off with a line in the log instead of keeping the app from starting, since a password
  chosen by hand may be short. `meeting-egress` still refuses it.
- Between calls the two take a few megabytes; the cost is the download, about 1.6 GB on disk.
- The updater already brought the two up after the app and skips them during a call (§6); with the profile gone, the
  servers that never had them get them on their next update.
