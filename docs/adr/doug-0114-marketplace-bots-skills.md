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
  - **Direct chat tools**: `publish_bot_to_marketplace` and `publish_skill_to_marketplace` are built-in Marketplace tools grouped under `"marketplace"` and listed under `ELSEWHERE` in `run-policy.ts` (refused in routines, routine-fed runs, and widget runs). On execution they enforce `ownWords(ctx)` (refusing indirect prompt injection after outside reads or third-party messages) and `hiddenTools` (`"marketplace"` disabled in workspace settings).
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
- **Apps:** the web Marketplace has a Times tab (Teams in English, apart from the Operações category) (`OperationCard`, `OperationDialog`: the team, each member's skills and routines in the reader's words, the apps it works with by name and logo, the project's name and the handle it gives). The phone keeps its Marketplace as before until it gets the same screen.
