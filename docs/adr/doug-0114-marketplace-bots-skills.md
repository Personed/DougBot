# doug-0114: Marketplace of Bots and Skills

Status: accepted (2026-12-03)

## Context

Teams adopting TALOS often want ready-to-use specialist agents and repeatable skills without drafting standing instructions, initial knowledge, and skill files from scratch. They also build valuable bots and skills inside a workspace and want to share them inside their organization or across workspaces on the same instance.

At the same time, TALOS enforces strict workspace isolation, role-based editing boundaries, credential guardrails, and protected house material rules (`docs/adr/doug-0063-protected-house-material.md`). The marketplace must fit these guarantees without adding numbered Drizzle migrations or exposing protected material.

## Decision

### 1. Goals and Core Flows

- **One-click bot import**: Importing a bot creates a real agent in the target workspace with its name, handle (automatically deduplicated on collision, e.g. `maia` to `maia-2`), role, appearance, standing instructions, curated or published knowledge items (`context_items`), and bundled skills enabled for that agent.
- **Targeted skill import**: Importing a skill installs or reuses the skill in the workspace and optionally assigns it to 0, 1, or N agents chosen by the caller. Re-sending an already enabled skill to an agent is idempotent.
- **Workspace and instance publishing**: Managers can publish a workspace bot or team skill to the marketplace with either `org` visibility (visible only inside the publishing workspace) or `public` visibility (visible to every workspace on the instance).
- **URL-safe item identifiers**: Marketplace items use `builtin-bot-<slug>`, `builtin-skill-<slug>`, and `listing-<uuid>` so every identifier is safe in URL path segments without colons or escaping issues.

### 2. Schema and Lifecycle

Two tenant-owned tables are defined in `packages/db/src/schema/marketplace.ts` and created idempotently through `EXTRA_COLUMNS` in `packages/db/src/client.ts`:

- `marketplace_listings`: Stores published workspace bots and skills (`org_id`, `kind`, `slug`, `name`, `summary`, `description`, `category`, `tags`, `visibility`, JSONB `payload`, `author_name`, source references, `created_by_user_id`, `install_count`, timestamps). Unique on `(org_id, kind, slug)`.
- `marketplace_installs`: Audit and adoption ledger for every bot or skill import (`org_id`, `item_key`, `kind`, `listing_id`, `agent_id`, `skill_id`, `target_agent_ids`, `installed_by_user_id`, `created_at`).

Both tables carry `org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE` and are registered in `RESET_ERASES` (`marketplace_installs` before `marketplace_listings`) in `packages/engine/src/workspace-reset.ts` so a workspace reset clears them cleanly.

### 3. Permissions and Personal-Skill Fallback

- **Catalog read**: Requires `read` permission in the workspace. Returns only `editableAgents` for which `editsAgent(agent, actorId, membership)` holds, and hides private agents (`!seesAgentDetails`) from `installedAgentId` and `assignedAgentIds`. Aggregate `installCount` queries are scoped to curated items and `public` listings (plus current-org installs for `org` listings).
- **Bot import**: Requires `create_agents`. When attaching bundled skills:
  1. Reuse an existing active team skill matching the slug if one exists.
  2. Otherwise, if the actor has `manage_agents`, install the bundled skill as a team skill.
  3. Otherwise, reuse or install the bundled skill as the actor's personal skill (`ownerUserId = actorId`, with `autoEnablePersonal: false`).
  - Restoring a soft-deleted skill via marketplace passes `resetDeletedAssignments: true` to `saveSkill` so prior `agent_skills` assignments stay disabled and `defaultForNewAgents` resets to `false` unless explicitly specified.
  - Imported knowledge is stored with `createdByKind = "job"`, `evidence = [{ type: "app", ref: itemId, at }]`, and a non-empty `subject` (`title` or leading `content`). Every imported `"rule"` item (whether from curated bots or listings) is converted to `"lesson"` so it stays retrievable via `retrieveForRun` without elevating into standing person permissions via `rulesForPerson`, and marketplace-seeded items remain excluded from `shareAcrossAgents` consolidation so repeated bot imports never lose pins or leak across unrelated workspace agents.
- **Skill import**: Requires `read`. Every requested target agent is validated up front against `orgId`, active status, and `editsAgent(agent, actorId, membership)` before any write occurs.
  - Explicitly requesting a team skill (`personal: false`) without `manage_agents` is refused with `ForbiddenError`.
  - When `personal` is omitted and the actor lacks `manage_agents`, an existing active team skill with the same slug is reused when available. Otherwise a personal skill is installed for the actor with `autoEnablePersonal: false`.
  - Restoring a soft-deleted skill via marketplace passes `resetDeletedAssignments: true` so pre-deletion `agent_skills` assignments and `defaultForNewAgents` do not silently revive.
  - `defaultForNewAgents` is applied only for team skills managed by someone with `manage_agents`.
- **Publishing and deleting**: Any workspace member with `read` permission can publish eligible bots and skills from the compact Agent profile (`LabProfile`), Bot Settings (`MarketplaceCard`), Agent `Mais ações` menu, Skill details sheet (`SkillSheet`), Marketplace, or directly in chat (`publish_bot_to_marketplace`, `publish_skill_to_marketplace`). In the default glass UI (`LabShell`), Marketplace sits on the right `PageRail` (hidden automatically when `hiddenTools` includes `"marketplace"`):
  - **Bot publishing & preview**: Requires `seesAgentDetails(agent, actorId, membership)` per ADR 0085 (any member who talks to or edits the bot can publish it; other people's private `owner` bots stay forbidden). Before publishing a bot, `GET /organizations/{orgId}/marketplace/publish-preview/bot/{agentId}` computes the exact publishable snapshot and the publish dialog blocks submission until the preview loads without error.
  - **Skill publishing**: Any member can publish team skills (`ownerUserId = null`) or their own personal skills (`ownerUserId = actorId`), exporting only the skill markdown (`description`, `body`, `metadata`) without attached files. Publishing another person's personal skill is still refused (`marketplace.personal_skill`).
  - **Direct chat tools**: `publish_bot_to_marketplace` and `publish_skill_to_marketplace` are built-in Marketplace tools grouped under `"marketplace"` and listed under `ELSEWHERE` in `run-policy.ts` (refused in routines, routine-fed runs, and widget runs). On execution they enforce `ownWords(ctx)` or a card the person approved (see the addendum of 2026-12-10: after outside reads or third-party messages, the call asks the person instead of publishing) and `hiddenTools` (`"marketplace"` disabled in workspace settings).
  - **Deleting**: Deleting a listing requires either `manage_agents` or being the listing's `createdByUserId`, and is strictly scoped to the listing's own `orgId`.

### 4. Safeguards

- **Protected house material (`docs/adr/doug-0063-protected-house-material.md`)**:
  - Built-in catalog bots and skills are 100% original and never copy protected house templates or client details.
  - Publishing refuses any agent with `houseTemplate !== null` or `isRightHand(agent)`, refuses any skill with `houseSkill !== null`, refuses publishing another person's personal skill (`marketplace.personal_skill`), and refuses the reserved curated author name `"TALOS"` (`marketplace.reserved_author`).
- **Private memory and secret filtering**:
  - Publishing refuses bots whose standing instructions match `looksLikeSecret`, skills whose joined metadata or body match `looksLikeSecret`, and listing metadata (`name`, `role`, `summary`, `description`, `tags`, `authorName`) matching `looksLikeSecret`.
  - When previewing or publishing a bot, only active, non-superseded, `scopeType = "agent"`, non-playbook, empty-`channelIds`, `trust = "high"`, non-disputed knowledge items and team non-house skills free of `looksLikeSecret` (checked across joined title/content and skill fields) are included. Person-scoped, channel-bound, playbook, low-trust, disputed, secret-like, personal, and house items never leave the workspace.
  - When importing a bot, knowledge items are defensively checked with `looksLikeSecret` (across joined title/content) before insertion into `context_items`.
- **Multi-tenant isolation**:
  - Catalog reads expose only curated built-ins, the current workspace's own listings, and listings explicitly marked `public`.
  - Listings from another workspace with `visibility = "org"` cannot be viewed, imported, or deleted outside their owning workspace.

## 5. Versioning, Provenance Stamping & Safe 3-Way Hash Updates (Adapted from OpenMausBot)

- **Schema & Stamping via `EXTRA_COLUMNS` (`packages/db/src/client.ts`, `packages/db/src/schema/marketplace-stamp.ts`)**:
  - `marketplace_listings`: `version` (`integer`, default `1`) and `release_hash` (`text`, SHA-256 of canonical released parts).
  - `marketplace_installs`: `version`, `release_hash`, `part_hashes` (`jsonb`), and `synced_at`.
  - `agents.marketplace_source` & `skills.marketplace_source` (`jsonb`, added via idempotent `EXTRA_COLUMNS`, zero numbered Drizzle migrations): stores provenance (`itemKey`, `listingId`, `source`, `sourceName`, `authorName`, `visibility`, `version`, `releaseHash`, `autoUpdate`, `installedAt`, `syncedAt`, `lastSync`) alongside per-part `{ r, w }` SHA-256 pairs:
    - Bots (`name`, `description`, `instructions`, `skills`, `knowledge`) plus `releasedSkillSlugs`, `bundledSkills` per-slug `{ skillId, description, instructions }` pairs, and tracked `knowledgeItemIds`.
    - Standalone and bundled skills (`name`, `description`, `instructions`).
  - Internal `r`/`w` digests and `releaseHash` stay server-side only (`marketplaceOriginForAgents`, `marketplaceOriginForSkills`) and are never serialized to clients. HTTP responses expose only `MarketplaceOrigin` (`status`: `"up_to_date" | "update_available" | "source_removed"`, `installedVersion`, `latestVersion`, `customizedParts`, `pendingUpdateParts`, `conflictingParts`, `autoUpdate`, `lastSync`).
- **3-Way Safe Merge Rule**:
  - Adapted from `milind-soni/OpenMausBot` (`docs/org-library.md`, `server/package-parts.ts`, `server/org-library-releases.ts`, `server/package-import.ts`, Apache-2.0; credited in `NOTICE`):
    - `r` = canonical hash of the part as last released to this installation; `w` = canonical hash as last written locally.
    - A part updates if and only if **both** `sha256(newReleasePart) !== r` (publisher changed it) **and** `sha256(currentLocalValue) === w` (workspace has not customized it locally).
    - Customized parts retain their local value and keep their old `{ r, w }` pair intact across `v2 -> v3+` releases, so future upstream changes continue to respect the conflict until explicitly reverted to `w`.
    - Bundled skills turned off locally (`agent_skills.enabled = false`) or detached/deleted are never re-enabled or recreated during sync; pre-existing unrelated workspace skills and local memories are never overwritten.
- **Version Publishing, Auto-Sync & Explicit Sync (`packages/engine/src/marketplace/sync.ts`, `apps/server/src/routes/app/marketplace.ts`)**:
  - Publishers and agent managers increment an existing listing via `POST /organizations/{orgId}/marketplace/listings/{listingId}/versions` (`version + 1`), which enqueues the outbox job `marketplace.sync_listing` (`packages/engine/src/jobs.ts`).
  - The outbox worker safely propagates the release across open workspaces (`openOrg`) for installs with `autoUpdate: true` matching visibility (`public` or same `orgId`).
  - Editors and skill managers can inspect provenance/customization status and trigger explicit syncs (`POST .../agents/{agentId}/sync`, `POST .../skills/{skillId}/sync`, `POST .../sync`) or toggle `autoUpdate` (`PUT .../auto-update`) across Web (`MarketplaceCard`, `LabProfile`, `AgentHero`, `Skills`, Marketplace detail dialogs) and Mobile (`AgentSettingsScreen`, `SkillsScreen`).

## Addendum 2026-12-07: Operations, a whole team in one click

People who run a product with agents end up with the same shape of team for each project: one agent that leads and one per area (planning from feedback, research and metrics, social, video and creative, finance), each with its routines, the person deciding only what matters. Building that by hand is six agents, a dozen routines and a sidebar category per project. The Marketplace now offers it as one item.

- **An operation is curated data, not a new kind of listing.** `OPERATIONS_PACK` (`packages/engine/src/marketplace/operations-seeds.ts`, shapes in `operation-types.ts`) holds the operations and the bots and skills they need. Those bots and skills are ordinary curated entries, merged into `catalogForLocale`, so each keeps its stamp, its three-way updates (§5) and its import alone. The catalog lists operations (`MarketplaceCatalogView.operations`, ids `builtin-operation-<slug>`) and keeps their bots out of the Bots tab, which stays the agents that make sense alone. Publishing operations from a workspace is not offered yet.
- **Installing** (`installMarketplaceOperation`, `POST /organizations/{orgId}/marketplace/operations/{itemId}/install`, `create_agents`): the person names the project. Each member is `importMarketplaceBot` with the project's name (`PKMS Gerente`) and handle (`<projectSlug>-<key>`, the project's part at most `PROJECT_SLUG_MAX` letters, cut at a word, a taken one made free as any import). A failed member archives the ones made, so no half team stays. The others report to the lead (`agents.reports_to_agent_id`). Each member gets the team's playbook pinned in its memory with the real handles (a `fact` with app evidence, like an import's knowledge). Routines go to each agent's DM, paused unless the person asked to start now, and paused anyway past the workspace's routine cap (`pausedRoutines`), since they would only fail before the accounts are connected. The installer gets a sidebar category with the project's agents (`SidebarView.folders`) while they have room for one. Audit `marketplace.operation_installed`.
- **The first operation is "Piloto Automático"** (Autopilot): Gerente, Planejador, Métricas, Social, Vídeos and Financeiro, with seven new skills. All copy is original, in Portuguese and English, under the same checks as every curated item (no secret, no semicolon or em dash).
- **Apps:** the web Marketplace has a Times tab (Teams in English, apart from the Operações category) (`OperationCard`, `OperationDialog`: the team, each member's skills and routines in the reader's words, the apps it works with by name and logo, the project's name and the handle it gives). The phone has the same screen since the addendum of 2026-12-09.

## Addendum (2026-12-09): the Marketplace on the phone

The phone had no Marketplace: what the online feed brings (doug-0151) and the Doug team's highlight (doug-0051) reached only the web and the desktop app. It now has the screen, pushed from Ferramentas (tool key `marketplace`, the web's, so an admin's `hiddenTools` hides it too).

- **Same catalog, same words.** The screen reads `GET …/marketplace` and the Doug team's answer as the web does. The Marketplace's words (`marketplaceWords`, `categoryName`) and its search (`searchItems`, `handleExample`) moved to `packages/client/src/lib/marketplace-words.ts` and `marketplace-view.ts`, which the web re-exports, so both apps say and find the same.
- **What it does.** Search, the tabs Todos, Times, Bots and Skills, the Doug team first (its missing agents, or its away card while the server can't open the texts), then each team installed for a named project (a sheet), each bot imported in one press with its defaults (its conversation one press away), each skill sent to the bots picked in a sheet. Who may not create agents reads it without those buttons, as on the web. Publishing, a listing's details and its sync stay on the web.
- **Where.** `apps/mobile/src/features/marketplace/*` (`MarketplaceScreen`, `sheets.tsx`, the pure `logic.ts`), route `app/(app)/marketplace.tsx`; its harness fixtures in `apps/mobile/harness/areas/marketplace.ts`; held by `apps/mobile/test/features/marketplace.test.ts`.

## Addendum (2026-12-10): a bot or a skill shared by link

People want to hand one bot or one skill to someone else the way other agent apps do: a link that opens a page anyone can read, with a button that adds it. The Marketplace's listing already is that snapshot (checked when published: no private memory, no personal or house skill, nothing secret-like), so a link is a listing's.

- **The link.** `marketplace_listings.share_id` (`EXTRA_COLUMNS`, unique): 16 random bytes in base64url, at `<PUBLIC_URL>/s/<shareId>`. Its publisher or an agent manager makes it (`POST …/marketplace/listings/{listingId}/share`, audit `marketplace.shared`) and ends it (`DELETE` the same, `marketplace.unshared`); a new one after an end is a new address. "Copiar link" on a bot or a skill (`POST …/marketplace/share` with `agentId` or `skillId`, `shareMarketplaceSource`) takes the newest listing of it the person may change, publishes a version first when the bot or skill changed since, or publishes it with `org` visibility when there is none, so the link always shows what it is now. All in `packages/engine/src/marketplace/share.ts`.
- **Who reaches it.** The page reads `GET /api/app/marketplace-share/{shareId}` with no session (rate limited per address, `SHARED_ITEM_PER_IP`): name, author, summary, the instructions or the skill's text, the bundled skills' names and descriptions, how many memories and installs. Never the workspace, its people or its ids. A closed workspace's links stop answering (`openOrg`). An `org` listing stays out of other workspaces' catalogs; only the link's id reaches it, never the listing's own (`reachableListing` in `listing-reach.ts`).
- **Adding it.** `POST …/organizations/{orgId}/marketplace/shared/{shareId}/import` is the Marketplace's own import with the link (`ImportMarketplaceBotInput.shareId`), so permissions, handle choice, skill fallbacks and the stamp are the same. New versions reach what was added through a link while the link lives (`followedListing`, and `runMarketplaceListingSync` follows shared listings across workspaces); an ended link stops the updates.
- **Screens.** The page `apps/web/src/pages/SharedItemPage.tsx` (route `/s/$shareId`) in the sign-in's column: signed in, the person's workspaces where they may add it, then the bot's conversation or the skills page; signed out, sign in or create an account and come back. The server fills the page's title and preview tags for chat apps (`apps/server/src/http/shared-page.ts`). "Copiar link" sits on the agent's menu, its compact profile and its Marketplace card, on a skill's sheet, and on a listing's detail with "Parar de compartilhar" (`components/marketplace/ShareLink.tsx`). The phone opens the link in the browser for now.
- **Not yet.** A link reaches only the server it was made on: a person on another DougBot server signs in there or waits for the Marketplace feed (doug-0151).

## Addendum (2026-12-10): publishing from a conversation that read outside content

- **What went wrong.** The chat tools refused every call whose run was not the person's own clean request (`ownWords`), and told the agent to ask for "a new message". A conversation that relays outside content (an agent's reply built from the web, ADR 0117) marks every later run in it, so no new message there could ever confirm: a person who asked, answered "yes" on the agent's question and asked again stayed refused.
- **Decision.** Both tools are `sensitive`, with three marks in `packages/engine/src/marketplace/tools.ts`: `standingRule` lets the person's own clean request through with no card and no `why`, as before; anything else opens an approval card decided only by the person behind the run (`publisherApprovers`: `required`, no admin in their name; refused where nobody typed the request); `rememberTarget` returns null, so "Aprovar sempre" never keeps one. The card shows the name, the visibility and the summary (`describe`). An approved call publishes as whoever decided it (`ctx.approvedBy`); an agent that never asks (ADR 0173) has no card, so there the refusal points to the bot's settings or the skill's page.

## Addendum (2026-12-10): the public Marketplace

Most DougBots are a server of their own, and a link from a chat is often the first page of the site someone sees. The link's page opens onto every other bot and skill, which anyone can read without an account.

- **What it lists.** Everything the Marketplace offers every workspace: the built-in catalog, this server's listings made `public` while their workspace is open (`openOrg`), and the feed's listed items (doug-0151). Never an `org` listing, and never a link-only (unlisted) feed item. It is the same checked snapshot publishing made. A listing that went to the feed shows once. Everything is in `packages/engine/src/marketplace/public-catalog.ts` (`publicMarketplaceCatalog`, `publicMarketplaceItem`; item parts shared with a link's page through `itemPartsOf` in `share.ts`).
- **How it is read.** `GET /api/app/marketplace-public?locale=` gives the grid without instructions or skill bodies. `GET /api/app/marketplace-public/{itemId}` gives one item whole. Neither needs a session; both are rate limited per address, like a link. An item's id is the Marketplace's own (`builtin-…`, `feed-…`, `listing-…`, `PUBLIC_ITEM_ID`), so the built-in and feed items have the same address on every DougBot.
- **Screens.** `/marketplace` (`apps/web/src/pages/PublicMarketplacePage.tsx`) is a grid of cards with search, Bots/Skills and categories. `/marketplace/<id>` is a link's card and way in (`ItemCard`, `ItemPageFrame` in `SharedItemPage.tsx`). The person's own server comes first and opens `<their server>/marketplace/<id>`. Here, adding uses the Marketplace's own import routes. A link's page and an item's page end with "Mais no Marketplace" (`components/marketplace/PublicCard.tsx`). The site's bar and footer link to it.

## Addendum (2026-12-11): the grid for people signed in, an item's start for everyone else

- **The grid.** `/marketplace` and `GET /api/app/marketplace-public` are for people signed in (`requireUser` on the route, `requireSession` on the read; 401 otherwise). The site's bar and footer link to it only for them (`LandingBar`/`LandingFoot` `marketplace`), and so does "Mais no Marketplace" under an item.
- **An item's page.** `/marketplace/<id>` and a link's `/s/<shareId>` stay open to all. Someone not signed in gets only the start of the item's texts: its description, instructions and skill text, cut by the server (`previewOf`, `previewText` in `share.ts`: at most `PREVIEW_CHARS` and never more than 40% of the whole, at a paragraph or a word). The item carries `preview: true`. The page shows that start with "Entre para ler tudo" in place of "Ler mais". The whole text never reaches a browser without a session.
- **Not covered.** The Marketplace feed (doug-0151) still serves whole items to the servers that read it, at addresses anyone can request. Fetching them that way is deliberate work, not reading a page.
