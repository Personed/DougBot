# doug-0061: Google sign-in through TALOS's site

Status: accepted (2026-11-23) · This instance's own · Builds on ADR 0006 (sign-in and tenancy), ADR 0060 §6 (the
owner's link), ADR 0068 and 0078 (who may sign up) and the push relay (ADR 0152), whose shape it follows

## Context

"Continue with Google" needs a Google OAuth client: a project in Google Cloud, a consent screen, a client id and
secret, and the server's address among its redirect URIs. Almost nobody who installs TALOS on their own server does
that, so self-hosted servers show only the email form, and people who sign in with Google everywhere else stop there.

TALOS's own site (talos.app) already has a Google client. Handing that client's secret to every server is not an
option: anyone with a server would hold it.

## Decision

**TALOS's site relays Google sign-in for other servers; only it talks to Google.** A server with no Google client of
its own sends the person to the relay, the relay signs them in with Google, and the server learns who signed in through
a one-time ticket it trades server to server. The Google client's secret never leaves TALOS's site.

### The relay (`GOOGLE_RELAY_SERVE=on`, only on TALOS's site)

`apps/server/src/routes/google-relay.ts`, mounted at `/api/google-relay` when the switch is on and the server has
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. The Google client lists `https://talos.app/api/google-relay/callback`
among its redirect URIs.

1. `GET start?return&state&code_challenge` takes only `return = https://<server>/api/auth/google-relay/callback`
   exactly: https, that path, no user or password, no query, no fragment. `state` is the server's, opaque;
   `code_challenge` an S256 challenge (`plain` is refused). It keeps a pending sign-in for 10 minutes (the server's
   origin, its state and challenge, the relay's own PKCE verifier and nonce) and sends the browser to Google with its
   own state, `openid email profile`, PKCE and the nonce.
2. `GET callback?code&state` takes the pending sign-in once, trades the code at Google and checks the ID token with
   Better Auth's Google provider (Google's keys, issuer, audience, age), then again here: audience is our client id,
   the issuer is Google, unexpired, the nonce is this sign-in's, and `email_verified` is true. It keeps a ticket (32
   random bytes, only their SHA-256 stored) for 2 minutes with the address, name, picture, Google's subject, the
   server's origin and challenge, and sends the browser to `return?ticket&state`. A refusal goes back to the server as
   `return?error&state`, never with a ticket.
3. `POST redeem {ticket, code_verifier, origin}` (or the `Origin` header when the body names none) answers
   `{sub, email, emailVerified, name, image}` only when one `DELETE … RETURNING` finds the ticket unexpired, for that
   origin, and S256(`code_verifier`) equal to the challenge the server sent at the start. Used, it is gone; a wrong
   origin or verifier leaves it to expire.

`start` and `redeem` are limited per address. Both kinds of row live in Better Auth's `verifications` table (no new
table: they are short-lived values with an expiry, which is what it holds) and a `start` deletes every relay row past
its time. Nothing logs an address, a ticket or a token.

The `Origin` a server sends can be forged by anyone calling from a server, so it is not what keeps a ticket safe. PKCE
is: the verifier never leaves the server that started the sign-in (sealed in the person's own cookie), so a ticket
read off a browser's history, a log or a `Referer` can't be traded by anyone else.

### A server signing in through it (`GOOGLE_RELAY_URL`, default `https://talos.app`)

`apps/server/src/google-relay-sign-in.ts`, a Better Auth plugin. It is on when the server has no Google client of its
own, `GOOGLE_RELAY_URL` isn't `off`, and `PUBLIC_URL` is https (the relay sends people back only to https).

1. `GET /api/auth/google-relay/start?redirect=<app path>` makes a state and a PKCE verifier and keeps both, with the
   page to land on and an early-access token (ADR 0078) when there is one, in a cookie sealed with AES-GCM under a key
   derived from `AGENTES_SECRET` (`google-relay`): HttpOnly, `SameSite=Lax`, Secure on https, 10 minutes, only on
   `/api/auth/google-relay`. Then the browser goes to the relay's `start`.
2. `GET /api/auth/google-relay/callback?ticket&state` spends that cookie whatever happens, checks its state, trades the
   ticket (10 s timeout) and refuses an address the answer doesn't say is confirmed. Then it goes through Better Auth's
   own `handleOAuthUserInfo`, the step a Google sign-in with the server's own client takes after Google: the same
   account lookup and linking rules (an account whose own address isn't confirmed isn't joined:
   `account_not_linked`), and a new account only through the same database hook, so the sign-up rules are the ones a
   Google sign-up has there today. An invite-only server refuses a new address with `SIGNUP_CLOSED`; a server that
   waits for its owner's link (`OWNER_CLAIM_SHA256` or `OWNER_KEY_SHA256`, no account yet) refuses with
   `OWNER_CLAIM_REQUIRED`, which the sign-in page now explains by pointing to the owner link. Every refusal lands on
   `/login?error=`.

Accounts are recorded as `google` with Google's subject, as Google's own sign-in records them. Google's subject is the
same for every client, so a server that later gets its own Google client keeps all of them.

The apps learn it from `GET /api/app/auth-config`'s `googleRelay`. `socialProviders.google` keeps meaning the server's
own Google client, because the phone app and the Mac app read it as Better Auth's Google flow, which a relay server
doesn't have. The web's "Continue with Google" (`SocialButtons.tsx`) shows with either and, through the relay, goes to
`/api/auth/google-relay/start`.

## Privacy

TALOS's site learns which Google account (address, name, picture, Google's subject) signs in to which server
address, at the moment it happens. It keeps that only as the pending sign-in (10 minutes at most) and the ticket (2
minutes at most, deleted when traded), and logs none of it. Google sees TALOS's site as the app being signed in to.

A server turns it off with `GOOGLE_RELAY_URL=off`, or by setting `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` of its
own, which always take its place. A server can also point `GOOGLE_RELAY_URL` at another relay it trusts.

## Consequences

- A self-hosted server on https gets "Continue with Google" on the web with no setup.
- A server that signs in through the relay trusts TALOS's site to say who signed in, as it would trust Google: a
  relay that lied could sign anyone in. That is why the relay is a switch on the server, and its own client removes it.
- TALOS's site is one more thing the sign-in depends on. When it doesn't answer, the person sees the sign-in page's
  server error and can still sign in by email.
- The Google client on TALOS's site needs `https://talos.app/api/google-relay/callback` among its redirect URIs,
  added by its owner in Google Cloud.

## Follow-ups

- The Mac app's window signs in through the browser with Better Auth's Google flow (ADR 0036) and the phone app through
  its own Google flow (ADR 0035). Both are left as they are: neither shows Google through the relay yet.

## Addendum 2026-12-07: Google on every server, in every app

Google sign-in is offered on every server, TALOS Cloud or one's own, in the site, the Mac app and the phone app.
This closes the follow-up above.

- **The phone app.** On a server with no Google client of its own, "Continue with Google" opens the system browser at
  the server's `/api/auth/google-relay/start`, with the app's challenge (`challenge`) and a link back into the app as
  `redirect`. The start keeps both sealed with the rest of its state. A link into the app is taken only together with
  a challenge, and a web address is never taken with one. The callback signs in as it always did but leaves no session
  in that browser. It goes back to the app with a one-time code (`phone_code`), which the app trades at
  `/api/auth/phone/redeem` with its verifier, sent in the body. A refusal goes back the same way, as its code, so the
  app says why. These are the phone's own rules for its provider sign-ins (ADR 0035, `issuePhoneCode` in
  `phone-browser-sign-in.ts`). In the app: `signInWithGoogleRelay` (`apps/mobile/src/lib/auth.ts`) and
  `googleThroughRelay` / `providersOf` (`src/ui/auth/providers-on.ts`).
- **The Mac app.** Its window offers Google too and signs in through the browser as for any provider. The browser's
  page (`DesktopSignInPage`) goes through the relay and comes back to itself, then hands the session over as before.
  The window itself never opens Google's page.
- **Unchanged.** The sign-up rules, the confirmed-address check and the accounts recorded as `google`. A sign-in
  started from the phone or the Mac app is the same sign-in as one started on the site.
