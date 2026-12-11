# doug-0151: The Marketplace feed, one catalog for every server

Status: accepted, 2026-12-07. This instance's own. Extends docs/adr/doug-0114-marketplace-bots-skills.md.

## Context

The Marketplace (doug-0114) has two sources: the curated items built into the image (`builtin-…`) and what a
workspace published on its own server (`listing-…`). A new curated bot reaches a server only when that server updates
its image, and a bot someone publishes on a self-hosted server never leaves it. People on agentes.chat Cloud and on
their own servers should see new items as soon as they exist, without anyone touching the repository.

## Decision

**One signed feed on TALOS's site.** The server that sets `MARKETPLACE_FEED_SERVE=on` (talos.app) serves
`GET /api/marketplace-feed/v1/feed`: `{body, signature, keyId}`, the body a base64 JSON `{format: 1, issuedAt, revision,
items[]}` signed with Ed25519 by `MARKETPLACE_FEED_SIGNING_KEY` (`signFeed` in
`packages/engine/src/marketplace/feed.ts`). The items are what its operator approved (`marketplace_feed_items`).

**Every other server reads it.** `MARKETPLACE_FEED_URL` (TALOS's site by default in production, `off` elsewhere and
in tests) is read every hour, ten minutes after a failure, by the workers' `marketplaceFeed` tick, one replica at a
time (`instance_marketplace_feed.due_at` claimed by an update). The signature is checked against
`MARKETPLACE_FEED_PUBLIC_KEY` (default `TALOS_FEED_PUBLIC_KEY`, built in), and a feed older than the one kept is
refused (`stale`), so an old copy can't take items back. What it holds is kept in `marketplace_feed_remote`
(`refreshMarketplaceFeed` in `feed-client.ts`). A bad signature, an invalid body or an unreachable site keeps the last
good copy. The serving server reads its own database (`kind: "local"`), never itself over HTTP.

**Feed items are a third source.** They show in the catalog as `feed-<id>` with `source: "feed"` and the visibility
`public` ("Comunidade"), are imported like any item and carry the same stamp (`marketplaceSource.itemKey`). A newer
version in the feed reaches what was imported through the existing three-way sync (`runMarketplaceFeedItemSync`),
which keeps every local change.

**Sending a listing.** A workspace's own listing can go to every server: "Enviar para todos os servidores" on its
details (`POST …/marketplace/listings/{id}/feed`, its publisher or `manage_agents`). The listing gets a random key
(`marketplace_listings.feed_key`); the feed's server keeps only its hash (`feedKeyHash`), so the same key sends later
versions and nobody else can replace the item. The content is checked again where it lands (`checkFeedContent`:
sizes, no secrets, no reserved author). A newer version of a listing sent before is sent again by the outbox
(`marketplace.feed_submit`). Its state comes back on each read of the feed (`feed_submission`: pending, approved,
rejected with the reviewer's note, superseded by a newer send). The public intake is
`POST /api/marketplace-feed/v1/submissions` and `…/submissions/status`, rate limited per address, the queue capped at 500.

**A person approves every item.** Nothing reaches the feed on its own. The operator API (ADR 0056) reviews under
`/review/marketplace-feed/*` (submissions to approve or reject with a note, items to withdraw or restore), which the
read-only token can't reach. An approval bumps the item's version and makes the next read due.

## Consequences

- New curated items ship by approving them, not by releasing an image. The built-in items stay as they are.
- A self-hosted server reaches TALOS's site once an hour. `MARKETPLACE_FEED_URL=off` turns it off.
- The signing key lives only on TALOS's site. Changing it needs a new `MARKETPLACE_FEED_PUBLIC_KEY` on every server
  or a new built-in default, so it is kept in the vault and never rotated casually.
- The feed is public: what it holds was approved to be seen by anyone.

## Addendum 2026-12-09: live at once, signed by the person, one step

The review queue had no screen anyone opened, so nothing sent ever reached the feed. The owner asked that any person,
on TALOS's own servers or their own, can put a bot or a skill in the shared Marketplace and have it show up for
everyone, with their name and what it does.

- **Automatic review by default.** `MARKETPLACE_FEED_REVIEW` (`auto`, the default; `people` keeps the queue above): a
  submission that passes `checkFeedContent` (sizes, no secrets, no reserved author) is approved in the same
  transaction (`receiveFeedSubmission` with `review`), and the signed copy the site keeps for a minute is dropped, so
  the next read has it. A person still withdraws any item through the operator API, and a withdrawn item's next
  version waits for a person: an author can't put back what was taken down. The rate limits per address stay.
- **Seen soon.** The sending server makes its own read of the feed due at once (`feedReadSoon` after an approved send);
  every other server reads it within the hour, whatever version it runs, as long as it reads the feed at all.
- **The person's name.** A listing published without an author is signed with the publisher's name, the workspace's
  only when the person has none (`defaultAuthorName`). The publish dialog shows "Assinado por" with it, editable; the
  cards show "Por …" beside the description.
- **One step.** "Quem pode ver" offers "Todos os servidores TALOS" where the server reads the feed
  (`GET /api/instance` `marketplaceFeed`): published public here, then sent. If the feed doesn't answer, the listing
  stays here and its details send it again.
- **Not twice.** A workspace that sees the listing itself doesn't also see the feed's copy of it, unless it installed
  that copy.

Automatic updates still follow a new version of an item to its installs (§ above). With no person in between, an
author's later version reaches those installs as their first did; withdrawing the item stops that.
