# 0251. Integration apps post as themselves, never as a person

- Status: Accepted
- Date: 2026-11-26 (adapted for TALOS)
- Builds on: ADR 0250 (whose words count: an app's message is nobody's, so it teaches and grants nothing), ADR 0119
  (the `/mcp` endpoint, its fenced results and rate limits), ADR 0117 (outside content), ADR 0053 (who is behind a
  run), ADR 0009 (partitioned `messages`), ADR 0201 (workspace reset)
- Code: db `schema/integrations.ts` (`integration_apps`, `integration_app_channels`), `schema/chat.ts` (`author_type`
  `app`, origin `integration`), `client.ts` (`EXTRA_COLUMNS`); engine `workspace-reset.ts` (clearing `integration_apps`),
  `integrations/` (`apps.ts` management and bearer, `traffic.ts` posting and reading, `webhook.ts` delivery, `mcp.ts`
  the three tools, `author.ts` `meta.app`), `messages.ts` (`insertMessageWithRuns` with an app author and delivery outbox
  row), `authority.ts` (`MessageRoot` `app`, `UnattendedReason` `app`), `dispatch.ts` (`mayJoin`), `router.ts`,
  `jobs.ts` (`message.posted`), `context.ts` (prompt line); server `routes/integration-api.ts` (`/api/v1/*`),
  `routes/app/integration-apps.ts` (Settings), `routes/oauth.ts` (`/mcp` with an `agi_` bearer), `engine.ts` (delivery
  job); `@talos/client`, `@talos/ui` (`AppMark` via `colorFace`), `@talos/i18n` (TALOS branding, help page
  `integration-apps`), `apps/web` (`IntegrationAppsSection`, `AppAuthorTags` in `ChatNotices.tsx`), `apps/mobile`
  (`IntegrationsScreen`, glass `AppMark`, `MessageRow.tsx`)

## Context

Bringing external customers' messages into an agent's channel using a person's personal token (ADR 0119) displays every
customer's words under that person's name, leaves the person behind every run they start, and gives the relay no clean
channel for outbound replies.

An integration app solves this as a first-class principal: its own credential, its own name and badge on its messages,
no person behind it, and explicit channel permissions configured by workspace admins.

## Decision

### 1. An app is a principal of its own

- `integration_apps` (per workspace, at most 25) and `integration_app_channels` (channel kind `channel` only, `can_post`),
  together with `messages.author_type` `'app'` widening, are provisioned at startup via `EXTRA_COLUMNS` in
  `packages/db/src/client.ts` (no numbered Drizzle migration), and `integration_apps` is cleared in
  `packages/engine/src/workspace-reset.ts` (tested in `workspace-reset.test.ts`).
- Its token is `agi_` + 43 base62 characters, shown once; only its sha256 hash and last 4 characters (`token_hint`) are
  stored. Rotating replaces the old token immediately; revoking clears it until rotated.
- Its webhook signing secret (`whsec_` + 32 random bytes) is shown once and sealed with the workspace's envelope
  key so the server can sign outbound deliveries.
- Managed by principals with `manage_connectors`, in **Settings › Connectors › Integrations** (`IntegrationsScreen` on
  mobile opens web settings for channel/webhook configuration). Every mutation records an audit event
  (`integration_app.created`, `.updated`, `.token_created`, `.token_revoked`, `.webhook_secret_created`, `.deleted`).

### 2. Its messages

- `messages.author_type = 'app'`, no user and no agent, `origin = 'integration'`, and `meta.app = { id, name, color,
  sender?, key? }` (`sender`: outside display name truncated to 80 chars with control characters stripped).
- Web (`@talos/ui` `AppMark` using `colorFace`) and mobile (`apps/mobile/src/ui/AppMark.tsx` using `LinearGradient`)
  render the app's glass tile, name, **App** badge, and `from <sender>` tooltip—with no person card or presence.

### 3. Agents answer it as a separate principal, with nobody behind it

- `insertMessageWithRuns` lets integration app messages address agents (mentions or router via `message.posted` with
  author `app:<id>`). Only agents whose audience is everyone answer it.
- It does not answer `ask_user` questions, cannot mention everyone, cannot reopen or post in archived threads, and is
  an outsider in mission threads.
- Plan accounts serve it only when configured for everyone (`app:<id>` in `runAsker`).
- It joins only runs started by the same app (`mayJoin` and insert steering check this).
- Its root is `{ kind: "app", appId }` and its run is unattended with reason `app`. A person steering into an app run
  never transfers their authority (`steeredBy` is ignored for app roots).
- Nothing it posts passes `ownTyped` (ADR 0250), and `meta.readOutside` marks it untrusted; the prompt identifies it as
  an integration app connected to TALOS passing external words along and warns that replies leave TALOS via the app.

### 4. The app's own calls & webhooks

- **Public API** `/api/v1/*`: `Authorization: Bearer agi_...` only (no cookies/CSRF, CORS `*` without credentials),
  64 KB max body, OpenAPI documented under `integrationToken`: `GET /channels`, `POST /messages` (`channel_id`,
  `text` up to 8,000 chars, optional `thread_id`, `sender`, `idempotency_key`), `GET /messages?after=<id>&channel_id=&limit=`
  (oldest first; replies carry `in_reply_to`; notices, confidential threads, and deleted messages excluded).
- **`/mcp`**: exposes three app-only tools (`list_channels`, `post_message`, `read_messages`) with external text fenced as
  `untrusted_text`.
- **Rate limits**: per app 120 calls/min and 10,000/day, 30 posts/min and 2,000/day; unknown tokens 30/min per IP.
  Paused, suspended, or deleting workspaces reject all calls.
- **Webhooks**: agent replies in channels the app reads enqueue `integration_app.deliver` in the message transaction
  (transactional outbox). Payloads (`{ type: "message.created", app_id, message }`) are signed with Standard Webhooks
  headers and sent via SSRF-checked `outboundFetch` (with 8 retries on network/408/429/5xx; `assertPublicHttpsUrl` at
  save time).

## Consequences

- Support bots, forms, and monitors connect as isolated app principals instead of borrowing a human token, and all user-facing
  text and help documentation follow TALOS branding (`packages/i18n/test/brand.test.ts`).
