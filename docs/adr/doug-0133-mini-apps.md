# doug-0133: Installable Mini-Apps from agent-made pages and Live Blocks

Status: accepted (2026-12-04). Adapted from OpenMausBot (Apache-2.0, Copyright 2026 Milind Soni and OpenMausBot contributors).

## Context

Agents frequently build interactive pages, calculators, dashboards, and utilities inline in chat using HTML Live Blocks (`show_block` with `html`) or HTML Drive artifacts (`create_artifact` with `kind: "html"`). While those cards work well inside a conversation, users also want to keep useful tools in a dedicated workspace library ("Mini-apps"), re-open them in a standalone window outside the chat, pin a known-good revision, add them to their computer's desktop or launcher via the Electron app, and let interactive mini-apps persist per-user state or query the workspace's connected apps safely without ever handling tokens or credentials on the client.

OpenMausBot (`milind-soni/OpenMausBot`, Apache-2.0) established a proven architecture for installable local apps (`server/local-apps/*`, `server/routes/local-apps.ts`, `server/routes/bot-page-rpc.ts`, `src/components/published-apps/*`, `electron/app-install/*`, and `electron/local-app-windows.mjs`). Rather than inventing an incompatible model from scratch, we adapt OpenMausBot's design to TALOS's multi-tenant PostgreSQL engine, sandboxing primitives, design system, and Electron security boundary.

## Decision

### 1. Multi-tenant PostgreSQL persistence (`EXTRA_COLUMNS` + `workspace-reset.ts`)

Four tenant tables scoped by `org_id` are added idempotently via `EXTRA_COLUMNS` (`packages/db/src/client.ts`) and typed in `packages/db/src/schema/local-apps.ts`, without numbered Drizzle migrations:

- `local_apps` (composite PK `(org_id, id)` so each workspace can independently hold fixed starter IDs as well as saved apps `la_<16 chars>`): tracks display name, optional icon, originating `agent_id` / `channel_id` / `thread_id` / `artifact_id`, `owner_user_id`, `sample`, `pinned_rev`, and manifest (`uses`).
- `local_app_versions` (composite PK `(org_id, app_id, rev)`, cascading from `local_apps`): stores self-contained HTML snapshots (bounded to 512 KB), optional `source_version`, and declared `uses` per revision. No `blob_key` is stored, so mini-apps remain lightweight, survive deletion of the source conversation or artifact, and keep workspace reset Storage invariants simple. Up to 20 revisions are retained per mini-app alongside any `pinned_rev`.
- `local_app_removed_starters` (composite PK `(org_id, starter_id)`): records starter sample apps dismissed by an organization so lazy seeding never re-creates them.
- `local_app_states` (composite PK `(org_id, app_id, user_id, key)`): per-user, per-app JSON state accessible via RPC.

All four tables are registered in `RESET_ERASES` (`packages/engine/src/workspace-reset.ts`).

### 2. Follow source updates and starter samples

- Saving an HTML Live Block (`kind === "block"` with `html`) or HTML artifact (`kind === "html"`) is idempotent per `(org_id, artifact_id)`. When `updateArtifact` produces a new HTML version, `syncLocalAppFromArtifact` snapshots a new mini-app revision automatically.
- New workspaces lazily receive four self-contained offline HTML starter apps adapted from OpenMausBot (`ledger.html`, `cohorts.html`, `fleet.html`, `bigtable.html`) bundled directly via text imports. Deleting a starter records its ID in `local_app_removed_starters`.

### 3. Sandboxed execution and secure server-side RPC bridge

- Every mini-app frame renders under `isolatedPage` (`sandbox="allow-scripts allow-forms"`, opaque origin, `PAGE_CSP` with `default-src 'none'`).
- A lightweight injected `window.talos` bridge (with `window.agentes` block-kit compatibility) forwards RPC requests via `postMessage` to the authenticated host page, which posts to `POST /api/app/organizations/{orgId}/local-apps/{appId}/rpc`:
  - **Sample apps** are denied all RPC access.
  - **State methods** (`talos/state/get`, `talos/state/set`, `talos/state/keys`) store per-user JSON state and reject secret-looking keys or credential patterns (`SECRET_NAME` and `redactCommon`).
  - **Connector methods** (`talos/connectors/list`, `talos/connectors/call`) never return tokens, headers, or `serverUrl`. Calls require:
    1. Explicit `<connector>:<tool>` declaration in the active version's `uses` manifest.
    2. An active team connection (`owner_user_id IS NULL`) or the calling user's own personal connection (`owner_user_id = userId`)—never another member's personal connection.
    3. Agent scope grant verification when the mini-app originated from an agent (`grantedScopeKeys`).
    4. Write tools require recent user click engagement (`engaged === true`) inside the frame; sensitive/destructive/open-ended tools (delete, send, pay, publish, deploy, merge, raw SQL/GraphQL) are always refused so mini-apps never bypass human approvals.
    5. Per-app and per-connector rate limiting, payload/result size truncation (`fitResult`), upstream timeout, secret masking on outputs and errors (`maskValues` + `redactCommon`), and `audit_log` recording (`local_app.rpc`).

### 4. Standalone windows and Electron desktop integration

- Web route `/local-app/$orgId/$appId` renders the mini-app full-bleed outside the chat shell (`LocalAppWindowPage`).
- In `apps/desktop`, the main window invokes `localAppOpenWindow`, `localAppInstall`, `localAppUninstall`, `localAppAddToDesktop`, `localAppRemoveFromDesktop`, `localAppListInstalled`, and `localAppCleanup` through the existing `this_mac` bridge without changing `main-window.cjs` globals beyond adding `localApps: true` on `window.__agentesDesktop`.
- Standalone Electron `BrowserWindow` instances share the authenticated session, restrict navigation to their own `/local-app/<orgId>/<appId>` URL, and use a dedicated frozen sandboxed preload (`local-app-window.cjs`). Deep links use `talos://app/<orgId>/<appId>?window=1`, and OS launchers / Desktop shortcuts track an ownership marker (`X-TALOS-LocalApp`) so cleanup never touches user files.

### 5. Default-off feature flag (`LOCAL_APPS`)

- Mini-Apps are disabled by default behind `LOCAL_APPS` (`false` in `packages/config/src/schema.ts`). When off, `GET /api/app/auth-config` reports `localApps: false`, all `/api/app/organizations/{orgId}/local-apps*` routes return `404`, and the web UI hides "Save as app", the Mini-apps catalog navigation entries, and workspace tool toggles while rendering a disabled empty state on direct `/org/$orgId/apps*` or `/local-app/*` visits.

## Consequences

- Agents and users gain installable, versioned, sandboxed workspace Mini-Apps that persist independently of chat threads.
- Connected apps can power interactive dashboards and internal tools safely on the server without weakening TALOS's credential or tenant isolation guarantees.
- Existing `main-window.cjs` preload security guarantees (`verify-preload.ts`) and 14-locale static checks (`packages/i18n/test/locales.test.ts`, using feature-local copy in `apps/web/src/components/local-apps/words.ts` like Marketplace) remain intact.
