# 9012. Secure first owner and local data resilience

## Status

Accepted (2026-12-12).

## Context

A public self-hosted installation with an empty database had a first-account race: with `ALLOW_SIGNUP=false`,
the first browser to reach ordinary sign-up became the installation owner. Upgrades from the pre-rebrand deployment
could also look empty when the old SQLite file was not beside the new `talos.db` name. Finally, WhatsApp events were
retried only in memory, so a gateway or core restart could drop received messages.

## Decision

1. **First owner setup is never anonymous when sign-up is closed.** `TALOS_ADMIN_EMAIL` and
   `TALOS_ADMIN_PASSWORD` seed the owner once, only while the users table is empty. When they are absent and no
   installer-provided owner link/key exists, boot prints an owner link whose token is derived from `TALOS_SECRET`
   with the independent `owner-setup` key purpose. The token is accepted in `x-talos-owner-token` or the
   `owner_token` query parameter for the first email sign-up, and in the existing `/owner#claim=` setup flow. It is
   not the master secret and becomes useless once an account exists. `ALLOW_SIGNUP=true` remains an explicit
   operator choice to open sign-up.
2. **Legacy SQLite data is adopted before a virgin database can be created.** Opening `talos.db` first checks the
   sibling `dougbot.db` and the documented legacy host paths under `/var/lib/dougbot`; both compose files mount the
   pre-rebrand `dougbot-data` volume read-only at that path, so an upgrade can see the data it used to own. A sibling file is moved
   atomically; a file in another mount is copied through SQLite's consistent `VACUUM INTO` (with an offline file-copy fallback
   for read-only mounts), never overwritten, and left in place. Missing uploaded files and session
   directories beside it are merged into the new volume without overwriting anything; the gateway adopts a legacy
   `whatsapp.db` itself before opening its target, avoiding a boot race. Detection and successful migration are
   explicit boot logs.
3. **WhatsApp webhook delivery is a SQLite outbox.** The whatsmeow gateway writes every webhook payload to
   `messages_queue` as `PENDING` before delivery. One lightweight in-process queue worker delivers rows in order,
   marks them `DELIVERED` only after a 2xx answer, and otherwise keeps them `PENDING` with persisted exponential
   backoff. After the configured attempt limit the row becomes `FAILED` and a dead-letter error is logged. Pending
   rows survive process restarts because they live in the same `whatsapp.db`; delivered rows are pruned after 24
   hours so the outbox does not grow without bound; no Redis, RabbitMQ or extra daemon is introduced.
4. **Backups stay additive.** The main `agentes-*.dump` artifact keeps its existing single-database restore format.
   When `WHATSAPP_DB` exists, the backup service also uploads `agentes-whatsapp-*.tar`, containing a consistent
   SQLite backup of the gateway database plus any `whatsapp_sessions`/`whatsapp-sessions` directory. Age encryption
   and retention cover both artifact families.

## Consequences

- An operator who automates deployment should set both `TALOS_ADMIN_*` variables. Without them, the owner link is
  available only in the host's boot logs, which is the intended trust boundary.
- The first sign-up with the owner token uses the ordinary Better Auth flow, so verification email and onboarding
  hooks stay identical to any other account.
- WhatsApp delivery is at-least-once: a crash after a successful HTTP response but before the `DELIVERED` update can
  redeliver an event. The core already treats webhook processing idempotently.
- One queue worker favors memory footprint and event ordering over throughput. The local core webhook is the expected
  consumer; if a future high-volume deployment needs parallelism, it should shard rows explicitly rather than add a
  heavy external broker.
- Legacy file copying expects the old service to be stopped during upgrade, as compose upgrades already do. The old
  copy is preserved for rollback.
