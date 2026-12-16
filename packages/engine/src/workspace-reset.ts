import type { BlobStoreResolver } from "@talos/adapters";
import { and, type Database, eq, isNotNull, isNull, lte, notInArray, rowsOf, schema, sql } from "@talos/db";
import { type AgentDeletionDeps, eraseAgent } from "./agent-deletion";
import { unlinkTwin } from "./agent-twins";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { invalidateOrg } from "./cache";
import { ForbiddenError } from "./errors";
import { publishAgentsChanged, publishChannelsChanged, publishListChanged, publishOrgEvent } from "./events";
import { transcriptKey } from "./file-reader";
import { publishMachineAgentsChanged } from "./machines";
import { lockOrgMembers } from "./organizations";
import { enqueue } from "./outbox";
import { ensureRightHand } from "./right-hand";
import { closedRefusal, STANDING_COLUMNS } from "./standing";
import { keptFromDeletion, keptOrg } from "./workspace-deletion";

const { agents, channels, channelMembers, organizations, organizationMembers, rightHandSeats } = schema;

/*
 * Resetting a workspace (owners, with the proof deleting it takes; ADR 0201): it stays, with its plan, people, roles,
 * invitations, AI accounts, computers, connectors, Vault, WhatsApp numbers, approval portal clients and usage, and everything made in it goes at once, for good.
 * Then it starts over as a new one: the right hand, #general with everyone in it, and the onboarding. The `org.reset`
 * job does it; `organizations.reset_requested_at` says it is under way until the transaction that erases it clears it.
 */

/** The job that resets a workspace (`resetWorkspace`). */
export const ORG_RESET_JOB = "org.reset";

/** What a reset waits on, as a deletion past its date does (`keptFromDeletion`): evidence outlives it. */
const KEPT_COLUMNS = { ...STANDING_COLUMNS, deletionHoldAt: organizations.deletionHoldAt };

/**
 * Tenant tables a reset leaves as they are: the workspace's sandbox settings (its own settings are `RESET_PARTIAL`'s),
 * its people and how they join, their own settings there, AI accounts, computers, connectors, the Vault (people's own logins among them) and storage, usage
 * and the audit. `blobs` is a storage: the
 * erased files' bytes leave it through their store. `outbox` keeps only the jobs of `RESET_KEEPS_JOBS`.
 */
export const RESET_KEEPS = [
  "org_sandbox_settings",
  "organization_members",
  "organization_member_roles",
  "org_roles",
  "organization_invitations",
  "organization_invite_links",
  "organization_join_codes",
  "organization_join_code_events",
  "organization_join_requests",
  "approval_covers",
  "right_hand_brains",
  "right_hand_approvals",
  "person_usage_months",
  "feedback_files",
  "provider_credentials",
  "machines",
  "machine_accounts",
  "machine_provisioning",
  "machine_phones",
  "machine_connect_links",
  "machine_device_codes",
  "machine_rpc",
  // A computer's measurements are facts about the computer, kept with it (docs/adr/doug-0076-computer-calibration.md).
  "machine_calibrations",
  "connector_connections",
  "connector_tool_pins",
  "custom_tools",
  "oauth_clients",
  "oauth_states",
  "github_app_installations",
  "mail_accounts",
  "vault_connections",
  "vault_items",
  "vault_uses",
  "db_connections",
  "webhook_endpoints",
  "storage_configs",
  "storage_migrations",
  "app_grants",
  "app_tokens",
  // An integration app (ADR 0251) is the workspace's connection, like a connector: its channels go with the channels.
  "integration_apps",
  "oauth_app_requests",
  "blobs",
  "usage_records",
  "connector_usage_days",
  "composio_usage",
  "composio_usage_days",
  "audit_log",
  // The audit trail's signed checkpoints (docs/adr/doug-0152-auditable-ai-governance.md): they sign the kept trail.
  "audit_checkpoints",
  "operator_events",
  "outbox",
  // This instance's own (docs/adr/0201-resetting-a-workspace.md, addendum 2026-11-20): the live voice's key (a
  // credential) and its sessions (usage: the month's house-voice credits are summed from them, and hold no words); the
  // approval portal's clients, their links, their settings and the team's labels (the people outside the team, who
  // keep the address they were given).
  "live_voice_keys",
  "live_voice_sessions",
  // The house AI's calls (docs/adr/doug-0047-house-ai.md): usage, the month's credits are summed from them.
  "house_ai_uses",
  // Whether the Doug Wallet's low and empty notices were told (docs/adr/doug-0135-doug-wallet.md, addendum
  // 2026-12-06): the wallet and its balance outlive a reset, so what its people heard of it does too.
  "wallet_alerts",
  // `/reportabug`'s invitations (docs/adr/doug-0064-report-a-bug.md): who may report, as the workspace's invitations.
  "bug_report_invites",
  // Purchases agents declared before paying (docs/adr/doug-0080-instinct-mode.md): money's history, and what the owner's
  // rule compares a new purchase with.
  "instinct_purchases",
  "portal_clients",
  "portal_client_links",
  "portal_client_settings",
  "portal_labels",
  // Who blocked whom (docs/adr/doug-0120-report-and-block.md): about people, who stay.
  "user_blocks",
  // External meeting usage and STT ledger (docs/adr/doug-0126-meeting-bot.md): quotas survive workspace resets.
  "meeting_usage",
  // The AI management system's evidence (docs/adr/doug-0152-auditable-ai-governance.md, part 2): impact assessments,
  // access reviews and the incident register outlive a reset, as the audit trail they point at does.
  "ai_impact_assessments",
  "access_reviews",
  "access_review_items",
  "ai_incidents",
  "ai_incident_audit_links",
] as const;

/**
 * Tenant tables a reset keeps, with what pointed at the work it erases taken out in its transaction (ADR 0201,
 * addendum 2026-11-20): the workspace's settings without its Doug team, so the onboarding makes one again; each
 * WhatsApp number, connected still, with no agent answering it.
 */
export const RESET_PARTIAL = ["organization_settings", "whatsapp_accounts"] as const;

/**
 * Jobs a reset leaves waiting: their rows are the kept tables' (people's email, the plan, usage, join requests,
 * connectors, the Vault, computers, storage). Every other job of the workspace still waiting was for something it
 * erases, and goes with it: run later, it would find nothing, or make again what was erased.
 */
export const RESET_KEEPS_JOBS = [
  "email.send",
  "plan.waiting",
  "usage.person_limit",
  "usage.cap_reached",
  "join_request.file",
  "connector.forget_accounts",
  "vault.sync",
  "machine.tasks_offline",
  "storage.migrate",
  "feedback.send",
] as const;

/**
 * Tenant tables whose rows stay as tombstones: agents (`eraseAgent`: usage and audit name them, and their usage
 * cascades from them) and the right hand's places on computers (marked removed, so the computer drops their files).
 */
export const RESET_TOMBSTONES = ["agents", "right_hand_seats"] as const;

/**
 * Tenant tables a reset empties. `messages` goes through its channels (no index of it starts with `org_id`), first
 * `MESSAGE_BATCH` at a time and then whatever came meanwhile.
 */
export const RESET_ERASES = [
  // Another workspace's computers brought in (docs/adr/doug-0160-cross-machine-agent-channels.md): the owner brings them again.
  "account_machine_links",
  "integration_app_channels",
  "agent_actions",
  "agent_ai_fallbacks",
  "agent_budget_periods",
  // A conversation's CLI session (docs/adr/doug-0068-agent-as-cli-session.md): the conversations it bound go too.
  "agent_cli_sessions",
  "agent_consultations",
  "agent_groups",
  "agent_learning_days",
  "agent_questions",
  "agent_repositories",
  "agent_run_steps",
  "agent_runs",
  "agent_scopes",
  "agent_skills",
  // What a CLI session's runs did, event by event (docs/adr/doug-0068-agent-as-cli-session.md §9).
  "agent_work_events",
  "agent_works",
  // An AI account's limit episodes (ADR doug-0003, addendum 2026-11-27): about agents and runs it erases.
  "ai_limit_alerts",
  "app_sends",
  // Per-session context budget and compaction brakes (docs/adr/doug-0093-stable-cli-session.md).
  "brain_sessions",
  "approval_grants",
  "approval_rules",
  "approvals",
  "artifact_uploads",
  "artifact_versions",
  "storyboard_previews",
  "artifacts",
  "autonomy_signals",
  "block_state_requests",
  "block_states",
  "browser_handoffs",
  "browser_profile_grants",
  "browser_profiles",
  "budget_reservations",
  "calendar_attendees",
  "calendar_events",
  "calendar_proposals",
  "channel_categories",
  "channel_members",
  "channel_permission_overrides",
  "channel_reads",
  "messages",
  // A conversation's sessions and their summaries (docs/adr/doug-0056-conversation-sessions.md) go with its messages,
  // before its channel.
  "session_summaries",
  "conversation_session_names",
  "conversation_sessions",
  "channels",
  "choice_answers",
  "context_items",
  "context_proposals",
  "context_usage",
  // Reports of messages the reset erases (docs/adr/doug-0120-report-and-block.md).
  "content_reports",
  "dashboard_widget_updates",
  "dashboard_widgets",
  "dashboards",
  "db_agent_policies",
  "db_queries",
  "device_access_requests",
  "diagram_flow_proposals",
  "drive_folders",
  "forum_participants",
  "forum_topics",
  "forum_turns",
  "github_items",
  "import_items",
  "issue_activity",
  "issue_assignees",
  "issue_columns",
  "issue_counters",
  "issue_projects",
  "issues",
  // Every judgment as numbers (docs/adr/doug-0135-jev-outcomes.md): about agents and runs it erases.
  "jev_judgments",
  "live_assets",
  "live_doc_updates",
  "live_docs",
  "machine_access_requests",
  "machine_file_pulls",
  "machine_holds",
  "machine_mcp_calls",
  "machine_tasks",
  "mail_agent_policies",
  // What arrived in agents' own mailboxes (docs/adr/doug-0134-agent-mailbox.md).
  "agent_mail_messages",
  "mail_seen",
  "mail_sends",
  "mail_watches",
  // Background memory reviewer state and cleanup proposals (docs/adr/doug-0096-memory-reviewer.md).
  "memory_cleanup_proposals",
  "memory_review_state",
  "message_client_ids",
  "message_pins",
  "message_reactions",
  "mission_decisions",
  "mission_deliveries",
  "mission_events",
  "mission_files",
  "mission_join_requests",
  "mission_participants",
  "mission_plan_versions",
  "mission_reviews",
  "missions",
  "notifications",
  "outcomes",
  "poll_votes",
  "polls",
  "right_hand_decisions",
  "routine_hook_calls",
  "routine_hooks",
  "routine_runs",
  "routines",
  "routing_decisions",
  "run_tool_tokens",
  "search_documents",
  "secret_requests",
  "skill_files",
  "skill_revisions",
  "skills",
  "team_action_checks",
  "team_actions",
  "team_incidents",
  "telegram_updates",
  "thread_follows",
  "thread_reads",
  "thread_reflections",
  "threads",
  "voice_clips",
  "wiki_folder_audiences",
  "wiki_links",
  "wiki_page_reads",
  "wiki_page_versions",
  "wiki_pages",
  // This instance's own (ADR 0201, addendum 2026-11-20): WhatsApp's conversations, the approval portal's posts and
  // schedule, video reviews, voice rooms and phone calls, media generations, the sector cards' buttons, iPhones' Live
  // Activities and agents' requests to connect a service.
  "block_actions",
  "connection_requests",
  // Agents' requests that a person sign a file (docs/adr/doug-0171-draw-to-sign.md): the signed copies are Drive files.
  "signature_requests",
  // MCP events (docs/adr/doug-0159-mcp-events.md): a routine's subscriptions to a connected server go with the
  // routines, and the apps' open sessions with what they had subscribed to.
  "mcp_event_subscriptions",
  "mcp_sessions",
  "live_activities",
  "live_voice_rooms",
  "media_generations",
  // Pictures made for agents' faces (docs/adr/doug-0167-animated-agent-pictures.md): the agents are tombstones.
  "agent_pictures",
  // The Meetings hub's rules and synced agenda (docs/adr/doug-0127-meetings-hub.md): read again from the calendars.
  "meeting_calendar_rules",
  "meeting_scheduled_events",
  "meeting_segments",
  "meeting_sessions",
  "phone_calls",
  "portal_post_events",
  "portal_post_notes",
  "portal_post_files",
  "portal_post_archive",
  "portal_posts",
  "portal_card_archives",
  "portal_card_file_backups",
  "portal_cards",
  "portal_lists",
  "portal_jobs",
  "portal_notices",
  "portal_uploads",
  "review_whatsapp",
  "video_review_notes",
  "video_review_rounds",
  "video_review_versions",
  "video_reviews",
  // A group's autopilot settings (docs/adr/doug-0161-whatsapp-group-autopilot.md), before the chats they belong to.
  "whatsapp_shared_group_routes",
  "whatsapp_shared_member_routes",
  "whatsapp_account_shares",
  "whatsapp_group_configs",
  "whatsapp_messages",
  "whatsapp_chats",
  "whatsapp_quick_replies",
  // The workspace's boards, Quadros (docs/adr/doug-0050-boards.md) and internal CRM (docs/adr/doug-0088-flexible-crm-boards.md):
  // children first, then boards, then contacts and companies.
  "kanban_card_activity",
  "kanban_cards",
  "kanban_lists",
  "kanban_boards",
  "crm_contacts",
  "crm_companies",
  // Marketplace installs and published listings (docs/adr/doug-0114-marketplace-bots-skills.md): installs first.
  "marketplace_installs",
  "marketplace_listings",
  // Installable Mini-Apps (docs/adr/doug-0133-mini-apps.md): states & versions first.
  "local_app_states",
  "local_app_versions",
  "local_app_removed_starters",
  "local_apps",
] as const;

/**
 * The erased tables that name stored bytes (`blob_key`, in `storage_config_id`'s store): the bytes go after the rows.
 * A file pull's bytes are a Drive version's or a skill's, named again.
 */
export const RESET_STORED_FILES = [
  "artifact_versions",
  "live_assets",
  "voice_clips",
  "skill_files",
  "machine_file_pulls",
  "portal_post_files",
  "portal_uploads",
  // The portal's files a card had, kept after their post or card went (they name the portal's bytes, in the default
  // store: no storage config of their own).
  "portal_card_file_backups",
] as const;

/** Of `RESET_STORED_FILES`, the tables whose bytes are always in the workspace's default store. */
const DEFAULT_STORE_ONLY: ReadonlySet<string> = new Set(["portal_card_file_backups"]);

/** Messages deleted per statement before the reset's transaction. */
export const MESSAGE_BATCH = 5000;

export type ResetDeps = AgentDeletionDeps & {
  /** Where the erased files' bytes are (absent: they stay, with no row naming them). */
  blobs?: BlobStoreResolver;
};

/**
 * Starts a reset: an owner (read again under the lock), not while the workspace is suspended or being deleted. Its
 * audit row and the `org.reset` job go in the same transaction. One already under way keeps its start (`started`
 * false). The caller checked the proof.
 */
export async function requestReset(db: Database, actorId: string, orgId: string) {
  return db.transaction(async (tx) => {
    await lockOrgMembers(tx, orgId);
    const [me] = await tx
      .select({
        role: organizationMembers.role,
        standing: STANDING_COLUMNS,
        resetAt: organizations.resetRequestedAt,
      })
      .from(organizationMembers)
      .innerJoin(organizations, eq(organizations.id, organizationMembers.orgId))
      .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, actorId)));
    if (me?.role !== "owner") throw new ForbiddenError("Only an owner can reset the workspace");
    const refusal = closedRefusal(me.standing);
    if (refusal) throw refusal;
    if (me.resetAt) return { startedAt: me.resetAt, started: false };
    const [row] = await tx
      .update(organizations)
      .set({ resetRequestedAt: sql`now()`, resetRequestedBy: actorId })
      .where(eq(organizations.id, orgId))
      .returning({ at: organizations.resetRequestedAt });
    const startedAt = row?.at ?? new Date();
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "organization.reset_requested",
      target: { type: "organization", id: orgId },
    });
    // No org_id: the job's row is no tenant's to stop.
    await enqueue(tx, {
      orgId: null,
      kind: ORG_RESET_JOB,
      payload: { orgId },
      dedupeKey: `${ORG_RESET_JOB}:${orgId}:${startedAt.getTime()}`,
    });
    return { startedAt, started: true };
  });
}

/**
 * The `org.reset` job: a no-op unless a reset is under way, and while the workspace is kept as a deletion past its
 * date is (`keptFromDeletion`): it waits, and `enqueueWaitingResets` comes back for it. Every agent goes as deleting it does (its work stops, its
 * secrets and sign-ins leave its computer, its row stays as a tombstone), the right hand included. Its messages go
 * in batches; then one transaction empties `RESET_ERASES` and its jobs for them, marks the right hand's places removed, makes the right hand and #general again
 * (everyone in it, its maker the same), opens the onboarding and clears the reset. After it commits, the erased files'
 * bytes and browser profiles leave their stores and computers, and every member's apps hear `org.reset`. Safe to run
 * again: each step only takes what is still there. Returns whether it reset.
 */
export async function resetWorkspace(deps: ResetDeps, orgId: string, { messageBatch = MESSAGE_BATCH } = {}) {
  const { db } = deps;
  const [org] = await db
    .select({ at: organizations.resetRequestedAt, by: organizations.resetRequestedBy, ...KEPT_COLUMNS })
    .from(organizations)
    .where(eq(organizations.id, orgId));
  if (!org?.at || keptFromDeletion(org)) return false;
  const actorId = org.by ?? (await anOwner(db, orgId));
  if (!actorId) return false;

  const live = await db
    .select({ id: agents.id, twinId: agents.twinId })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt)));
  for (const agent of live) {
    // Its copies in other workspaces stay as they are: it only leaves their group (ADR doug-0013), so nothing of theirs
    // syncs from a tombstone, and a group left with one copy is gone.
    if (agent.twinId) await unlinkTwin(db, actorId, agent.id);
    await eraseAgent(deps, actorId, orgId, agent.id);
  }

  const files = deps.blobs ? await storedFiles(db, orgId) : [];
  const profiles = await db
    .select({ id: schema.browserProfiles.id, machineId: schema.browserProfiles.machineId })
    .from(schema.browserProfiles)
    .where(and(eq(schema.browserProfiles.orgId, orgId), isNull(schema.browserProfiles.deletedAt)));
  // Ahead of the transaction, each batch its own: a crash leaves the reset asked for, and the next run deletes the rest.
  if (!(await eraseMessages(db, orgId, org.at, messageBatch))) return false;

  const done = await db.transaction(async (tx) => {
    await lockOrgMembers(tx, orgId);
    const [still] = await tx
      .select({ at: organizations.resetRequestedAt, ...KEPT_COLUMNS })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .for("update");
    if (!still?.at || keptFromDeletion(still)) return false;
    // One made while the agents above went: a tombstone like theirs.
    await tx
      .update(agents)
      .set({ deletedAt: sql`now()`, builtin: null, handle: sql`'deleted-' || ${agents.id}`, previousHandles: [] })
      .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt)));
    await tx
      .update(rightHandSeats)
      .set({ removedAt: new Date() })
      .where(and(eq(rightHandSeats.orgId, orgId), isNull(rightHandSeats.removedAt)));
    const [general] = await tx
      .select({ by: channels.createdByUserId })
      .from(channels)
      .where(and(eq(channels.orgId, orgId), eq(channels.name, "general")))
      .limit(1);
    await tx
      .delete(schema.outbox)
      .where(
        and(
          eq(schema.outbox.orgId, orgId),
          eq(schema.outbox.status, "pending"),
          notInArray(schema.outbox.kind, [...RESET_KEEPS_JOBS]),
        ),
      );
    // ponytail: one transaction for every table but the messages' bulk; batch others if a reset outlives the job's lease.
    for (const table of RESET_ERASES) {
      if (table === "messages") {
        await tx.execute(
          sql`delete from messages where channel_id in (select id from channels where org_id = ${orgId}::uuid)`,
        );
      } else {
        await tx.execute(sql`delete from ${sql.identifier(table)} where org_id = ${orgId}::uuid`);
      }
    }
    // `RESET_PARTIAL`: the Doug team goes with its agents, and each number stays connected with no agent on it. The
    // rest of the settings stay, the Doug Wallet services switched off (`wallet_off`, doug-0135 §9) among them.
    await tx
      .update(schema.organizationSettings)
      .set({
        dougTeam: null,
        commonInstructions: "",
        usageCaps: sql`${schema.organizationSettings.usageCaps} - 'agents'`,
        // The policies stay; the agents paused by id went with the agents (docs/adr/doug-0136-guardrails-and-governance.md).
        guardrails: sql`case when ${schema.organizationSettings.guardrails} ? 'pause'
          then jsonb_set(${schema.organizationSettings.guardrails}, '{pause,agentIds}', '[]'::jsonb, false)
          else ${schema.organizationSettings.guardrails} end`,
      })
      .where(eq(schema.organizationSettings.orgId, orgId));
    await tx
      .update(schema.whatsappAccounts)
      .set({ agentId: null, agentOn: false, kanbanBoardId: null })
      .where(eq(schema.whatsappAccounts.orgId, orgId));
    await ensureRightHand(tx, orgId);
    // Its maker stays: the server's own computer finds the workspaces it serves by who made their #general.
    const [made] = await tx
      .insert(channels)
      .values({ orgId, name: "general", createdByUserId: general?.by ?? actorId })
      .returning({ id: channels.id });
    if (!made) throw new Error("channel insert returned nothing");
    await tx.execute(sql`insert into ${channelMembers} (org_id, channel_id, user_id)
      select org_id, ${made.id}::uuid, user_id from ${organizationMembers} where org_id = ${orgId}::uuid`);
    await tx
      .update(organizations)
      .set({ onboardingStep: "workspace", onboardedAt: null, resetRequestedAt: null, resetRequestedBy: null })
      .where(eq(organizations.id, orgId));
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "organization.reset",
      target: { type: "organization", id: orgId },
      details: { agents: live.length },
    });
    return true;
  });
  if (!done) return false;

  // ponytail: bytes go after the commit, best effort; a crash between leaves them with no row naming them.
  for (const file of files) {
    const store = await deps.blobs?.forConfig(orgId, file.storageConfigId).catch(() => null);
    await store?.delete(file.blobKey).catch(() => undefined);
  }
  for (const profile of profiles) {
    await deps.hub
      ?.call(profile.machineId, { op: "browser.profile.delete", profile: { id: profile.id } }, { timeoutMs: 30_000 })
      .catch(() => undefined);
  }
  invalidateOrg(orgId);
  await publishOrgEvent(deps.pubsub, { type: "org.broadcast", orgId, event: { type: "org.reset", orgId } });
  await publishAgentsChanged(deps.pubsub, orgId);
  await publishChannelsChanged(deps.pubsub, orgId);
  await publishListChanged(deps.pubsub, orgId, "artifacts");
  await publishMachineAgentsChanged(deps.pubsub, orgId);
  return true;
}

/**
 * Resets asked for over 10 minutes ago and not done: their job failed for good, a deploy lost it, or a hold kept it
 * waiting and has lifted. The hourly `deletions` tick queues them again. Returns how many.
 */
export async function enqueueWaitingResets(db: Database, now = new Date()) {
  const waiting = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(
      and(
        isNotNull(organizations.resetRequestedAt),
        lte(organizations.resetRequestedAt, new Date(now.getTime() - 600_000)),
        sql`not ${keptOrg}`,
      ),
    );
  const hour = now.toISOString().slice(0, 13);
  for (const { id } of waiting) {
    await enqueue(db, {
      orgId: null,
      kind: ORG_RESET_JOB,
      payload: { orgId: id },
      dedupeKey: `${ORG_RESET_JOB}:${id}:${hour}`,
    });
  }
  return waiting.length;
}

async function anOwner(db: Database, orgId: string) {
  const [owner] = await db
    .select({ id: organizationMembers.userId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.role, "owner")))
    .limit(1);
  return owner?.id ?? null;
}

/** Every stored file a reset erases (`RESET_STORED_FILES`), and the words read from the Drive's versions. */
async function storedFiles(db: Database, orgId: string) {
  const named = RESET_STORED_FILES.map(
    (
      table,
    ) => sql`select ${DEFAULT_STORE_ONLY.has(table) ? sql`null::uuid` : sql`storage_config_id`} as "storageConfigId",
      blob_key as "blobKey" from ${sql.identifier(table)}
      where org_id = ${orgId}::uuid and blob_key is not null`,
  );
  const words = sql`select storage_config_id, blob_key || ${transcriptKey("")} from artifact_versions
    where org_id = ${orgId}::uuid`;
  return rowsOf<{ storageConfigId: string | null; blobKey: string }>(
    await db.execute(sql.join([...named, words], sql` union all `)),
  );
}

/**
 * Each batch checks, with the workspace's row held, that this reset is still under way and nothing keeps it: a hold
 * placed meanwhile keeps the rest, and a second `org.reset` job running late never takes what the workspace posted
 * after the first one finished. False when it stopped for that.
 */
async function eraseMessages(db: Database, orgId: string, at: Date, batch: number) {
  const all = await db.select({ id: channels.id }).from(channels).where(eq(channels.orgId, orgId));
  for (const { id } of all) {
    for (;;) {
      const gone = await db.transaction(async (tx) => {
        const [still] = await tx
          .select({ at: organizations.resetRequestedAt, ...KEPT_COLUMNS })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .for("share");
        if (still?.at?.getTime() !== at.getTime() || keptFromDeletion(still)) return null;
        return rowsOf(
          await tx.execute(sql`delete from messages where (id, created_at) in
            (select id, created_at from messages where channel_id = ${id}::uuid limit ${batch}) returning 1 as gone`),
        ).length;
      });
      if (gone === null) return false;
      if (gone < batch) break;
    }
  }
  return true;
}
