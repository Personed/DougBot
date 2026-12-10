# 9007. Native whatsmeow gateway

- Status: Accepted
- Date: 2026-12-10

## Context

ADR doug-0001 chose Evolution Go as the WhatsApp Web gateway because it already exposed a REST API over whatsmeow. That convenience costs memory and operational weight: the service carries an admin interface, queue integrations, a message database and many features DougBot never calls. The small-installation target is one vCPU and 1 GB of RAM for the whole stack, and ADR 9006 already made the core database embedded SQLite. A separate general-purpose gateway with its own storage daemons and feature surface does not fit that target.

## Decision

DougBot carries its own gateway in `gateway/whatsmeow`, directly over `go.mau.fi/whatsmeow`. It is one statically linked Go binary. Its only persistent state is the embedded SQLite file `/app/data/whatsapp.db` in the same mounted `/app/data` volume as the application's `/app/data/dougbot.db`, so pairing keys and application history survive container restarts together.

The gateway's local HTTP API is instance-scoped for DougBot's multi-number model. It exposes session management (`POST /instances`, `POST /instances/{ref}/connect`, `GET /instances/{ref}/status`, `GET /instances/{ref}/qr`, `POST /instances/{ref}/logout`, `DELETE /instances/{id}`), message operations, and the single-session convenience routes required by small installations: `GET /qr`, `GET /status`, `POST /logout` and `POST /send`. `POST /send` accepts a recipient and either text or a local media path. Incoming events are posted directly to the core webhook URL configured when the instance connects. Current instances use the fixed `/api/webhooks/whatsapp` path, authenticated first by a bearer credential derived from `WHATSAPP_GATEWAY_KEY` and then by the `instanceToken` already inside the event envelope, so no per-number secret has to appear in a request path. Stored legacy per-number webhook paths are normalized to the fixed path when the gateway posts.

The gateway uses whatsmeow's automatic reconnection, whose retry delay grows with consecutive failures. `POST /logout` logs the device out, disconnects it, deletes the device keys from the SQLite store and clears the gateway's instance row state, so the next connect pairs from a new QR code instead of reusing stale keys.

`WHATSAPP_GATEWAY_KEY` is the admin key: only it creates and deletes instances. An instance token answers and uses only its own `/instances/{ref}/...` routes except `connect`, which chooses the webhook destination and is admin-only; on the single-instance convenience routes it is scoped to its own instance. The reference may be the legacy raw token, but the core uses its SHA-256 digest: request analytics at an edge can show paths, while the token itself remains only in the `apikey` header. `/health` stays unauthenticated so the container healthcheck works without a secret. A keyless gateway is only for local development; the compose service is not published on a host port.

The core adapter is `createWhatsmeowGateway`; the Evolution Go adapter and image build are removed. The event envelope intentionally remains the one `parseWhatsmeowEvent` reads (`event`, `data`, `instanceId`, `instanceToken`, `instanceName`): that parser is DougBot's anti-corruption layer, not Evolution Go itself, and keeping it unchanged avoids touching conversation logic.

## Consequences

- The gateway has no Python dependency, external database, queue daemon or admin web interface.
- The compose `whatsapp` profile shares the named `dougbot-data` volume at `/app/data`; operators must keep that volume to keep both chat history and WhatsApp pairing.
- Memory needed by WhatsApp is bounded by the Go process and SQLite, not by a second general-purpose application stack. The image runs with `GOGC=20` and `GOMEMLIMIT=180MiB` so pairing and media bursts collect early instead of using the Go runtime's much larger default heap target. Media uploads and downloads still use memory proportional to the file while they are in flight.
- The REST API is local infrastructure, not a public stable API. Changes to it must update `packages/adapters/src/whatsapp.ts` and the gateway together.
