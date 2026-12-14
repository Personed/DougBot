# doug-0072: Apps through Composio on every installation, through TALOS

Status: accepted (2026-11-27) · This instance's own · Builds on ADR 0038 (mailboxes for agents), ADR 0103 (connector
usage), ADR 0107 (services through Composio), docs/adr/doug-0039-connect-and-continue.md, and follows the shape of the
push relay (ADR 0152) and of Google sign-in through TALOS's site (docs/adr/doug-0061-google-relay.md)

## Context

Instagram, Gmail, Outlook, Google Drive, Slack, HubSpot and about twenty more apps connect only through Composio
(ADR 0107), which needs a Composio project's key on the server (`COMPOSIO_API_KEY`). Almost no self-hosted
installation has one, so on those servers every one of these apps read as unavailable, and the Doug told a customer
who asked it to post on his clients' Instagram that "the Instagram connector exists but is off on this installation;
whoever runs it has to turn it on". Nobody there could, and the Doug didn't know what else the catalog held.

The owner decided that self-hosted installations get these apps through talos.app, on TALOS's own Composio
project and cost, with nothing to set up.

## Decision

### 1. TALOS's connector relay (`COMPOSIO_RELAY_SERVE=on`, only on TALOS's site)

`apps/server/src/routes/composio-relay.ts`, mounted at `/api/composio-relay/v1` when the switch is on and the server
has its own `COMPOSIO_API_KEY`. Server to server, JSON only. Each route is one method of the Composio client
(`ComposioClient` in `packages/adapters/src/mail.ts`): `POST connect-links`, `accounts/get`, `accounts/delete`,
`tools/list`, `tools/execute`, `triggers/mail`, `triggers/delete`. The logic is `packages/engine/src/composio-relay.ts`.

- **Identity.** An installation registers on its own (`POST instances`, limited per address and in total, as the push
  relay), sending its `PUBLIC_URL` and version, and gets an id, a secret (only its SHA-256 kept) and a webhook secret
  (kept sealed with the relay's key). Every other call carries `Authorization: Bearer <id>.<secret>` and its current
  address (`x-talos-public-url`, kept when it changes). A separate registration from the push relay's: the two
  relays are switched on separately, and one can be cut off without the other.
- **Namespacing.** An installation's Composio user ids are its own (`org_<orgId>` or a person's, checked by shape)
  under its id: `relay_<installationId>_org_<orgId>…` (`relayUserId`). Every account it makes (`connect-links`) and
  every trigger is kept against it (`composio_relay_accounts`, `composio_relay_triggers`), and every call on an
  account or trigger is checked against that list first: another installation's reads as `failed` or is refused, and
  Composio is never asked. Only the toolkits TALOS's catalog offers through Composio, and the two mailboxes, are
  served (`RELAY_TOOLKITS`), and a tool run must be an action of its account's own toolkit.
- **Deleting never revokes at the provider.** Composio's Google and Microsoft apps share one grant across every account
  of the same person in a project, which on TALOS's project means other installations too.
- **Cost controls.** Per installation: 600 requests a minute, 2,000 billed calls (tool runs and mailbox address reads)
  an hour, 60 new connections an hour, and `COMPOSIO_RELAY_CALLS_PER_MONTH` billed calls a calendar month (default
  20,000, counted in one statement that adds one only under the cap). Each installation's use is counted per UTC day
  and toolkit (`composio_relay_usage_days`: runs, failures, connections, forwarded events), next to its totals on its
  row. The operator API lists installations with their use (`GET /composio-relay/installations`) and cuts one off
  (`PUT /composio-relay/installations/{id}/standing`, `blocked`, with `forget` also deleting its Composio accounts).
  A cut-off installation's calls get `403 blocked` and its events are dropped.
- **Events.** Composio's webhook on TALOS's site (`/api/webhooks/composio`) asks `forwardRelayEvent` first: an event
  about another installation's account or trigger is queued (`composio_relay.forward`) and posted to that
  installation's `{PUBLIC_URL}/api/webhooks/composio`, signed with its webhook secret the way Composio signs
  (Standard Webhooks), only to public addresses. The installation's client checks that signature in place of
  Composio's, so new mail for routines and expired accounts work as with a key of its own. An installation whose
  address the relay can't reach just misses them; its routines' mailboxes fall back to nothing new, and expired
  accounts are noticed on the next failed call, as without `COMPOSIO_WEBHOOK_SECRET`.
- Nothing of a call's arguments or answer is stored or logged on the relay.

### 2. The self-hosted side

`createComposioRelayClient` (`packages/adapters/src/composio-relay.ts`) is a `ComposioClient`: the engine, the
connectors, the mailboxes and the webhook route use it exactly as the direct client. `start.ts` picks it at boot when
the server has no `COMPOSIO_API_KEY`, `COMPOSIO_RELAY_URL` isn't `off` (default `https://talos.app/api/composio-relay/v1`)
and the relay isn't this server itself (`composioRelayOn`). It registers lazily, keeps its credentials sealed in
`instance_composio_relay` (`composioRelayCredentials`), registers again once on a 401, and turns each refusal back into
the error the direct client throws (`auth_broken` → `MailAuthError`, `action_failed` → `ComposioActionError`,
`monthly_limit` → `ComposioLimitError`, `blocked` → `ComposioRelayRefusedError`, which `composioFailure` tells the
agent in words that name who acts). Files a tool returns as links are downloaded by the installation itself, never
through the relay. The workspace's own monthly cap (`COMPOSIO_CALLS_PER_MONTH`) and usage counts (ADR 0103) run on
the installation as before. A server with its own key keeps using it directly. The server says at every boot that its
apps go through the relay and how to stop it.

### 3. Privacy

Through the relay, the apps' sign-ins (OAuth tokens) are held in TALOS's Composio project, and each call's arguments
and answer pass through talos.app and Composio. SELF_HOSTING.md says so in its table of what leaves the server, with
how to use a project of one's own (`COMPOSIO_API_KEY`) or turn the relay off (`COMPOSIO_RELAY_URL=off`).

### 4. Where tables live

All of the relay's tables and the installation's one row are created by `EXTRA_COLUMNS`
(`packages/db/src/schema/composio-relay.ts`); none is a tenant's, so none has `org_id`.

### 5. The Doug and the agents know the whole catalog

The catalog is about a hundred apps. Putting it in every prompt would cost every run thousands of tokens for a
question few runs have, so the prompts carry one line ("# How you work" for every agent, "# How you resolve" for the
Doug) that points at a tool, `apps_catalog` (`packages/engine/src/connectors/apps-catalog.ts`, served beside
`request_connection`, a core tool with no scope). With no input it lists what is connected, what connects in one tap
by category, what isn't open to TALOS yet and what is unavailable here; with `app`, that app's description, what it
can do (its Composio actions or our scopes), and exactly what to do now: `request_connection` when it connects here.
An app is said to be unavailable only when it truly is, and then with the exact reason and who acts (`unavailableWhy`:
for Composio's apps, the relay turned off and no key of its own; whoever runs the server, never someone in the app).
`request_connection`, `offer_connect_app` and `find_tools`' missing connectors say the same.

## Not done

- Composio's other triggers (beyond the mailboxes') don't exist in TALOS yet, so nothing else is forwarded.
- The web and phone apps' line for an app that isn't available still names only `COMPOSIO_API_KEY`; it now shows only
  when the relay is off too.
- Per-installation prices: the relay counts calls, connections and events; turning those into money is the operator's
  reading of Composio's bill.
