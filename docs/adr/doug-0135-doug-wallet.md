# doug-0135: Doug Wallet, one prepaid wallet for every AI that isn't an agent's brain

Status: accepted (2026-12-04) · This instance's own · Builds on doug-0011 (media paid in credits), doug-0036 (the house
voice), doug-0047 (the house AI), doug-0075 (the fixed IP), ADR 0073 and doug-0105 (Jev's key and its courtesy week),
and follows the shape of the connector relay (docs/adr/doug-0072-connectors-via-talos.md) and the push relay (ADR 0152)

## Context

A workspace plugs in its agents' brains: Claude, ChatGPT/Codex, Gemini and the other model providers, by plan or by key.
Around the brain there is a dozen smaller paid services: the voice of calls (GPT-Live, the house voice), Jev (who
answers, the judge, reading a screen), speech to text, web search, page reading, places, the reserve AI, the navigator
of `web_task`, images and videos. Each one used to ask for a key of its own (an OpenAI key for GPT-Live, a TypeSafe key
for Jev, a speech key, a Brave key, a Firecrawl key…) or existed only on TALOS's own servers, where the house keys
and the credit wallet are (`ZIM_MEDIA_URL`, `ZIM_MEDIA_SECRET`). A self-hosted server had none of the house services
and most owners never pasted the other keys, so most of the product stayed dark there.

The owner's decision: people plug in only the brains. Everything else is bought from TALOS by default, from one
prepaid wallet in credits (provider cost plus a 15% margin), topped up through the Mercado Pago checkout, and it works
the same on a self-hosted server.

## Decision

### 1. The rule

For every paid service that isn't an agent's brain, one order:

1. **A key of one's own**, where the service takes one (an environment variable, or a key saved in Settings). It always
   wins, and nothing of that service then touches the wallet.
2. **What the server's operator already pays**, only on a server that holds the house keys: the platform-billed calls
   under a workspace's platform cap (ADR 0079 §5) stay as they were.
3. **Doug Wallet**: the house key answers and the workspace pays in credits.
4. **The free way or nothing**, as before the wallet (DuckDuckGo for a search, the small model for a judgment, no
   calls without a voice).

A wallet with no credits changes nothing: the server behaves as it did before. Brains are never paid by the wallet,
except the reserve AI of doug-0047, which stays what it was.

### 2. Two ways to reach the wallet

- **`direct`**: the server has the wallet service's address and secret (`ZIM_MEDIA_URL`, `ZIM_MEDIA_SECRET`) and the
  house keys in its environment. TALOS's own site.
- **`relay`**: every other server, unless `WALLET_RELAY_URL=off`. It reaches the wallet and the house keys through
  TALOS's wallet relay (`WALLET_RELAY_URL`, default `https://talos.app/api/wallet-relay/v1`, never this server
  itself). Nothing to set up: no account, no key.
- **`off`**: neither. No wallet, as before.

One function says which (`walletModeOf(config)`), and one object carries it into the engine (`DougWallet`, §7).

### 3. Prices: cost plus 15%

- A credit is US$ 0.001 of price (1,000 credits = US$ 1), as in the media catalog.
- Services with a list price keep it, set in the wallet service: media (its catalog), the fixed IP (a month), the
  house voice (`qwen-live`, by the minute), phone calls on the house voice (`qwen`), the reserve AI (`deepseek-flash`,
  by the token).
- Every other service is charged **what the provider charged plus the margin**: the caller reports the call's cost in
  nano-USD and the wallet service turns it into credits, `cost × creditsPerUsd × (1 + margin)`, with
  `creditsPerUsd = 1000` and `margin = 15%` unless its environment says otherwise (`USAGE_CREDITS_PER_USD`,
  `USAGE_MARGIN_BPS`). Fractions of a credit stay in the wallet and enter the next charge, so a thousand tiny calls
  cost what they sum to, never a credit each.
- This server knows provider costs (the constants it already records usage with) and never the margin. For a price on
  a screen it reads `catalog().usage` (`{ creditsPerUsd, marginBps }`).
- Only a trusted caller reports a cost: a `direct` server or the relay. A `relay` server never charges anything; the
  relay meters what it serves.

### 4. The wallet service (Zim Mídia) gets a generic meter

Besides what it has (catalog, quote, balance, references, generations, top-ups, `calls`, `ai`, `proxy`):

- `POST /v1/wallets/:org/usage` `{ idempotencyKey, service, costNanoUsd, calls?, note? }` → `{ credits, unpaid,
  balance, repeated }`. `service` is a short id (`^[a-z0-9][a-z0-9._-]{0,39}$`). The same key charges once. The balance
  never goes below zero (`unpaid` is what was left). `calls` (default 1) is how many provider calls the charge sums.
- `GET /v1/wallets/:org/usage?since=<ISO>` → `{ since, credits, services: [{ service, credits, calls }] }`: what the
  wallet paid since then (default: the UTC month's start), by service, list-priced ones included under fixed ids
  (`media`: reserves minus releases, `house-voice`: `qwen-live` calls, `phone`: `qwen` calls, `house-ai`, `fixed-ip`).
- `GET /v1/catalog` adds `usage: { creditsPerUsd, marginBps }`.
- A ledger row of kind `usage` carries its `service`.
- Top-ups stay Mercado Pago Checkout Pro with fixed packs; the item reads as TALOS credits, no longer media only.

### 5. TALOS's wallet relay (`WALLET_RELAY_SERVE=on`, only on a `direct` server)

`apps/server/src/routes/wallet-relay/`, mounted at `/api/wallet-relay/v1`. Server to server, no session or CSRF. The
logic is `packages/engine/src/wallet/relay.ts`.

- **Identity**, as the connector relay's. `POST instances { publicUrl, version }` registers an installation on its own
  (limited per address and in total; a refusal carries `retry-after`, which the client honours before it asks again)
  and answers `{ id, secret, known }`; only the secret's SHA-256 is kept (`wallet_relay_installations`). Every other
  call carries `Authorization: Bearer <id>.<secret>`, `x-talos-public-url` (kept when it changes) and, where a
  workspace pays, `x-talos-org: <its uuid>`. 401 `unauthorized`, 403 `blocked` (the operator set `blocked_at`). A
  separate registration from the other relays', so one can be cut off without the others. The first authenticated call
  sets `used_at`; a registration never used is deleted a day after it was made (`forgetUnusedWalletRelayRegistrations`,
  an hourly tick of the relay's workers), so registrations anyone can make never pile up; a used one stays, since its
  workspaces' wallets hang on its id.
- **An identity is never replaced by accident.** Every credit a workspace bought hangs on its installation's id (the
  wallet's key is built from it, below), so a new id would strand them all. The installation registers only while no
  identity is stored: two replicas registering at first boot store one row (`insert … on conflict do nothing`, then
  each reads the row back and uses it; the loser's registration at the relay is an empty orphan). A 401 is never a
  reason to register again: the client logs that the relay refused its identity and that the workspaces' credits are
  tied to it, reads as unavailable, and tries the same identity again a minute later. A stored identity it can't use is
  an error, logged the same way, never "none": a row for another relay (the address compared in a normal form,
  `walletRelayUrlForm`: scheme and host in lower case, no default port, no trailing slash, so `…/v1/` and `…/v1` are
  one relay; a truly different relay address is an owner's decision, below) or a secret sealed with a key this server
  doesn't have.
- **A restore from before the first registration.** A server restored from a backup older than its first
  registration has no identity stored, so it registers a new one, and its workspaces' earlier credits stay under the
  old one. That is never refused (servers that share a made-up or local address would all be locked out); instead the
  relay says so: `known: true` in the registration's answer, and in `GET services` while it holds, when an `https`
  address already has an installation that was used and registered earlier (`usedEarlierAt`; an identity the operator
  attached again is the older one, so it is never told about the newer one). The installation logs, at registration and
  at every boot while it is so, that its workspaces' earlier credits are under another identity and that the operator's
  re-attach below gets them back. `known` tells whoever registers with an address that it was used at the relay before;
  an address is public, and nothing else of that installation is said.
- **Attaching an installation to its identity again.** When an installation lost its stored identity, or the relay
  refuses it, TALOS's operator gives the existing installation row a new secret (`reattachWalletRelay`, run on
  TALOS's site as `main.ts wallet-relay-reattach <installation id> <its registered address>`), and the owner stores it
  on the installation with `main.ts wallet-relay-attach <id>.<secret>` (sealed in place of whatever was stored, with
  the key wrappers the server builds at start, a module's included: `installationKeyWrappers`). The same command is how
  an owner moves a server to another relay address on purpose. No operator API route does this. The id alone is never
  enough: the command refuses unless the registered address is given too and matches (in the same normal form), so a
  mistyped or guessed id re-attaches nothing; it prints, before the secret, what the operator must have checked and the
  facts to check against (the registered address, when it registered, was first used and last seen, how many of its
  wallets were charged), then `<id>.<secret>` once, keeping only its hash; the old secret stops working. An address is
  public, so it proves nothing of who asks. **What proves ownership** is the Mercado Pago payment id of a top-up of one
  of that installation's workspaces' wallets: only the payer has it, and the wallet service confirms it belongs to one
  of those wallets. With no top-up there are no paid credits to get back, and the installation simply registers anew.
- **What an owner backs up.** For the credits to survive a restore: the `instance_wallet_relay` row and the key that
  seals it (`AGENTES_SECRET`, or the key wrapper a module gives). Without them, only the operator's re-attach above
  reaches the old wallets again.
- **Namespacing.** An installation's workspace has its own wallet at the wallet service, under a key only the relay
  builds: `r_<installation id>_<org id>`, both as 22 characters of base64url (`relayWalletKey`). An installation can
  never name another's wallet, nor one of TALOS's own workspaces (their key is the workspace's uuid).
- **`GET services`**: what this relay serves now and the hints a screen needs: `{ pricing: { creditsPerUsd, marginBps },
  services: [{ id, costNanoUsd?, unit? }] }` (§8). Cached five minutes by the installation. Each service's hints come
  with the service; until then an entry is its id alone.
- **The wallet itself, passed through.** `ANY wallet/v1/…` forwards an allowlist of the wallet service's own routes
  with the workspace's key in place of its id: `GET catalog`, `POST quote`, `GET wallets/:org/balance`,
  `GET wallets/:org/usage`, `POST wallets/:org/refs` (only with at least a credit in the wallet),
  `POST|GET wallets/:org/generations…` (the file included), `POST|GET wallets/:org/topups…`,
  `GET|PUT|DELETE wallets/:org/proxy`, `POST wallets/:org/proxy/replace`. Never `calls`, `ai` or `POST usage`
  (403 `relay_charges`): charging is the relay's own. Status codes and bodies come back as the wallet service gave them.
  The allowlist is one pure function, `relayPassthrough(method, path, installationId)`: a workspace that isn't a uuid is
  400 `invalid_org` (so a relayed key, another installation's or one of the relay's own, can never be named), any
  other route 404 `not_found`, a reference upload with an empty wallet 402 `no_credit` (with `balance`), and a top-up
  whose `returnUrl` isn't on the installation's own address 400 `return_url`.
- **A write that spends reserves like any metered call.** The wallet service knows nothing of the relay's holds, so a
  generation (`POST wallets/:org/generations`) or turning the fixed IP on (`PUT wallets/:org/proxy`, which charges its
  first month when it was off) could otherwise take credits the relay holds for a call that is running. The relay
  prices each one itself, never from a price the installation sends: a generation by the wallet service's own
  `POST quote` of the same request, the fixed IP at its month's price (`monthlyCredits` in the wallet's own fixed IP
  status) whatever state that status says it is in: priced at nothing while it read "on", a `DELETE` the installation
  lands between that read and the forwarded `PUT` would let the `PUT` spend a month nothing held. So a wallet that can't
  cover a month is refused even when its IP is on already; when it was on, the wallet service charges nothing, and the
  balance read after the write (below) counts nothing for the hold. It holds that price under the
  wallet's lock (`charges.hold`, §6): 402 `no_credit` with `needed` and what the wallet can still spend as `balance`
  when it can't, 503 `media_unavailable` when the balance can't be read. A quote the wallet service refuses is its
  refusal, passed on; one it can't give is 503, never a free pass. Then it forwards. A refusal of the write (a 4xx)
  releases the hold at once. A write that went through, or that the wallet service didn't answer (it may have spent),
  marks the hold *taken* (`takeHold`, `wallet_relay_holds.taken_at`): from then it counts only against balances read
  before it was taken, by this process or another, and it lasts as long as such a balance can still stand in (ten
  minutes, §6), so the stand-in for an outage is never the balance from before the debit without it. The balance after
  the write (a generation's answer carries it; otherwise the relay reads it at once) is noted as holding it. Swapping
  the IP (`POST proxy/replace`), turning it off, top-ups and reference uploads spend nothing and hold nothing. The
  fixed IP's monthly renewal is the wallet service's own and goes through no route of the relay (see Not done). That address is the one it registered
  with, moved only by its own authenticated calls (`x-talos-public-url`): the check keeps a buyer's checkout from
  coming back to a mistyped address, and protects nothing from the installation itself, which may name any address it
  likes for its own buyers.
- **Metered services** (§8). Each one: the wallet must be able to pay beyond what is owed and held against it (402
  `no_credit`, with what it can still spend as `balance`), the relay calls the provider with the house key, works out
  what the call cost and charges the workspace's wallet, then answers what the provider answered. 404 `service_off` for
  a service this relay has no key for, 429 past a limit, 503 `<service>_unavailable` when the house key can't answer
  (never the installation's fault: it reads as an outage and the next step decides).
- **A wallet service that doesn't answer.** At the relay a balance that can't be read is never credit. The last balance
  the wallet service gave for that wallet within ten minutes stands in (with everything owed and held taken off it, as
  always), so a blip doesn't stop a workspace that was just served; with none, the call is refused as that service's
  outage, 503 `<service>_unavailable` (`media_unavailable` for a reference upload through the passthrough), the same
  for every service, and nothing is served to a wallet the relay never read. A `direct` server's own workspaces keep
  what they did before: `ready` says `unavailable` when their balance can't be read, and the reserve AI's own gate
  (doug-0047) still reads a wallet that doesn't answer as not known to be empty, since its calls are charged at once and
  retried by their key.
- **Limits.** Per installation: 1,200 requests a minute, registrations as the connector relay's. Each service adds its
  own where a call is expensive.
- **Nothing of a call is kept.** No request or answer is stored or logged at the relay: only what it cost, per wallet
  and service, and the installation's last-seen time.
- Tables (`packages/db/src/schema/wallet.ts`, created by `EXTRA_COLUMNS`, none a tenant's): `wallet_relay_installations`
  on the relay, `instance_wallet_relay` (one row, the credentials sealed) on the installation, `wallet_charges` (§6),
  and on the relay `wallet_relay_sessions` (§8.2) and `wallet_relay_holds` (§6).

### 6. Charges never get lost and never slow a call

A metered call is charged beside the answer, never before it. `WalletCharges.charge({ wallet, service, costNanoUsd,
key })` writes one `wallet_charges` row (the call's own key, unique, so a retry never charges twice) and returns. The
workers' `walletCharges` tick sums the rows not yet sent per wallet and service into one `POST …/usage` (its
idempotency key is the batch's id, written on its rows first), so a thousand Jev calls are one request and one ledger
line. A batch the wallet service didn't take is sent again with the same key, unless it refused it for good (a 4xx
other than 404, 408 or 429): that batch is parked (`failed_at`), logged, never sent again and not counted as owed.
Sessions billed by time (voice) charge once when they end, by their own id.

- **What a wallet can still spend** (`WalletCharges.available`) is its balance (read at most every 15 seconds, set at
  once by every charge's answer, and read again after a passthrough write) less what is owed or held against it: the
  unsent rows' estimate, the holds of the calls running (`wallet_relay_holds`), the voice sessions not yet charged
  (`wallet_relay_sessions.held_credits`), and every charge taken after that balance was read. `canPay(wallet,
  credits)` is whether `available` covers them; a balance that can't be read can't pay (§5).
- **A balance and what is owed are read as of the same moment.** The moment a balance is of is when the request that
  answered it was sent, and a charge taken after it (a `wallet_charges` batch sent, a reserve AI charge or a house
  voice session charged, a passthrough write's hold taken; a GPT-Live session is charged through a `wallet_charges`
  row) counts against it until a balance read after it replaces it, whichever process took it. Without that, a process
  that didn't take a charge would go on believing the balance from before it for up to 15 seconds, while the charge no
  longer counts as owed. The rows' times come from their processes' clocks: a charge stamped up to five seconds before
  a balance was asked for still counts against it, which errs towards counting a charge twice until the next read,
  never towards not counting it. A balance a charge's own answer gave is noted with the ids of the charges it is known
  to hold (that batch, that reserve AI call, that write), which are then not counted twice.
- **Nothing is served that wasn't reserved first.** Calls at once never spend the same credits: every metered call
  reserves what it may cost under a lock per wallet (`reserve`, a transaction-scoped advisory lock, so across
  processes and replicas), and the next one is decided against what is left. A voice session holds its `maxSeconds` at
  its price from before it starts until its charge is taken (its seconds once it ended). An AI call holds its most
  (its prompt and its `max_tokens` at the price) until its charge is written, then its row counts instead. A recording
  holds the most it can cost (its measured length on the dearest engine that may answer) from before any engine hears
  it. A Jev call holds the most its request can cost (§8.4). A voice note, a web search, a page read, a map and a
  place search each hold their price, known before the provider is asked; a crawl holds every page it may read, and
  only the pages still to read as the relay charges the ones read (§8.7). A media generation and the fixed IP's first
  month are held at the wallet service's own price before the passthrough forwards them (§5). Each hold is let go once
  its charge is written, or when there was nothing to charge. Holds expire on their own, so a crash never holds
  credits for good.
- **A charge nobody will take holds nothing.** A reserve AI charge the wallet service didn't take keeps its hold, at
  what it cost, until it is taken, and lets it go in the same statement that parks it when the wallet service refuses
  it for good (`settleRelayHouseAiCharges`), or at once when its row couldn't even be written. A voice session whose
  charge the wallet service refused for good (a 4xx other than 404, 408 or 429) is parked like a batch: `failed_at` on
  its row, logged, never tried again, and its `held_credits` set to 0. A paying workspace's credits are never locked
  by a charge nobody will take.
- **The same reservation holds on TALOS's own site.** A wallet-paid voice session there (the house voice, GPT-Live)
  holds its limit at its price under the same lock, by its own id in `wallet_relay_holds`, sized against `available`,
  and let go when its charge is written (`walletSeconds` in `live-voice.ts`), so several calls at once on one
  workspace never each get the whole balance. A phone call paid in credits (docs/adr/doug-0035-phone-calls.md) does
  the same by the call's id (`placePhoneCall`), an hour at most (`PHONE_PAID_MAX_SECONDS`) so that a large balance
  isn't all held for one call; its hold is let go when the call doesn't go out or nothing is charged, and taken with
  its charge when it ends.

How short a wallet can end (`unpaid`): voice never past its hold (a session is billed at most the `maxSeconds` it
held, here and at the relay); a recording, a voice note, a web call and a Jev call never (each is billed at most what
it held); an AI call never (its hold counts a token for every byte of its request, which no tokenizer exceeds, capped
at the model's context window, past which the provider refuses the prompt, plus its `max_tokens`); a media generation
or the fixed IP's first month never (held at the wallet service's own price before it is forwarded). What is left:
the pages of a crawl whose starter never asked for them when the relay restarted in the middle of it (at most the
crawl's 15, §8.7), and what the wallet service charges on its own, through no route of the relay (the fixed IP's
monthly renewal can take credits the relay holds for a call that is running: "Not done", below).

### 7. What the engine sees

- `ZimMedia` (`packages/adapters/src/zim-media.ts`) is the wallet on both kinds of server: `createZimMedia` signs its
  calls (`direct`), `createZimMediaOver(transport)` sends the same calls through the relay's passthrough (`relay`), so
  the Mídia page, `generate_image` and `generate_video`, top-ups and the fixed IP run unchanged on a self-hosted
  server. It says its `mode`, and on a `relay` server whether the relay answers (`available()`), which is what the
  apps' `zimMedia` flag follows: a relay that isn't there shows nothing new. It also says whether this server ever
  reached its relay (`known()`, the client's `registered()`: it has an identity there, stored in an earlier life
  included), which is what the apps' `wallet` follows (`GET /api/app/auth-config`): a server that never did, such as
  a new installation while TALOS's relay is off, is told of no wallet at all (no balance on the rail, no page, no
  "buy credits", no fixed IP card), rather than shown one that never answers, and the Mídia page opened by a link says
  it isn't set up there (`media.off`); a server that did keeps its page, which says so itself when the relay is away.
  New methods: `chargeUsage` (direct only), `usage`.
- `WalletRelayClient` (`packages/adapters/src/wallet-relay.ts`): the installation's side. It registers lazily, only
  while no identity is stored, keeps its credentials sealed in `instance_wallet_relay` (`walletRelayCredentials`), and
  gives `request(path, { org, … })`, `socket(path, { org, query })` for a WebSocket and `services()`. A 401 or an
  identity it can't use is reported, never registered over (§5).
- **A relay that never answered isn't there.** `available()` is false until the relay has answered once, asked behind
  the scenes at boot and whenever it is false (once at a time, never in a request's way). An answer in the relay's own
  shape is the relay being there whatever its status (a service's 503 included); no answer, a proxy's non-JSON 5xx, a
  failed registration or a refused identity is the relay away, remembered a minute (`WALLET_RELAY_AWAY_MS`): requests
  and `services()` refuse at once until it passes, so nothing waits on an absent relay more than once a minute.
- `DougWallet` (`packages/engine/src/wallet/`): `mode`, `media`, `relay` (relay servers), `charges` (direct servers),
  `balance(orgId)` (cached 15 seconds), `forget(orgId)` (after a switch changed),
  and one question every feature asks before using a house service: `ready(orgId, service)` (on a `relay` server it
  asks `available()` first, from memory) → `ready`, `off` (the
  workspace switched it off), `empty` (no credits), `unserved` (this server or its relay doesn't offer it) or
  `unavailable` (the wallet didn't answer). A feature then goes one of two ways: on a `direct` server it calls the
  provider with the house key and charges (`charges.charge`); on a `relay` server it calls the relay.
- On a `relay` server the house AI and the house voice go through the relay (§8.2, §8.5): they need the house keys,
  which only the relay holds, and the server's `ZimMedia` refuses their charges (403 `relay_charges`) without a
  request, so the relay charges what it served and the installation charges nothing.
- Usage rows of a wallet-paid call are `billed_to` `wallet` (never `platform`: the platform cap doesn't count them).
  Every sum says on purpose whether they belong: a workspace's own spend on a screen counts them (`WORKSPACE_SPEND`,
  `org` and `wallet`: the Usage page's totals, a widget's cost, a stretch's spend against an agent's budget), the
  platform cap never does (`platform` alone), and Jev's month on the owner's card leaves them out (`jevMonth`).
- A server says at every boot that the wallet's services go through TALOS's relay and how to stop it.

### 8. The services

`WALLET_SERVICES` (`packages/engine/src/wallet/services.ts`) lists them. A service is *served* on a `direct` server
when its house key is set, and on a `relay` server when the relay lists it.

| id | What it is | House key | Charged | A key of one's own that wins | At the relay |
| --- | --- | --- | --- | --- | --- |
| `media` | images and videos (doug-0011) | the wallet service's | its catalog | none | passthrough |
| `fixed-ip` | the fixed Brazilian IP (doug-0075) | the wallet service's | by the month | none | passthrough |
| `house-voice` | calls, Ouvir and samples on the house voice (doug-0036) | `EMPIRIO_API_KEY` | `qwen-live`, by the minute | none: it is the engine a workspace picks | `GET voice/house` (a socket) |
| `gpt-live` | the same on GPT-Live | `LIVE_VOICE_OPENAI_KEY` | its seconds, cost + margin | the workspace's GPT-Live key, the owner's OpenAI speech key | `POST voice/gpt-live/sessions`, `GET voice/gpt-live/sessions/:id/attach` (a socket) |
| `jev` | who answers, the judge, reading a screen | the server's Jev key | Jev's tokens, cost + margin | `TYPESAFE_API_KEY` or the saved key; the courtesy week | `POST jev/systemone` |
| `house-ai` | the reserve AI (doug-0047) | `HOUSE_AI_DEEPSEEK_KEY` | `deepseek-flash`, by the token | none | `POST ai/house/…` |
| `navigator` | `web_task`'s planner | `NAVIGATOR_OPENROUTER_KEY` | what OpenRouter charged + margin | the workspace's OpenRouter key | `POST ai/navigator/…` |
| `speech` | speech to text: voice messages, dictation, audio and video files, meetings, WhatsApp | the server's speech engines | the engine's price per hour + margin | the environment's engines, the owner's saved speech key | `POST speech/transcribe` |
| `tts` | the WhatsApp agent's voice notes | `ELEVENLABS_API_KEY` | by the character, cost + margin | the environment's key | `POST speech/speak` |
| `web-search` | `web_search` and `image_search` on Brave | `BRAVE_SEARCH_API_KEY` | by the query, cost + margin | a Brave key or SearXNG of one's own | `POST web/search` |
| `web-scrape` | pages a plain read can't open, `web_map`, `web_crawl` on Firecrawl | `FIRECRAWL_API_KEY` | by the page, cost + margin | Firecrawl Local, a Firecrawl key or server of one's own | `POST web/scrape`, `web/map`, `web/crawl`, `GET web/crawl/:id` |
| `places` | `place_search` on Google Places | `GOOGLE_PLACES_API_KEY` | by the query, cost + margin | a key of one's own | `POST places/search` |

Each service's own rules:

#### 8.1 Media and the fixed IP

Nothing new on a `direct` server. On a `relay` server they come through the passthrough, with the installation's
`PUBLIC_URL` as the checkout's return address.

#### 8.2 The house voice

**Off at the relay until a long call was measured.** The relay serves the house voice to other installations only with
`WALLET_RELAY_HOUSE_VOICE=on` (default `off`; `relayHouseVoiceKey`), a setting of the relay's own apart from what the
server offers its own workspaces (their house voice depends on `EMPIRIO_API_KEY` alone, as before). Off, it isn't in
`GET services` and `GET voice/house` answers 404 `service_off`, as for a service this relay has no key for, so an
installation's workspaces don't see it. The reason: the meter below bills the larger of a call's time and its cost
plus the margin, and the cost of a long meeting was only ever reckoned from the provider's price list. On the
reckoning the third review made (a meeting's instructions and the whole conversation read on every answer), an
ordinary hour-long meeting would reach its hold in cost after about 16 minutes and be ended there, billed several
times the list price; doug-0036's one measured call (11 minutes, 16 turns, US$ 0.051) costs well under it. Nobody knows
which holds for long calls until one is measured at the provider, and the price is the owner's to set. **Turning it on
means, for a customer**: a call on the house voice is billed at least the list price by its time (20 credits a minute),
more when its cost at the provider plus the margin is more, and it is ended when what it owes reaches what its wallet
holds for it. The provider reports no cached input apart (doug-0036: each answer bills the conversation again, with no
cache), so every input token is priced as fresh.

On a `relay` server the session's socket to the model opens at the relay (`LiveVoiceDeps.house.open`), which opens the
model's with the house key. It passes the model's frames as they are, and the installation's only in the shapes and at
the pace TALOS's own `houseSession` sends them; anything else ends the session. It bills at least as TALOS's own
site does (`openHouseRelay`): the time the session ran, never the installation's own count. Since the provider bills
by token, the context it reads on every answer included, while the wallet bills the minute, it also adds up what each
answer cost the house (the usage in the model's `response.done`, priced as `houseVoiceCost` prices it) and bills the
session the larger of its time and the seconds that cost plus the margin is worth at the minute's price: one number of
seconds, so an installation that fills the model's context or loops short answers pays what it was served. It closes
the session at what the wallet pays for (whichever count reaches it), and charges once at the end at the `qwen-live`
price, by the session's key. The installation reads what was charged and records it as it did.

How it runs: the installation dials `GET voice/house?key=<its session id>&maxSeconds=<the kind's limit>` with its
bearer and `x-talos-org`; the relay refuses before upgrading (402 `no_credit` without a minute, 409 `key_used` for a
key seen before, 429 past 16 open sessions per wallet) and writes a `wallet_relay_sessions` row (the wallet, the key,
the service, its limit, what it holds, its seconds as they grow, what was charged). The session gets what the wallet can
spend beyond every other open session's hold (§6): sixteen sessions on a one-minute wallet share that minute.

What passes to the model (`houseFrame`): `input_audio_buffer.append` (base64 audio only), `session.update` with only
the fields `houseSessionUpdate` sets (the realtime type, instructions up to `HOUSE_INSTRUCTIONS_MAX_CHARS`, the PCM
format at the voice's rate both ways, a voice, the languages, the one delegation tool and `tool_choice: auto`: never a
text output, another model or other tools), `conversation.item.create` with a system or user line of text or a
delegated work's `function_call_output` (4,000 characters at most), and `response.create` with nothing in it. The
instructions' bound is what `houseSession` can send: its base cut at 48,000 characters (the largest TALOS builds, a
meeting's with every field at its own cut, is about 41,000), the delegation line and at most 6,000 characters added
during a call, about 54,300 in all. And at its pace (`RELAY_VOICE_LIMITS`): at most 40 lines at once, 40 a minute and
3,000 a session; 6 answers asked at once and 20 a minute; 10 settings at once and 10 a minute. Past any of them the
session ends, billed what it ran. The installation also says
`relay.input_audio.mute` and `relay.input_audio.unmute` (a call's microphone; never sent to the model, and audio sent
while muted is dropped). Billed: every second from the model's socket opening to the end, less the spans the
installation said it was muted while the voice wasn't answering (the model's `response.created` to `response.done`
is billed either way), and never less than the audio that crossed in either direction at 24 kHz PCM16 (sent faster than
real time, it still costs its length), nor than what its answers cost (above), capped at the session's `maxSeconds`.
An answer whose usage never arrives is billed by its time. The row keeps the house's cost (`cost_nano_usd`) for the
record. An older installation that never says
mute pays its muted spans. The charge's idempotency key at the wallet service is the relay's own row (`relay-voice:<row id>`), never a
string the installation chose, so one installation's key can never touch another's charge; the row is unique by
installation and key. `GET voice/sessions/:key` answers `{ seconds, credits, unpaid, ended }` (`credits` null until the
charge is taken) to the installation that opened it, 404 to any other. The workers' `walletRelayVoice` tick ends the
sessions a restart lost with the seconds last written and charges again the ones the wallet service didn't take.
Every open session's row carries a heartbeat (`watched_at`), renewed every 15 seconds by the process that watches it;
the sweep takes up a row whose heartbeat is a minute old at its next tick, claiming it by renewing the heartbeat first
(so two processes never take the same one): a lost house voice session is ended with the seconds last written. A
charge the wallet service refused for good parks the row (§6).
`LiveVoiceDeps.house.charge` is what settles a session: `chargeCall` on a direct server, that read on a relay server.
A wallet whose balance can't be read is refused before upgrading, 503 `house_voice_unavailable` (§5).
On TALOS's own site a house voice session reserves its limit as the relay's do (§6) and is still billed by its time
alone: its frames are TALOS's own.

#### 8.3 GPT-Live

A workspace with no GPT-Live key of its own (and no owner's OpenAI speech key) calls on the house key, paid by the
wallet: `live_voice_sessions.paid_by` says `wallet`. A session starts only with credits for a minute beyond what the
wallet holds for its other sessions and calls (§6), lasts what the wallet pays for, and is charged its seconds at
GPT-Live's price plus the margin when it ends, by its id. On a `relay`
server the session is created at the relay, and its sideband is a socket through the relay, which watches the same
session to meter it whether or not the installation attaches.

How it runs: the house key is `LIVE_VOICE_OPENAI_KEY`. `openKey` answers who pays (`own` or `wallet`), kept in
`live_voice_sessions.paid_by`; the voices' monthly limit (`live_voice_monthly_credits`) sums the house voice and
wallet-paid GPT-Live. On a direct server the session is charged `liveVoiceCost(seconds)` as a metered call by its id,
and the row keeps the meter's estimate in credits. At the relay, `POST voice/gpt-live/sessions` takes
`{ key, maxSeconds, safetyIdentifier, session, transport }` (OpenAI's body as the installation builds it; any other key,
another model, another transport or delegation refused, instructions up to 100,000 characters, the SDP up to 64,000),
sends OpenAI a body it rebuilds itself with the model pinned and the person's id hashed with the installation's, and
answers OpenAI's answer with the seconds it may run in `x-talos-max-seconds` (the body untouched). A refusal from
OpenAI deletes the row (the installation may try again with the default voice under the same key); the house key's
401/403 and OpenAI's 5xx read as 503 `gpt_live_unavailable`, as does a wallet whose balance can't be read (§5). The
attach socket carries only the server's own sideband commands (`session.close`, `session.*.append`, mute and unmute).
Its charge's key is `gpt-live:<row id>`. The relay runs a session's sideband on the replica that created it, in that
process's memory: an attach that lands on another replica (or after a restart) is answered 404 `no_sideband` before
any upgrade, and the installation reads it as no sideband (its socket closes) and goes on without it: the call is
never ended by it, and the clock settles it.

The installation talks to OpenAI straight over WebRTC, so only OpenAI can end a session, and only the relay's sideband
sees its count. A session is charged the larger of OpenAI's last count and the wall-clock time it ran, never past its
`maxSeconds`. When the relay's sideband drops it is opened again (three tries since it last opened); at the limit
`session.close` goes on it, or on a sideband opened for that alone.

A session no process watches (its process restarted, as at every deploy, or the relay's sideband never opened or
couldn't be kept) stops renewing its heartbeat and is taken up by the sweep at its next tick, never left to its limit
(`adoptGptLive`). The sweep attaches to it at OpenAI by its id, as `closeAtProvider` does. Attached: OpenAI still has it,
and it is watched again as if it had never been lost, metered by the clock from its start until it ends or reaches its
limit. The sideband refused: OpenAI's API has no read of a session by its id (its documentation lists only a
session's sideband, hang-up, fork and recording), so what a refused sideband means is told from the API itself
(`goneAtProvider`: the model's own page, a read that costs nothing). When the API answers the house key, a sideband
that won't open means the session ended while nobody watched, and it is billed from its start until the moment the
relay learned so, never past `maxSeconds`: an over-count of at most the outage plus one tick of the sweep, never the
rest of the limit. When OpenAI can't be asked (no answer, a 5xx, the key refused, too many requests), nothing is known:
the session is left for the next tick, and charged its whole `maxSeconds` (closed at OpenAI by its id) only once that
limit has passed with OpenAI still out of reach. A sideband that fails for a moment while the API answers and the call
goes on is read as gone, and what the call uses after that goes uncharged up to its limit: rare, never an
installation's doing (the line is the relay's own), and the error is in the customer's favour. A row whose session
was never created at OpenAI (the process went while it was) is ended with nothing to pay.

#### 8.4 Jev

Jev's key is the installation's, and the wallet is each workspace's. So the wallet is not a key of the installation:
`JevKey.forOrg(orgId)` gives a call its source, the installation's own key or week when it has one, else the wallet
for that workspace, with its own memory of an empty wallet (skipped for a minute, never for every workspace). On a
`direct` server the wallet pays a workspace's Jev once its platform cap is reached, instead of Jev turning off for it.

- **One call's way.** `forOrg(orgId)` answers `usable()` (from memory, never waiting: a workspace not asked yet reads
  false while its wallet is asked behind it) and `way()`: a `JevWay` with `billedTo` (`platform` or `wallet`), `call`
  and `paid(costNanoUsd)`. The installation's key or week is exactly what it was (its memory, its outages), billed to
  the platform; on a `direct` server past the workspace's cap with its wallet `ready`, the same key is billed to the
  wallet and `paid` writes the charge (`charges.charge`, service `jev`, a new uuid). With nothing of the
  installation's, a `relay` server's way posts TypeSafe's request to the relay (`jev/systemone`, `x-talos-org`,
  the call's wait plus 1.5 s for the hop) and charges nothing. `ready(orgId, "jev")` is asked at most every 15 s per
  workspace; a 402 skips that workspace a minute; the relay's outages and 429s are the installation's (three outages
  in a row skip it a minute for every workspace, as a key's), a 400 says nothing.
- **Asked per workspace.** The judge, the router step and the `vision` predicate of the browser, desktop, person's
  browser and `web_task` tools take the workspace (`jevWayFor`, `jevUsableFor`); `withJudgeFallback`'s predicate and
  `RouterStrategy.on` take it, `Judge.nameFor(orgId)` names who answers there (the catch-up and parked-ask gates,
  the judgment log), and `RoutingSetup.jev(orgId)` says whether Jev routes for it.
- **Past the cap.** `platformCapJudge` and the router's `platformCapReached` let Jev through when
  `JevKey.paysPastCap(orgId)`: with a key of the installation's own, only a `direct` server whose wallet is ready;
  with none, always (the wallet's way decides, and its usage is never the platform's).
- **Usage.** A wallet-paid call's row is `billed_to` `wallet` with Jev's cost; `jevMonth` (the owner's card) leaves
  those out. `JevKeyView.wallet` says when nothing of the installation's is set and the wallet answers.
- **At the relay.** `POST jev/systemone` (`routes/wallet-relay/jev.ts`) checks the shape with `jevRelayRequest`
  (at most 2 MiB, `WALLET_RELAY_JEV_BODY_BYTES`: the largest request TALOS's own features send is a screen judgment,
  a JPEG screenshot at quality 70, about 250 KB at 4K on the busiest page measured, a third more as base64, with a page
  of state; only `TypeSafe-Danger-Zone-Images` passed on) and takes only the models TALOS's own features send
  (`walletRelayJevModels`: `jev-latest` for the judge and the router, `jev-preview` and the relay's `JEV_VISION_MODEL`
  for screens; any other 400). Before Jev is called it holds the most the request can cost by its own content
  (`jevRequestMostTokens`, `JEV_HOLD_RULES`) under the wallet's lock (§6): its text at one token per UTF-8 byte of the
  request as JSON, images' data left out (no tokenizer makes a token of less than a byte, so this errs high for every
  script); each image at one token per 14×14 pixels, its dimensions read from its own JPEG or PNG header (at most 8,192
  a side and four images; any other asset, a URL among them, is 400); the answer nothing, since Jev's output tokens are
  free. A wallet whose holds already reach what it can spend gets 402 `no_credit` and Jev is never called. It calls
  with the relay server's own key (`callJev`), charges `jevCostOf(usage)` beside the answer and only then lets the
  hold go (or after five minutes when nothing does); 400 `jev_rejected` and 503 `jev_unavailable` charge nothing.
- **One installation never turns Jev off for the others.** A relayed call reports into the server's own key memory
  (which every TALOS workspace and every installation reads) only that the key answered, never an outage: a
  well-formed request TypeSafe answers 5xx to (a huge or odd image, a state that crashes it) would otherwise skip Jev a
  minute at a time for every TALOS workspace, and the server's own calls find a real outage by themselves. A refusal
  of one installation's request (401, 403, credit words in an error) is held for that installation alone for five
  minutes (`WALLET_RELAY_JEV_REFUSED_HOLD_MS`, answered 503 without calling), and a 429 its burst hit for the
  `retry-after` time (answered 429). The memory is the relay process's own, per installation. 240 calls a minute and
  20,000 a day per installation (the courtesy relay's), and 600 a minute for every installation together
  (`WALLET_RELAY_JEV_LIMITS.relayPerMinute`, per relay process): TypeSafe limits the key, not the caller, and the
  code doesn't know the key's own limit, so a constant well below what a key serving TALOS's own workspaces takes,
  which keeps their share whatever the installations send.
  Served only while the key is the server's own (`JevKey.own`: the environment's or a saved one), which is also its
  `served` line. `GET services` says `{ costNanoUsd: 42, unit: "input_token", model: "jev-latest" }`.
- **The wallet's page.** `own`: a key or week of the installation's, on a server that isn't `direct` (there the key is
  the house key); `platform`: a `direct` server's workspace under its cap; no price (a judgment is a fraction of a
  credit).

#### 8.5 The reserve AI and the navigator

Both are model calls on a house key. On a `relay` server the Model Gateway sends them to the relay in place of the
provider, which passes them on, reads the answer's usage and charges. The reserve AI keeps its switch, its monthly
limit and its two callers (doug-0047); on a `relay` server its month's credits are what the price list says for the
tokens. The navigator's models are the relay's own list.

- **The shape.** The installation's own provider adapter makes the call (DeepSeek's Anthropic-style messages, OpenRouter's
  chat completions) with the relay as its address and the installation's credentials as its API key: the key carries an
  `endpoint` (`StreamOptions.endpoint`, which the Anthropic and OpenRouter adapters honor besides a workspace's own
  endpoint) and `walletRelayModelAccess` gives both. An adapter can't add a header, so the workspace rides in the path:
  `POST ai/house/<orgId>/v1/messages` and `POST ai/navigator/<orgId>/chat/completions`; the relay takes the credentials
  as `x-api-key` (what the Anthropic adapter sends) as well as a bearer. Any other path is 404.
- **What the relay accepts.** The reserve AI's model only (`deepseek-flash`), the navigator's models only (this relay's
  `NAVIGATOR_MODELS`), a JSON body of at most 4 MiB (the reserve AI) or 1 MiB (the navigator), output tokens brought down
  to 64,000 or 8,000, no OpenRouter routing or plugins (`models`, `plugins`, `web_search_options`, `route`, `preset`),
  and per installation 120 and 240 calls a minute (`WALLET_RELAY_AI_LIMITS`). A provider that fails, refuses the house
  key or is past its limit is 503 `house_ai_unavailable` or `navigator_unavailable`; any other refusal of the request is
  passed on as the provider said it.
- **Streamed calls only.** Both routes refuse a call without `stream: true` (400 `stream_required`): every call
  TALOS's own adapters send them streams (the Anthropic adapter on DeepSeek, a compatible endpoint, never pre-warms or
  counts tokens; the OpenRouter adapter always streams), and a whole answer has no headers until the provider is done.
- **Holding.** Before the provider is called the call holds its most against the wallet (§6): its prompt and its
  `max_tokens`, at the reserve AI's list price or at the price above every navigator model's. The prompt's part is a
  token for every UTF-8 byte of the request (`estimatedTokens`): the providers' tokenizers work on bytes, so no text, in
  any script or of any density, makes more tokens than it has bytes (Chinese or Japanese runs about one token per
  character, three bytes; base64 and random symbols up to one per byte), and a request's JSON has a byte for every token
  of the prompt built from it. It is capped at the model's context window (a longer prompt is refused and costs
  nothing); a navigator model this server doesn't know is bounded by the request's 1 MiB. A wallet that can't hold it
  is 402 `no_credit`; one whose balance can't be read, 503 (§5).
- **The relay reads the answer to its end, whatever the installation does.** The provider is called on the relay's own
  request, never tied to the installation's connection, with its own deadline (20 minutes, shorter than the hold's 30,
  so a call is always charged before its hold could expire). The relay reads the provider's stream to its end and
  passes the bytes on only while the installation is there and keeps up: an installation that hangs up, at any moment,
  before the headers included, or that lets more than 1 MiB (`SLOW_READER_BYTES`) wait unread, has its side closed, and
  the relay goes on reading for the charge alone. An installation that leaves therefore pays for the answer it asked
  for: the simple rule, since the provider bills it whether anyone reads it or not.
- **Charging.** When the provider is done the call is charged: the provider's final count (`message_delta`,
  OpenRouter's last chunk, a whole answer's `usage`). Only for an answer the provider broke off before its usage, or the
  relay's deadline: what OpenRouter recorded for that generation, asked by its id after the call
  (`GET /generation?id=`, a few tries), else an estimate that never favours the sender: the prompt as the provider
  reported it (`message_start`) or from the request (as the hold counts it), the output as the larger of what was
  reported and the text that crossed (a token for every UTF-8 byte), never past `max_tokens`; the navigator's at the
  price above every navigator model's. A deadline passed before any header charges the prompt as sent. A call the
  provider answered is never charged zero. The reserve AI at its list price by `chargeAi`, by a key of the relay's, its tokens kept in
  `wallet_relay_ai_charges` (the relay's own, no `org_id`) until the wallet service took them, so the workers' house AI
  tick (`settleHouseAiCharges`) sends again with the same key what it didn't take, holding what it cost until then
  (one the wallet service refused for good is parked, `failed_at`, by the rule of §6's batches, and its hold released
  in the same statement; a charge whose row couldn't be written holds nothing); its answer's balance is the relay's
  at once. The navigator through `charges.charge` (§6): what OpenRouter said it cost (the relay asks for it,
  `usage.include`), else the catalog's price for its tokens, else the price above every navigator model's.
- **On a `relay` server.** `HouseAi` exists while the relay lists `house-ai`, and its calls never charge: each row of
  `house_ai_uses` gets the credits the price list says for the month's tokens less what the month's rows already hold
  (whole credits, the fraction carried, as the wallet service does), or stays unpriced until the list can be read. The
  navigator's key comes in this order: the server's `NAVIGATOR_OPENROUTER_KEY` (the operator pays, `platform` on the
  wallet's page), the workspace's OpenRouter key (`own`), then the relay while `ready(orgId, "navigator")` (its usage
  rows `billed_to` `wallet`). Doug Wallet's switch for `house-ai` stops the reserve AI as its own switch does.

#### 8.6 Speech

`wallet` is one more speech engine, last in the chain: recordings go to the relay, which transcribes with its own
engines and charges the hour's price by the recording's length. The agent's WhatsApp voice notes go the same way.

- **`POST speech/transcribe`**: a form with `audio` (at most a voice clip's 25 MiB), its `type` as a field of its own
  (a part's own type doesn't survive every multipart reader), an optional `language` code and `terms` (a JSON list of
  at most 100 names under 50 characters). The relay transcribes with the environment's engines only (never an owner's
  saved key) and never sends an engine what the installation sent: it decodes the upload once
  (`createFfmpegSpeechAudio`), one audio stream chosen explicitly (the first, `0:a:0`, never ffmpeg's own pick by
  disposition), to 16 kHz mono samples with the timestamps rewritten from the sample count; the samples are counted
  (what is billed) and the same samples, encoded as Ogg/Opus at 24 kbit/s, are what the engine hears. So what is
  measured and what is heard are the same samples by construction: another stream, a container that says less, or
  timestamps that squeeze the sound make no difference. Ogg/Opus rather than FLAC because an hour is about 11 MB, under
  every engine's upload limit (25 MB the smallest), where 16 kHz FLAC runs near 60 MB, and 24 kbit/s keeps all the
  wideband speech the 16 kHz samples hold; every engine in `speech.ts` takes `audio/ogg`, and the image's ffmpeg has
  libopus. A recording that can't be decoded and encoded within a minute is refused (400 `unreadable_recording`,
  nothing held, heard or charged); a server without ffmpeg serves none (503 `speech_unavailable`). ffmpeg reads only
  the file it is given (`-protocol_whitelist file`) and only recording containers (`-format_whitelist`: never a
  playlist or a list of files), through files on disk removed whatever happens, never the decoded sound in memory.
  **Decoding is never free work for the relay's host.** It is done before anything is held or charged, so it is
  bounded (`WALLET_SPEECH_DECODES`): ffmpeg runs on one thread (`-threads 1` for the decoder and each output,
  `-filter_complex_threads 1`), at most four decodes run at once for every installation together (per relay process:
  four cores at worst for a minute each, where an honest clip of a few minutes decodes in about a second), and a
  recording past them waits at most 15 seconds for one to finish, then is refused 503 `speech_unavailable`
  (retryable). A recording that ends refused (unreadable, or too slow to read) costs the host and is never paid, so
  each installation has six of them in ten minutes (the relay process's memory); past that its uploads are refused 429
  until the oldest is out of the window, before any decode.
  Before any engine hears the recording, the
  relay holds the most it can cost (§6): `nanoUsdPerHour × max(seconds, minBilledSeconds) / 3600` of the dearest engine
  that may answer, in credits; a wallet that can't cover it gets the 402 with nothing transcribed, and the hold is let
  go once the charge is written (or after fifteen minutes when nothing lets it go). It charges that same figure of the
  engine that answered. Engines are asked one at a time, the next only when one failed or refused the recording: never
  two at once, which TALOS would pay both of while the wallet pays the one that answered (`firstWords` with no
  hedge; the installation's own chain keeps its hedge). It answers `{ text, engine, model, seconds }`; `{ text: null }`, charged nothing, when every
  engine refused the recording; 503 `speech_unavailable` when none could answer. `GET services` gives `speech` the
  first engine's hourly cost and model, which the installation's `wallet` engine records its costs by.
- **`POST speech/speak`** `{ text, voice?, model? }`: at most `VOICE_OUT_MAX_CHARS`, only the default voice or one of
  the relay's account's, only the two models the adapter uses; the MP3 back, charged by the character at
  `VOICE_OUT_NANO_USD_PER_CHAR` (ElevenLabs' list price, the higher of the figures it publishes). A note's price is
  known before it is made, so that price is held against the wallet from before the voice is asked until the note's
  charge is written (§6): notes at once never spend the same credits. On a relay server
  the number's voice list is the default voice alone.
- Both have a limit per installation besides the relay's (`WALLET_SPEECH_LIMITS`), and 404 `service_off` without the
  engines or the key.
- Whether a workspace has speech is a question about that workspace: `SpeechSettings.availableFor(orgId)` and
  `speechEnginesFor(engines, orgId)` keep the `wallet` engine only while `ready(orgId, "speech")`, so the microphone,
  dictation, files, meetings, reviews and WhatsApp say "not available here" as with no engine. A call that finds the
  wallet no longer ready (or the relay's 402) throws `SpeechError` `unavailable`, read like having no engine.
- Costs stay where they were recorded (`voice_clips.cost_nano_usd`, the meeting's): the provider's, from the relay's
  hint. None of those writes a usage row, so none is added.

#### 8.7 Web search, page reading and places

`WebToolDeps.wallet` and `PlaceToolDeps.wallet` (`createWebWallet`, `packages/engine/src/web-wallet.ts`): asked when the
workspace has no way of its own for that service and `ready` says `ready`, before the free way. Only on a `relay`
server: on a `direct` one the house keys are the operator's, used as before and recorded `platform`.

- Order. `web_search` and `image_search`: a Brave key or SearXNG of one's own (and nothing else of the wallet even when
  it fails), else Brave through the wallet, then the agent's browser and DuckDuckGo (Wikimedia Commons for pictures).
  `web_fetch`: Firecrawl Local, the plain GET, a Firecrawl key or server of one's own as before, else the wallet's
  Firecrawl where the hosted one would be asked. `web_map` and `web_crawl` are offered, per workspace and run, while
  Firecrawl Local, a Firecrawl of one's own or the wallet serves them. `place_search`: a Google key of one's own, the
  wallet, then Nominatim. A 402 quiets that service for the workspace for a minute; a 402, an outage or any other
  refusal falls to the next way without failing the tool.
- The relay (`apps/server/src/routes/wallet-relay/web.ts`) makes the call the tools make and answers the provider's
  own JSON, so the installation reads it with the parser it uses for a key of its own: `POST web/search
  { query, kind: web | images, count }` (Brave; images with safe search pinned to strict), `POST web/scrape { url }`,
  `POST web/map { url, limit?, search? }`, `POST web/crawl { url, limit?, maxDiscoveryDepth?, includePaths?,
  excludePaths? }`, `GET web/crawl/:id[?skip=]` and `DELETE web/crawl/:id` (the hosted Firecrawl, its formats and
  options pinned as the tools pin them), `POST places/search { query, limit?, language? }` (Google's Text Search with
  the tools' fields but the photo, whose address needs the key). Every address goes through the tools' public-address
  guard at the relay before anything is sent, and a crawl's page that ended at a guarded address is left out. Caps: a
  query of 400 characters, 10 web results, 40 pictures, a map of 100 addresses, a crawl of 15 pages and depth 3, ten
  path filters of 200 characters, 10 places. Per installation and minute: 120 searches, 60 page calls, 60 place
  searches, 600 reads of crawls (`WALLET_WEB_LIMITS`).
- **A page read costs one Firecrawl credit by construction.** Firecrawl bills by credits, not by the page, and its
  scrape answer carries no count the relay could charge by: on its price list (read 2026-12-05) a parsed PDF adds a
  credit per page (its `pdf` and `image` parsers are on by default, up to 10,000 pages), and X and LinkedIn pages are
  answered through other providers at their price (30 credits a request on X, up to 40 on LinkedIn). So the relay
  sends `v2/scrape`, and a crawl's `scrapeOptions`, with `parsers: []`: a PDF comes back unparsed, base64-encoded, at
  one credit, and an image fails as unsupported (no document, nothing billed). Nothing else it sends adds credits (two
  plain formats; no JSON, question, highlights, audio or video format, PII redaction, lockdown, prompt injection check
  or zero data retention; the enhanced proxy costs nothing more), and the installation sends only an address and a
  crawl's bounds, never an option. Addresses on `x.com`, `twitter.com` and `linkedin.com` (and their subdomains) are
  refused at the relay (400 `url_refused`) before anything is sent; a crawl keeps to its start's site. Firecrawl
  routes those by the address asked, so a redirect to one of them from another site is the one way left, at the price
  of one call. **PDFs therefore aren't read through the wallet**: the installation's tools take an unparsed file for a
  page with no readable text (`unparsedFile` in `web-tools.ts`) and go on to the next way of reading it, never showing
  the agent base64 and never failing the tool for it.
- Charges, at the provider's cost: a Brave query `BRAVE_SEARCH_NANO_USD` (US$ 5 a thousand, Brave's Search plan on
  2026-12-04), a scrape or a map `FIRECRAWL_SCRAPE_NANO_USD`, a places query `GOOGLE_TEXT_SEARCH_NANO_USD`, each under
  the call's own key, never for a provider that failed (a 503 `<service>_unavailable`). Every call holds its price
  against the wallet before the provider is asked (§6) and lets it go once its charge is written, so a burst of calls
  at once is served only as far as the wallet covers it. A crawl costs nothing to start and holds its page limit's
  worth from before it starts; it is charged by its pages as Firecrawl read them, one key per page of its id, by the
  installation's own reads and by the relay itself, which follows every crawl it started to its end (it asks Firecrawl
  how far the crawl got, charges the pages read, keeps held only the pages still to read, and stops at Firecrawl a
  crawl still running after ten minutes). It asks less often as a crawl gets older (`crawlFollowDelay`: a quarter of
  its age, from five seconds to a minute, about twenty reads over ten minutes), and follows at most ten crawls at once
  for every installation together (`WALLET_RELAY_CRAWLS_AT_ONCE`, per relay process): each is up to 15 pages on the
  account TALOS's own workspaces scrape with, served on a plan's few concurrent browsers, so ten keep at most 150 of
  the installations' pages queued ahead of TALOS's own and at most two status reads a second on the key. A crawl past
  it is refused before anything is held or sent (503 `web_scrape_unavailable`, retryable), and the tools read the pages
  another way. So a crawl is charged once for what it read whether its
  starter comes back for the pages, stops it or never asks again; only a relay restarted in the middle of a crawl
  leaves the pages its starter never asked for uncharged (at most the crawl's 15). Its id goes to the installation
  signed for that installation and workspace (an HMAC under `TALOS_SECRET`), so no other one can read or stop it
  and nothing is stored to know who started it; a big answer's next part comes back signed the same way.
- Usage rows of a wallet-paid call keep the direct call's names (provider `web`, model `brave`, `firecrawl`,
  `google-places`) with the provider's cost and `billed_to` `wallet`; the tools' results say `paidBy: "wallet"`.
- The wallet's page: `own` where the installation has a key or server of its own (Firecrawl Local counts for
  `web-scrape`), `platform` where a `direct` server holds the house key, and a price by the query, the page and the
  query.

### 9. Switches and what people see

- Every served service is on by default. Who may `configure` switches one off for the workspace
  (`organization_settings.wallet_off`, the ids), audited as `wallet.service_changed`. Media keeps its agent allowances,
  the house voice and the reserve AI their monthly limits.
- `GET /api/app/organizations/{orgId}/wallet` (any member): `{ mode, available, balance, packs, canTopUp, editable,
  pricing, month: { since, credits, other: [{ service, credits, calls }] }, services: [{ id, served, on, paidBy:
  wallet | own | platform | none, monthCredits, monthCalls, price: { unit, credits } | null }] }`. `monthCalls` is the
  wallet service's `calls` for the month (generations, calls, months: each service's own unit), and `month.other` what
  it paid under ids the services don't list (phone calls on the house voice: `phone`), so a screen's rows sum to the
  month's total. `PUT …/wallet/services/{id}` `{ on }` (`configure`).
  `GET …/wallet/history` (`manage_billing`): the ledger and the top-ups. Top-ups stay where they were
  (`POST …/media/topups`), which now takes the page to come back to (`returnTo`, a path of the workspace).
- The apps show one place for it, **Doug Wallet**, at `/org/{orgId}/wallet` (web: `apps/web/src/pages/WalletPage.tsx`;
  no such page, and no link to it, where `GET /auth-config` says `wallet: null`). From the top: the page's title with
  the workspace's name; the balance card (the balance as the page's largest number, what it is worth in reais at the
  first pack's price, how long it lasts at the month's pace only with a week of the month gone and some spend, one
  "Adicionar créditos" for who may `manage_billing`, and a row of facts: the month's credits, the last top-up, the
  price rule read from `pricing`); "O que a carteira pagou em <mês>": one stacked bar in the brand's colours and a row
  per service offered (or that spent this month), the most spent first, each with its mark, what it is in plain words
  and its price where it has one, the month's credits and count, and its switch for who may `configure` (a key of
  one's own says so, its switch off and still; what the server includes says so); `month.other` joins its home's row
  (`phone` the house voice's, "Voz da casa e ligações") or one "Outros" row; the packs, side by side with their bonus
  against the base price and "Mais escolhido" on the highlighted one, going straight to the checkout and back to the
  page; the history (the ledger and the top-ups waiting on the payment) for who may `manage_billing`; a line that the
  agents' brains connect apart. Its states: the wallet didn't answer (a retry), no credits yet (two lines on what
  credits turn on, the packs right below), a month with nothing spent, a member who only reads.
- **The balance on the web's right rail**, right above its bottom pill and outside it: a coin and the balance in the
  language's compact form, the whole number in its labels, `0` included, opening the wallet; nothing without a wallet
  or while it didn't answer (`RailWallet.tsx`). The rail's usage card names its credits Doug Wallet's, from the same
  view. Configurações › IA e plano starts with the wallet's card and its way there (`WalletEntryCard.tsx`).
- **One way to add credits**: the same pack picker on the wallet's page and in the Mídia page's dialog
  (`components/wallet/PackPicker.tsx`, `useTopupReturn` for the return with `?topup=`). Every "buy credits" in the
  product (the reserve AI's, the fixed IP's, the house voice's and the phone line's cards, the reserve AI's way out on
  a wall) leads to the wallet's page (`CreditsLink`), the Mídia page's own button opening the shared dialog in place.
  One rule for both apps says where it leads (`creditsPlace`): the wallet's page, Mídia on a server from before the
  wallet (it says nothing of one), and nowhere on a server with none, where the button isn't drawn.
- Where a service has a key of one's own (GPT-Live, Jev, speech) and the view says the wallet answers for it, its card
  says first that the wallet pays it, with the price where there is one and the way there, and keeps the key behind a
  quiet "Usar minha própria chave" that opens it in place; with a key of one's own set (`paidBy: own`) it says that key
  is what is used and nothing is charged to the wallet (`WalletPays.tsx`). With no wallet, those cards are as before.
- The numbers are pure and shared with the phone (`packages/client/src/wallet/logic.ts`: `walletRows`,
  `walletWorthBrl`, `walletPace`, `packBonus`, `compactCredits`…), the words are `wallet.*` (and `errors.wallet.*` for
  `wallet.off`, `wallet.unavailable`, `media.no_credits`, `media.refused` and `media.unavailable`).
- The phone app shows the balance and the services, and adds credits through the checkout in the browser, as the
  Mídia screen does (`apps/mobile/src/features/wallet/*`). **Not on the iPhone**: there the app shows the balance
  alone (the owner's rule, 2026-12-05; `addsCredits` in `apps/mobile/src/lib/store-rules.ts`, beside what the iPhone
  app already leaves out for the App Store). No "Adicionar créditos", no packs, no words about adding credits (the
  empty wallet's invitation, the line about who adds them), no top-up row on Mídia, no "buy credits" button on the
  reserve AI, the fixed IP or a conversation's no-AI card, and the checkout itself refuses to open whatever called it
  (`useTopUp`). The month's spend, the switches and the history stay: they buy nothing. A link to the wallet's page
  tapped inside the app opens the app's own screen (`app-links.ts`), never the website's page in the app's browser.
  Credits are added on the website, mobile Safari included; a link to the wallet's page opened in Safari stays in
  Safari (the page is not among the addresses that open the app).

### 10. Privacy

On a `relay` server, what a wallet-paid service needs passes through talos.app to its provider and nothing of it is
kept there: a call's audio and the agent's instructions (the voices), Jev's questions (the table in SELF_HOSTING.md),
recordings to transcribe, search queries, addresses to read, the reserve AI's and the navigator's prompts, and what a
generation was asked. Registering sends the server's `PUBLIC_URL` and version. A service with a key of one's own, or
switched off, sends nothing; `WALLET_RELAY_URL=off` turns it all off. SELF_HOSTING.md says so in its table of what
leaves the server.

## Consequences

- A self-hosted server needs only its agents' brains: the rest lights up when its workspace adds credits.
- TALOS's own keys answer for other installations, so a provider may hold TALOS to what they send. The relay serves
  only the shapes TALOS's own features send (never an open proxy), keeps counts per installation, and the operator
  cuts one off (`blocked_at`).
- The relay carries other servers' voice audio and files. It runs on the same process as TALOS's site.
- A charge is sent after the call, but nothing is served that wasn't reserved first (§6): a wallet ends short
  (`unpaid`) only by what the wallet service charges on its own (the fixed IP's renewal) and by a crawl the relay was
  restarted in the middle of.
- The margin and the worth of a credit are the wallet service's settings: changing a price never changes this server.
- What stays as it is, with its bound:
  - A reserve AI or navigator call in flight when the relay restarts is charged nothing: its reading lives in the
    process, and its hold just expires (at most 30 minutes). Only the relay's own restarts (its deploys) cause it, at
    most one call per running request.
  - A Jev call the relay gave up on after its deadline (§8.4) is charged nothing, though TypeSafe may have worked on it:
    at most one request's hold (2 MiB of state and four images) per call that timed out.
  - Jev's budget for every installation together (`WALLET_RELAY_JEV_LIMITS.relayPerMinute`) and its memory of an
    installation's refusals are each relay process's own: with several processes, TALOS's share of the key is that
    budget times their number. So are the crawls followed at once (§8.7) and the decodes at once and refused
    recordings of speech (§8.6).
  - The five-second margin by which a charge counts against a balance read just after it (§6) assumes the relay's
    processes keep their clocks within five seconds of each other; skew past that undercounts a charge until the next
    balance read (one way) or counts it twice for as long as the skew (the other). Fine on one machine; say so for
    replicas on several hosts.

## Not done

- Phone calls on the house voice still need the owner's calling service; nothing of them goes through the relay.
  (Done since: the addendum of 2026-12-11.)
- Embeddings stay a key of one's own: a server's vectors must all come from one model, and indexing would spend
  credits without anyone asking.
- GIFs and the connector relay stay as they are (not AI; the connector relay counts calls, not money). (GIFs go
  through the relay since the addendum of 2026-12-11, free.)
- A monthly cap for the whole wallet, a notice when it runs low, and the operator API's list of installations.
- What a minute of the house voice really costs on a long call was worked out from the provider's price list, never
  measured: by that reckoning the 20 credits a minute cover the first minutes and fall under the cost as the call's
  context grows. The relay would bill the larger of the two (§8.2) and so stays off for other installations
  (`WALLET_RELAY_HOUSE_VOICE`) until a long call is measured; TALOS's own site still bills by time alone. The list
  price is the wallet service's, and its owner's to set once a long call was measured.
- The fixed IP's monthly renewal and a generation's refund happen inside the wallet service, through no route of the
  relay: a renewal can take a month from credits the relay holds for a call that is running (the call then ends short
  by at most that month), and the relay learns of either only at its next balance read. Closing it needs the wallet
  service to know the relay's holds, or to ask the relay before it renews.
- **A proof of ownership the installation gives itself.** The re-attach could ask the installation's registered
  address for a challenge only the old identity can answer (a `/.well-known/` path, a nonce signed with the old
  secret), but many installations have an address the relay can't or mustn't call (a private network, a made-up name,
  `localhost`), and a call from the relay to any address an installation names is a new way in (a request forger's)
  that deserves its own design. Until then ownership is the payment id above, checked by a person.

## Addendum 2026-12-05: only a real installation goes to the relay on its own

Test and development servers on a developer's machine (`http://127.0.0.1:4310` and the like) had registered
themselves at TALOS's production relay, each one a new installation. A loopback address can't be the rule: an install
for this machine only runs at `http://localhost:3000` too. The default of `WALLET_RELAY_URL` therefore follows
`NODE_ENV`, decided where the configuration is read (`loadConfig`): TALOS's relay with `production` (the image, the
installer's compose file, the desktop app), `off` otherwise (`test`, `development`, which `bun run dev` and the test
harnesses are). Setting the address asks for it in any mode. CI's boot of the production image sets it `off`.

## Addendum 2026-12-05: what a bare registration reaches, and closing what can't be confirmed

A fourth review found that `POST instances`, which needs no account, was enough to reach the free parts of the relay
in full, and that two bounds on paid work leaned on a check that could be dodged. What changed:

- **A real workspace before anything of the house.** The house craft's unlock (`craft/unlock`, doug-0136) and the
  audio bank (`audio-bank/search`, doug-0136) now take `x-talos-org` as every paid route does (`requireOrg`): a
  registration alone gets nothing. The installation asks with its oldest workspace (`oldestWorkspace` in
  `apps/server/src/doug-texts-unlock.ts`; with none yet the team waits, `opening`, and is asked again), and the audio
  bank's tool with the workspace the agent works for. The unlock stays on, since the owner wants the Doug team on
  self-hosted servers: per installation 12 an hour (`WALLET_RELAY_CRAFT_LIMIT`), for all of them 2,000 an hour
  (`WALLET_RELAY_CRAFT_TOTAL`), and each unlock counted on the installation's row (`craft_unlocks`,
  `craft_unlocked_at`, `noteCraftUnlock`), read by the operator with its facts (`walletRelayInstallationFacts`), and
  logged with the asking address. What this protects is still limited: a workspace id is a uuid the caller names, so
  someone who reads this ADR and runs a small script still gets the key; it now costs a registration per address and
  hour and leaves a trail per installation the operator can cut off. A proof that costs something (a paid top-up, a
  challenge at the installation's address) is the next step if the trail shows abuse.
- **The audio bank stays free and can't be emptied.** No credit is charged; per installation 20 searches a minute
  (`WALLET_RELAY_AUDIO_BANK_LIMIT`) and 300 sounds a day (`WALLET_RELAY_AUDIO_BANK_DAILY`, each sound handed out taking
  one; past it a search answers what is left, then 429), and a found sound's signed address lasts 15 minutes
  (`AUDIO_BANK_SIGNED_URL_TTL_SEC`), not two hours.
- **Speech holds by the file's size before decoding (§8.6).** The longest a recording can be is its size at 6 kbit/s
  (`maxSecondsOfBytes`, `SPEECH_MIN_BYTES_PER_SECOND` in `packages/adapters/src/audio-length.ts`), under any codec a
  phone or browser records speech with. The price of that length on the dearest engine is held before ffmpeg runs: a
  wallet that can't cover it is refused 402 and nothing is decoded. ffmpeg stops a second past that length (`-t`), and
  a recording that decodes longer than its size allows is refused as unreadable. A 402 counts in the installation's
  refusal budget like an unreadable recording, so a stream of them ends in 429. One installation holds at most two of
  the four decodes at once (`WALLET_SPEECH_DECODES.perInstallation`); past them it is refused 429 at once. The hold is
  larger than before (a 1 MB file holds about 22 minutes until it is measured), let go once its charge is written.
- **GPT-Live is closed on OpenAI's documented route (§8.3).** A session whose sideband won't open after a restart is no
  longer judged over because OpenAI's API answers the key, nor asked to close on that same sideband: it is hung up with
  `POST /live/sessions/{id}/hangup` (`hangUp`), and only OpenAI's answer settles it, a 2xx (hung up now) or a 404 (no
  such session), billed from its start until then. Any other answer leaves the row open: its clock keeps running, the
  next tick attaches and hangs up again, and at `maxSeconds` it is billed its whole limit (closed by the hang-up, else
  a sideband of its own). `goneAtProvider` is gone. A call that ended during an outage is billed until the relay could
  confirm it, at most its limit: the error now runs against the customer by at most the outage, never in a free call.
- **Registrations.** Only a call that names one of the installation's workspaces makes it used (`authenticateWalletRelay`'s
  `workspace`); a registration no workspace used is forgotten once a day old and 30 days quiet
  (`WALLET_RELAY_UNUSED_QUIET_MS`), so a server that keeps calling before its first workspace keeps its identity. The
  hourly ceiling on registrations for everyone together is gone (a hundred addresses could lock new installations
  out); the 10 per source address an hour stays.
- **`known` is never told.** The registration's `known` is always false and `GET services` never carries it: an
  address is anyone's to claim, so the answer told anyone whether an address had an installation, and let someone
  claim another's address ahead of it. Whether it had one goes to the relay's log (`usedBefore`), for the operator who
  re-attaches a restored server (§5). Installations that read the field keep working.
- **Crawls per installation (§8.7).** One installation follows at most 3 of the relay's 10 crawls at once
  (`WALLET_RELAY_CRAWLS_PER_INSTALLATION`).

An older image that asks `craft/unlock` with no workspace is now refused (400 `invalid_org`) and offers no Doug team
until it updates; images before the sealed bundle carried the texts and never ask.

## Addendum 2026-12-05: the wallet's page of a server that never reached the relay

A self-hosted test opened `/wallet` on a server that had never reached the relay and read "page not found". §7 stands:
such a server tells the apps of no wallet and nothing offers credits. Its `auth-config` also says `walletUnreached`,
and the wallet's own page, on the web and the phone, says that the wallet isn't available yet because the server hasn't
reached talos.app, asks again every 30 s (each ask has the server try, at most once a minute) and offers to try
again.

## Addendum 2026-12-05 (second): voice messages without credits ask for them

A workspace whose wallet had no credits read "voice messages aren't available here yet" beside "Doug Wallet pays
this". Where speech is missing only because the wallet is `empty` (§7), the settings say so (`voiceNeedsCredits` in
`GET …/settings`): the web's card says credits are missing and offers "Adicionar créditos" to who may, once; the
phone's microphone and the talk button's dictation say it with the balance and offer the same, except the iPhone app,
which adds no credits (§9) and shows the reason and the balance alone.


## Addendum 2026-12-06: telling people to top up, and the welcome credit

A wallet that runs dry stops calls, images and the rest with nobody warned. Every wallet now starts with a one-time
welcome credit (100 credits on talos.app), which the wallet service writes as a ledger row of kind `welcome`; the
history words it ("Crédito de boas-vindas"), and a kind the apps don't know yet reads as a plain entry, never a key.

Who may add credits (`manage_billing`, the view's `canTopUp`) hears it twice per dip: "running low" once the credits
are under 50 (`WALLET_LOW_CREDITS`: half the welcome credit, about two and a half minutes of the house voice at 20 a
minute, a handful of images), and "ran out" once under one. Each is a waiting `wallet_credits` notification with a push,
opening the wallet's page on its packs (`?add=1`); "ran out" closes "running low". A top-up that lifts the credits to 50
or more clears both and closes the open one, so the next dip is told again. The state is one row per workspace,
`wallet_alerts` (`low_at`, `empty_at`, kept by a reset, as the wallet itself is), each step one conditional write, so
processes at once tell it once (`noteWalletLevel` in `packages/engine/src/wallet/alerts.ts`).

Nothing new asks the wallet: the level is read from what a call already learned, `DougWallet.ready` (what a direct
server's charges can still spend, or the balance a relay installation reads through the relay) and a generation's
answer or its refusal for credits (`MediaDeps.observeWallet`). `createWalletAlerts` remembers each workspace's level
in memory, so only a change reaches the database, never awaited by the call. The wallet's page re-arms on a balance
over the line it reads anyway. A workspace that never spends from the wallet is never told.

In the apps the rail's balance turns the attention colour when low and the danger colour when out, its label saying so
with "Recarregar" (straight to the packs) for who may; the phone's entry on Uso says it under the balance and adds a
"Recarregar" row, except on the iPhone app, which adds no credits (§9) and shows the state alone. The out-of-credits
words that still sent people to the Mídia page (a call's minute, the reserve AI's price, the agents' note on a refused
generation) now name Doug Wallet.

## Addendum 2026-12-09: the navigator on a `direct` server's key is the wallet's

Before this, a `direct` server's `NAVIGATOR_OPENROUTER_KEY` came first and was the server's own expense (`billed_to`
`org`), so TALOS's own workspaces had the navigator only with an OpenRouter key of their own. Now, where the server
reaches the wallet itself and has that key (`navigatorWallet` in the Model Gateway), the order is the table's (§8): the
workspace's own OpenRouter key first, then the server's key while the workspace's wallet is `ready` for `navigator`.
Each call of the second way is `billed_to` `wallet` and charged what its usage row says it cost (OpenRouter's reported
cost), keyed by that row, as Jev's and the reserve AI's direct calls are (after the call, on `ready`, never held). A
server without a wallet of its own keeps the old order: its key is its own.

## Addendum 2026-12-11: GIFs, Mercury, Gemini Live and the house phone line through the relay

A server that reaches the wallet through the relay (a self-hosted one: Docker, a VPS, the desktop app's built-in
server) still lacked four things DougBot's own server has. Each now goes through the relay, and the rule of §1 holds
for every one: a key of the installation's or the workspace's own comes first, the relay only stands in. Nothing
changes on a `direct` server: each router's slot is filled only there (`walletRelayServices` in
`apps/server/src/engine.ts`), and its own workspaces keep their ways.

1. **GIFs, free.** `GET gifs/search`, `gifs/trending`, `gifs/:id`, `gifs/:id/media` and `gifs/:id/video`
   (`apps/server/src/routes/wallet-relay/gifs.ts`), behind `requireOrg` and bounded per installation (60 searches and
   trending pages a minute, 300 files, lookups and videos: `WALLET_RELAY_GIFS_SEARCH_LIMIT`,
   `WALLET_RELAY_GIFS_MEDIA_LIMIT`), charged nothing, like the audio bank. An answer carries only what the app sees of
   a GIF (id, title, size) and a file's bytes, checked by type and size (`GIF_FILE_MAX_BYTES`): never the GIPHY key or
   GIPHY's addresses. `GET services` says it as `capabilities: { gifs }` beside the list of ids, so no reader of
   `WalletServiceId` changes. On the installation, `createRelayedGifs` (`packages/adapters/src/gifs.ts`) is
   `createKeyedGifs`'s `fallback`: `GIPHY_API_KEY` or the key the owner added in Settings wins, and
   `/api/app/gif-key` is as it was. A GIF names the installation's oldest workspace (`firstWorkspace` in `start.ts`):
   it pays nothing, and the provider's interface has no workspace. agentes.chat Cloud keeps its own.
2. **Mercury as the navigator.** A relay with `INCEPTION_API_KEY` serves `mercury-3` through `ai/navigator` on
   Inception's own API: OpenRouter's fields go (`usage`, `provider`, `transforms`, `reasoning`), the usage is asked for
   in the stream, and the call is charged its tokens at the catalog's price (`costNanoUsd("mercury-3")`), else at the
   relay's ceiling. `GET services` lists the navigator's `models`; an installation whose workspace has no OpenRouter
   key of its own tries Mercury first when the relay lists it (`NavigatorRelay.models`, `inceptionKeyFor` in
   `gateway.ts`), billed to the wallet like the rest of §8.5.
3. **Gemini Live.** Service `gemini-live`, served where the relay has `LIVE_VOICE_GEMINI_KEY`. The socket
   `GET voice/gemini` works as the house voice's (§8.2): the installation's frames pass only in the shapes and at the
   pace `geminiSession` sends them (the setup first and once, its model pinned to the relay's `GEMINI_LIVE_MODEL`;
   audio, one user text turn, one tool response; anything else ends the session); a minute is held before it opens
   (`reserveSession`); it is billed what the model's `usageMetadata` reported, else its seconds since the setup at
   Gemini's estimate, ends at what the wallet pays for, and is charged once as `gemini-live` (`charges.charge`). Each
   socket is a session of its own: one resumed after Gemini's `goAway` opens a new one, by a new key. On the
   installation the order is the workspace's own Google key, the server's `LIVE_VOICE_GEMINI_KEY`, then the relay
   (`GeminiVoiceDeps.relay`, `paidBy: "wallet"`, worded `liveVoice.settings.geminiWallet`).
4. **The house phone line.** Service `phone-call`, served where the relay has `PHONE_SERVICE_URL` and
   `PHONE_SERVICE_SECRET` (`apps/server/src/routes/wallet-relay/phone.ts`). A call is sized and held as one on this
   server's own line is (§6): under the wallet's lock, at most an hour, refused with 402 under a minute. The calling
   service reports to the relay at one-use addresses (`phone-hooks/:id/:secret[/event]`,
   `phone-verify-hooks/:id/:secret`), mounted before the relay's bearer check, their secret compared with the hash
   its row keeps in constant time. Events are numbered per call (`wallet_relay_phone_events`); the report is charged
   once, by whoever claims `charged_at` (the house voice by `chargeCall`, GPT-Live as a metered `gpt-live` charge at
   `HOUSE_GPT_LIVE_NANO_USD_PER_MINUTE`), its hold taken or let go, and a charge the wallet refused lets the claim go
   and answers 503, so the calling service reports again. A person's own number shows only once verified through the
   relay by that installation (`wallet_relay_phone_verifications`). The relay reads a recording at the calling service
   and hands over its bytes, and a live take over goes through the relay's own audio socket (`phone/audio`, a ticket
   for one use): the calling service's address and token never leave the relay. The tables
   (`wallet_relay_phone_calls`, `…_events`, `…_verifications`, made by `EXTRA_COLUMNS`) belong to no tenant of the
   relay: they name the installation's workspace as `remote_org_id`, never `org_id`, and are forgotten after 30 days.
   On the installation the relay's line stands in where there is no `PHONE_SERVICE_URL` (an owner's own line still
   wins; `PhoneDeps.relay`, `ResolvedLine.via`); a call through it keeps the last relay event it applied
   (`phone_calls.relay_event_seq`, null on every other call) and a check its id at the relay
   (`person_phones.verify_relay_id`, `verify_relay_org`). The workers' `phoneRelayPoll` reads them every two seconds
   (`pollRelayPhoneCalls`): one indexed query first, so with nothing under way nothing is asked of the relay; each
   event is claimed by its number before it is applied as the calling service's own report would be; a call the relay
   doesn't know, or one with no answer past two hours and the hold's slack, ends as failed.

The take over's tickets live in the relay's memory, as GPT-Live's sideband does (§8.3): on more than one replica, a
ticket works only where it was issued.
