# doug-0074: A connector before the browser, and the social connectors of our own

Status: accepted (2026-11-27) · This instance's own · Ports ADR 0216 and the built parts of ADR 0170 from the original
project · Builds on docs/adr/doug-0039-connect-and-continue.md and docs/adr/doug-0072-connectors-via-talos.md

## Context

People ask an agent to "log in to my Meta Business" or "post this on Instagram" and the agent opens the site in its
browser, even where the workspace connects the service in one click. The original project decided, in ADR 0216, that
the first browser open of such a site suggests the connector instead, and in ADR 0170 it built connectors of its own
for the services Composio signs in to only with a key or an app of ours: Telegram, X, Threads, Meta Ads and TikTok.
This instance diverged before both landed.

## Decision

1. **ADR 0216 as written** (copied in, `0216-a-connector-before-the-browser.md`): `CONNECTOR_SITES` and
   `CONNECTOR_NAMES` in `packages/engine/src/connectors/sites.ts`, `browserFirst`/`browserOpens` in
   `packages/engine/src/tools/connector-first.ts`, called by the Tool Gateway beside `connectorFirst`. It reuses what
   is here: the way in is the same `wayIn` as for a key (the agent's tools, `request_permission`, or
   `offer_connect_app`'s card), and Instagram, Facebook and the rest of Composio's apps count as connectable because
   this instance reaches them through TALOS's relay (doug-0072). Nothing new for `request_connection` (doug-0039): a
   person who accepts the card connects, and the agent's next try finds the tools.
   - Here, `CONNECTOR_NAMES` is read after the presets' own `aliases` in `catalogConnector`.
   - TikTok Ads (TikTok for Business' own MCP server) joins the presets as `tiktok-ads`, with `ads.tiktok.com` among
     the sites, so "TikTok Ads Manager" leads to it.
2. **ADR 0170's connectors** (`packages/engine/src/connectors/native/*`): Telegram (a bot token, no app), X, Threads,
   Meta Ads and TikTok (each needs the server's own developer app, `CONNECTOR_X_*`, `CONNECTOR_THREADS_*`,
   `CONNECTOR_META_ADS_*`, `CONNECTOR_TIKTOK_*`, set as `docs/social-apps-checklist.md` says), the Meta callbacks and
   the signed media link in `apps/server/src/routes/webhooks.ts`, Telegram's polling and purge on the workers, and the
   per-call monthly US$ limit (`organizations.limit_connector_nano_usd`, `connector_usage_days.cost_nano_usd`, X
   priced per call, ADR 0079's operator limits).
   - Tables and columns through `EXTRA_COLUMNS` (`packages/db/src/client.ts`), not the original project's migrations
     0311 and 0316. `telegram_updates` is in `RESET_ERASES`.
   - Without a vendor's app, X, Threads and TikTok show as "needs an app" on a self-hosted server; Meta Ads keeps the
     preset (Meta's own MCP server, still "Em breve" here) until the server has its Meta app.
   - Instagram and Facebook Pages stay on Composio (through the relay), as ADR 0170 says.

## What was left out

- The original project's later store redesign of Add connector, and its fix for MCP OAuth discovery on path issuers
  (Meta Ads' MCP server): Meta Ads' preset stays "Em breve" here.
- The per-locale `.source.json` catch-up beyond the keys these connectors use.

## Consequences

- One extra tool call the first time an agent reaches for a connectable service's site in a conversation.
- X, Threads, Meta Ads and TikTok need their apps registered at each vendor (and Meta's and TikTok's app reviews) before
  anyone can connect them; Telegram works at once.
