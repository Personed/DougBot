# doug-0088. Flexible Internal CRM Boards (Quadros + Contatos e Empresas)

- Status: Accepted
- Date: 2026-11-29
- Extends: [doug-0050-boards.md](./doug-0050-boards.md)
- Code:
  - DB & reset: `packages/db/src/schema/crm.ts` (`crm_companies`, `crm_contacts`), `packages/db/src/schema/kanban.ts` (`kanban_boards`, `kanban_lists`, `kanban_cards`, `kanban_card_activity`), `packages/db/src/schema/whatsapp.ts` (`whatsapp_chats.crm_contact_id`), `packages/db/src/client.ts` (`EXTRA_COLUMNS`), `packages/engine/src/workspace-reset.ts` (`RESET_ERASES`)
  - Engine & tools: `packages/engine/src/kanban-access.ts`, `packages/engine/src/kanban.ts`, `packages/engine/src/crm.ts`, `packages/engine/src/csv.ts`, `packages/engine/src/kanban-tools.ts`, `packages/engine/src/crm-tools.ts`, `packages/engine/src/tools/directory.ts`, `packages/engine/src/tools/run-policy.ts`, `packages/engine/src/notification-producers.ts`, `packages/engine/src/notifications.ts`, `packages/engine/src/notice-prefs.ts`, `packages/engine/src/push.ts`, `packages/engine/src/events.ts`
  - Server HTTP routes: `apps/server/src/routes/app/kanban.ts`, `apps/server/src/routes/app/crm.ts`, `apps/server/src/routes/app/whatsapp.ts`, `apps/server/src/routes/app/notifications.ts`, `apps/server/src/app.ts`, `apps/server/src/engine.ts`
  - Client & i18n: `packages/client/src/kanban/*`, `packages/client/src/crm/*`, `packages/client/src/api/http.ts`, `packages/i18n/src/{pt-BR,en}.ts`, `apps/mobile/src/features/i18n/keys.{pt-BR,en}.ts`
  - Web & Mobile UI: `apps/web/src/routes/org.$orgId.kanban*.tsx`, `apps/web/src/pages/{KanbanPage,KanbanBoardPage,WhatsAppPage}.tsx`, `apps/web/src/components/kanban/*`, `apps/mobile/src/features/kanban/*`, `apps/mobile/src/features/links/logic.ts`, `apps/mobile/src/lib/push-payload.ts`

## Context

`doug-0050-boards.md` gave every workspace free-form Trello-like boards inside Quadros, intentionally deferring typed fields, per-board privacy, tabular filtering/metrics, CSV exchange, CRM entities, and notifications. Workspaces using TALOS for commercial pipelines, customer onboarding, and internal support need structured deal/ticket tracking, shared contact/company records linked to WhatsApp conversations, and stale/WIP visibility — without bloating the workspace shell (`doug-0045-simple-mode.md`, keeping `LAB_OUT` unchanged).

## Decision

1. **Additive schema in `EXTRA_COLUMNS` only**: New tables (`crm_companies`, `crm_contacts`, `kanban_card_activity`) and additive columns (`kanban_boards.kind/fields/views/audience_*`, `kanban_lists.stage_kind/wip_limit/stale_after_hours`, `kanban_cards.values/stage_entered_at/archived_at/contact_id/company_id/links`, `whatsapp_chats.crm_contact_id`) live in Drizzle schema files and idempotent `EXTRA_COLUMNS` DDL (`packages/db/src/client.ts`). Numbered files in `packages/db/migrations/` are never added. Every new `org_id`-scoped table is classified in `RESET_ERASES` (`packages/engine/src/workspace-reset.ts`).

2. **Typed custom fields (13 types) with automatic cleanup**: Boards define typed `fields` (`currency`, `number`, `text`, `select`, `multi_select`, `date`, `datetime`, `email`, `phone`, `url`, `checkbox`, `person`, `contact`). Server validation (`validateCardValues`) enforces numeric finiteness, option membership, `email`, `phone`, ISO dates, workspace membership for `person`, org ownership for `contact`, and safe `http(s):` schemes for `url` (rejecting `javascript:`, `data:`, `vbscript:`). Removing a field definition from a board automatically prunes its key from every card's `values` JSONB.

3. **Per-board privacy ACL (`AccessDialog` / ADR 0151 rules)**: Boards default to `audience_mode = "everyone"` and also support `"people"` (`userIds` + `roleIds`, always including the creator) and `"owner"` (creator and workspace admins/owners only). `packages/engine/src/kanban-access.ts` enforces read/write/manage checks across HTTP endpoints, board listings, card search, CSV export/import, `@mention` notification delivery, agent tools via `runPerson` (`onBehalfOfUserId`), and CRM contact timelines. Audience updates emit audit event `kanban.board_audience_changed`.

4. **Shared Contacts & Companies directory + WhatsApp context**:
   - Under Quadros (`/org/$orgId/kanban?tab=contacts|companies`), workspaces maintain `crm_companies` and `crm_contacts`.
   - Duplicate detection matches lowercased `email`, normalized phone digits (`phoneDigits`), or exact `whatsapp_jid`, with configurable creation modes (`error` / 409, `merge`, `allow`).
   - `mergeCrmContacts` atomically repoints `kanban_cards.contact_id` and `whatsapp_chats.crm_contact_id`, fills missing contact metadata, merges tags, removes the absorbed record, and writes an audit entry.
   - `getCrmContact` assembles a unified timeline from linked WhatsApp chats (restricted to WhatsApp accounts the actor may access) and `kanban_card_activity` (strictly filtered to boards visible to the actor).
   - `whatsapp_chats.crm_contact_id` powers the CRM side panel in WhatsApp conversations with phone/JID suggestions and 1-click card creation.

5. **Funnel metrics, activity audit, soft archive, Table view & safe CSV**:
   - Lists carry optional `stage_kind` (`open` | `won` | `lost`), `wip_limit`, and `stale_after_hours`. Moving a card between lists refreshes `stage_entered_at`; all card creations, moves, field edits, comments, and archive transitions append immutable rows to `kanban_card_activity`.
   - Archiving sets `archived_at` (hidden from default board views, queryable via `includeArchived` or `archived=true`, restorable without data loss).
   - `searchBoardCards` provides server-side text, stage, label, member, stale, contact/company, and custom-field filtering plus sorting and pagination; `computeBoardAggregations` returns per-column counts, WIP exceedance flags, stale counts, and currency/number sums & averages, backing both Kanban cards and Table view (`?view=table`).
   - CSV export (`GET …/export.csv` and `GET …/crm/contacts/export.csv`) applies OWASP formula neutralization (`neutralizeCsvCell`: prefixes cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` with `'`), and shared RFC-4180 parsing (`parseCsvRecords`) drives imports.

6. **Templates without breaking Simple Mode**: `KANBAN_TEMPLATES` adds `sales_crm` (stages `open`/`won`/`lost`, currency `value`, `source`, `next_step`, `temperature`), `onboarding`, and `support` templates alongside the original templates (preserving exact payloads for legacy templates), accessible on Web and Mobile under Quadros without adding top-level navigation items to `LAB_OUT`.

7. **Safe agent tooling (`kanban` & `crm` groups) & notifications**:
   - Agent tools extend `kanban` (`get_board_card` untruncated, `search_board_cards`, `update_board`, `update_board_list`, `archive_board_card`, plus CRM/value params on `save_board_card`) and add `crm` (`crm_search_contacts`, `crm_save_contact`, `crm_search_companies`, `crm_save_company`, `crm_link_whatsapp`).
   - Agents never receive hard-delete tools (only `archive_board_card` soft archive), and all external CRM strings/URLs/WhatsApp chat labels returned to agents are enclosed in `untrustedBlock("crm", ...)` (`packages/engine/src/untrusted.ts`).
   - Card assignment emits `kanban_assigned` notifications (auto-resolved when unassigned); `@handle` comment mentions notify mentioned workspace members only if they can access the board.
   - Real-time `kanban.changed` events, `stage_entered_at`, and `kanban_card_activity` remain self-contained so downstream automation/summary consumers can subscribe without modifying `ROUTINE_EVENTS` or `ronda-changes.ts` here.

## Consequences

- Workspaces gain full CRM pipelines, custom fields, table view, contact/company directory, WhatsApp linking, CSV import/export, and per-board privacy while Simple Mode navigation stays unchanged.
- Both Web and Mobile remain backward-compatible with boards that define zero custom fields or default `"everyone"` privacy.
