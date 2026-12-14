# doug-0105: Jev's courtesy week, through TALOS

Status: accepted (2026-12-01) · This instance's own · Builds on ADR 0073 (Jev on a self-hosted server: the owner's
key) and ADR 0074 (the router's chain), and follows the shape of the push relay (ADR 0152), Google sign-in through
TALOS's site (docs/adr/doug-0061-google-relay.md) and the connector relay (docs/adr/doug-0072-connectors-via-talos.md)

## Context

Jev picks which agents answer a message nobody @mentioned, so a group of several agents costs one cheap call per
message instead of waking every agent. A self-hosted server only has it once its owner pays TypeSafe (or OpenRouter)
and pastes a key. Most new installations start without one, so their groups route by a small model, a plan or the
rules, and their owners never see what Jev does for them.

The owner decided that a new installation may use TALOS's own Jev for 7 days, tied to a TALOS account, with a daily
reminder to connect its own key, after which Jev turns off there by itself. The repository is public, so no key can
ship in the code: TALOS's key stays on talos.app, and installations reach Jev through it.

## Decision

### 1. The relay (`JEV_RELAY_SERVE=on`, only on TALOS's site)

`apps/server/src/routes/jev-relay.ts`, mounted at `/api/jev-relay/v1` when the switch is on and the server has a Jev
key of its own (`TYPESAFE_API_KEY` or Settings). Server to server, JSON only. The logic is
`packages/engine/src/jev-relay.ts`.

- **One week per TALOS account.** `jev_relay_trials` keeps one row per account and per confirmed email address
  (both unique, the address lowercased, the row kept after the week and after the account is deleted). Its dates are
  fixed when it starts: `ends_at` is 7 days (`JEV_TRIAL_DAYS`) after the account first consents. The week is counted
  here, never on the installation, so an installation that changes its copy of the code can't stretch it, and a
  reinstall or a new account with the same address gets no second one (`jev_trial_ended`). An address nobody
  confirmed is refused (`email_not_verified`).
- **Consent, then a ticket.** The consent page `/jev-cortesia` (web, signed in) shows the server that asked (its
  origin, from its callback `<origin>/api/app/jev/trial/callback`, http or https) and calls
  `POST /api/app/jev-relay/grant` (`routes/app/jev-relay.ts`), which starts or finds the week and keeps a ticket two
  minutes in `verifications` with the installation's origin and S256 challenge. The browser goes back to the
  installation with the ticket.
- **Credentials.** `POST redeem {ticket, code_verifier, origin}` takes the ticket in one statement (unexpired, that
  origin, that verifier) and gives the week a new secret, of which only the SHA-256 is kept: `<trialId>.<secret>` and
  `endsAt`. Only the last installation that redeemed one calls with it.
- **Calls.** `POST systemone` takes TypeSafe's request as written (a Jev model, `questions`; `jevRelayRequest`) with
  `Authorization: Bearer <trialId>.<secret>`, makes the call with TALOS's own key through `callJev`, and returns
  TypeSafe's answer. 402 `jev_trial_ended` once the week is over, 403 `blocked` when the operator set `blocked_at`,
  429 past 240 calls a minute or 20,000 a day per week, 400 `jev_rejected` for a request TypeSafe refused as
  malformed, 503 `jev_unavailable` when TALOS's own key can't answer. Nothing of a request or an answer is stored or
  logged: only `calls` and `last_seen_at` on the row.

### 2. The installation's side

- `JEV_RELAY_URL` (default `https://talos.app`, `off` hides the offer; never this server itself, `jevRelayOn`).
- The owner (ADR 0073's pinned owner) presses **Usar 7 dias grátis** on Jev's card: `POST /api/app/jev/trial/start`
  keeps a state and a PKCE verifier sealed in an HttpOnly cookie on that browser for 10 minutes and answers the consent
  page's address. TALOS sends the browser back to `GET /api/app/jev/trial/callback`, which checks the state, trades
  the ticket server to server with the verifier, and keeps the credentials sealed in `instance_jev_trial` (one row,
  with the TALOS account's address and the end date), audited in every workspace as `jev.trial_started`.
- The installation's Jev key (`createJevKey`) reads that row beside its own key: a key in the environment or in
  Settings always wins, else the week's credentials while `ends_at` is ahead (`source: "trial"`, `via: "relay"`), sent
  to the relay's `systemone` (`JEV_RELAY_KEY_PREFIX`). After `ends_at` the key has nothing to call with: Jev is off and
  the router's next step decides (ADR 0074), with no call to find out. `DELETE /api/app/jev/trial` forgets the week here.

### 3. Reminders

Every day of the week a line on top of the app tells the owner the days left and leads to Jev's card
(`JevCourtesyBanner`, from `courtesyReminder` in `packages/client/src/lib/jev-courtesy.ts`); hidden, it comes back the
next day. Once the week ended with no key of its own, the line says Jev is off, for 30 days. The card shows the week's
account and days left, then that it ended.

### 4. Privacy

During the week, what Jev reads (the table in SELF_HOSTING.md) passes through talos.app to TypeSafe, on TALOS's
key and bill. The consent page and SELF_HOSTING.md say so. talos.app also learns the TALOS account and the server's
origin of each week.

### 5. Where tables live

`jev_relay_trials` and `instance_jev_trial` are created by `EXTRA_COLUMNS` (`packages/db/src/schema/jev-relay.ts`);
neither is a tenant's, so neither has `org_id`.

## Not done

- The operator API doesn't list weeks or cut one off yet: `blocked_at` is set by hand.
- The phone app has no Jev card, so it neither starts the week nor shows the reminder.
- Jev's month on the card counts the week's calls at TypeSafe's price, although TALOS pays them.
