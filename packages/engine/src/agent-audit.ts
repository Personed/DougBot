import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  inArray,
  like,
  lt,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  schema,
  sql,
} from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor, annotationCovers, auditAnnotations } from "./audit-chain";
import type { RunAuthority } from "./authority";
import { readableChannelIds } from "./channels";
import { othersLabel } from "./connectors/personal";
import { serverUrlShown } from "./connectors/presets";
import { cutText } from "./format";
import { can, type Membership, requirePermission } from "./organizations";
import { MAKE_KEY_TOOL, REQUEST_SECRET_TOOL } from "./secrets";
import { taskSeenSql } from "./task-access";
import { redactCredentials as masked } from "./tool-detail";
import type { ToolOutput } from "./tools/types";
import { visibleWikiPageIds } from "./wiki-links";

const { auditLog, agents, approvals, channels, issues, routines, secretRequests, users } = schema;

/**
 * The audit of what agents do: every tool call that matters, written by the
 * Tool Gateway on every brain as one `tool.call` row in `audit_log` (with the
 * run, its conversation, the person behind it and how it ended), next to what
 * people change. Admins read it all (`listAudit`).
 */

export const TOOL_CALL = "tool.call";

// `contact`: a Vault contact's fields are personal data, kept out of audit rows (ADR 0144).
const SECRET_KEY =
  /pass(word|wd|phrase)?$|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key|^contact$/i;
const MAX_STRING = 500;
const MAX_ITEMS = 20;
const MAX_DEPTH = 4;
const MAX_INPUT = 4000;

/**
 * A call's input as the audit keeps it: values under secret-looking keys
 * dropped, credentials masked in every string, long strings and lists cut.
 * Enough to tell what the agent did (to whom, which repository, what title),
 * never a key someone could use.
 */
export function auditInput(input: Record<string, unknown>): Record<string, unknown> {
  const clean = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") {
      const text = masked(value);
      return text.length > MAX_STRING ? `${cutText(text, MAX_STRING)}…` : text;
    }
    if (value === null || typeof value !== "object") return value;
    if (depth >= MAX_DEPTH) return "…";
    if (Array.isArray(value)) {
      const items = value.slice(0, MAX_ITEMS).map((v) => clean(v, depth + 1));
      return value.length > MAX_ITEMS ? [...items, `… ${value.length - MAX_ITEMS} more`] : items;
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? "***" : clean(v, depth + 1),
      ]),
    );
  };
  const out = clean(input, 0) as Record<string, unknown>;
  const text = JSON.stringify(out);
  return text.length > MAX_INPUT ? { cut: `${cutText(text, MAX_INPUT)}…` } : out;
}

/**
 * Which calls the audit keeps. Every refusal and failure; of the rest, what
 * changes or sends something, a connected app's reads (someone's data), and
 * the computer's commands. Not looking around inside the workspace (search,
 * reading a channel), a directory's search (but one listing a person's own
 * connection's tools) or `pass`: they would bury the rest.
 */
export function auditsCall(
  kind: string,
  tool: { connectionId?: string | null; ownerUserId?: string },
  outcome: schema.AuditOutcome,
): boolean {
  // Its row is what hides its result from a run's other readers (`othersPersonalTools`).
  if (kind === "directory") return Boolean(tool.ownerUserId);
  if (outcome === "refused" || outcome === "failed") return kind !== "directory";
  if (kind === "read") return Boolean(tool.connectionId);
  return kind !== "directory" && kind !== "pass" && kind !== "self" && kind !== "here";
}

const MAX_TITLE = 200;

/** The call in words, as its approval card says it ("Sentry: List issues"); null when the tool has none. */
export function callTitle(
  tool: { describe?: (input: Record<string, unknown>) => { title: string } },
  input: Record<string, unknown>,
): string | null {
  try {
    return tool.describe?.(input).title ?? null;
  } catch {
    return null;
  }
}

/** The task or wiki page a call wrote, so the audit shows its title only to who sees it. */
export type ToolCallSubject = { type: "issue" | "wiki_page"; id: string };

export function callSubject(output: ToolOutput): ToolCallSubject | null {
  const issue = (output.data?.issue as { id?: unknown } | undefined)?.id;
  if (typeof issue === "string") return { type: "issue", id: issue };
  const page = output.data?.wikiPageId;
  return typeof page === "string" ? { type: "wiki_page", id: page } : null;
}

/** One tool call an agent made (see `auditsCall`). Never fails the call. */
export async function recordToolCall(
  db: Executor,
  call: {
    orgId: string;
    agentId: string;
    runId: string | null;
    channelId: string | null;
    authority: RunAuthority | null;
    tool: string;
    /** `toolKind`'s kind (`external`, `internal`, `computer`…). */
    kind: string;
    connector?: string | null;
    /** `callTitle`, or an approval's title. */
    title?: string | null;
    input: Record<string, unknown>;
    outcome: schema.AuditOutcome;
    /** Why it was refused or failed, or the agent's `why` for an approval. */
    reason?: string | null;
    /** The Tool Gateway's own refusal, as a word the apps say (`data.refusal`): `reason` is the agent's English. */
    refusal?: string | null;
    approvalId?: string | null;
    /** A call waiting for a person's secret (`request_secret`): the request. */
    secretRequestId?: string | null;
    /** A call that ran without asking under "Aprovar sempre": its rules (`approval_rules`). */
    approvalRules?: string[] | null;
    /** A call that ran without asking under a yes said in words in its conversation (`approval_grants`). */
    approvalGrants?: string[] | null;
    /** A call that ran without the card its tool would open, because its agent never asks (ADR 0173). */
    unasked?: boolean;
    about?: ToolCallSubject | null;
    /** A call in a person's own connection: that person, the only one whose audit log shows what it asked. */
    personalOf?: string | null;
    /** The cataloged data source it read or wrote (lineage, docs/adr/doug-0152-data-foundation.md): ids and words. */
    data?: Record<string, unknown> | null;
  },
) {
  // A secret's variable-style name is the agent's own: people read its label (the call's title), never this.
  const { name: secretName, ...rest } = call.input;
  const named = call.tool === REQUEST_SECRET_TOOL || call.tool === MAKE_KEY_TOOL;
  const asked = named && typeof secretName === "string" && secretName ? secretName : null;
  const unnamed = (text: string) => (asked ? text.replaceAll(asked, "the secret") : text);
  const input = asked === null ? call.input : (JSON.parse(unnamed(JSON.stringify(rest))) as Record<string, unknown>);
  const reason = call.reason && unnamed(call.reason);
  await recordAudit(db, {
    orgId: call.orgId,
    actor: { type: "agent", id: call.agentId },
    action: TOOL_CALL,
    target: { type: "tool", id: call.tool },
    details: {
      kind: call.kind,
      ...(call.connector ? { connector: call.connector } : {}),
      ...(call.title ? { title: cutText(masked(call.title), MAX_TITLE) } : {}),
      behind: call.authority?.kind ?? null,
      ...(call.authority?.kind === "routine" && call.authority.brief
        ? { routine: { id: call.authority.brief.routineId, name: call.authority.brief.name } }
        : {}),
      input: auditInput(input),
      ...(reason ? { reason: cutText(masked(reason), MAX_STRING) } : {}),
      ...(call.refusal ? { refusal: call.refusal } : {}),
      ...(call.approvalId ? { approvalId: call.approvalId } : {}),
      ...(call.secretRequestId ? { secretRequestId: call.secretRequestId } : {}),
      ...(call.approvalRules?.length ? { approvalRules: call.approvalRules } : {}),
      ...(call.approvalGrants?.length ? { approvalGrants: call.approvalGrants } : {}),
      ...(call.unasked ? { approvalsLevel: "never" } : {}),
      ...(call.about ? { about: call.about } : {}),
      ...(call.personalOf ? { personalOf: call.personalOf } : {}),
      ...(call.data ? { data: call.data } : {}),
    },
    runId: call.runId,
    channelId: call.channelId,
    onBehalfOfUserId: call.authority?.personId ?? null,
    outcome: call.outcome,
  }).catch(() => {});
}

// ── Reading it ────────────────────────────────────────────────────────────

/**
 * The tools of someone else's own connection a run called (`personalOf` other than `actorId`): a run's steps keep
 * their name only, as this log keeps only that the call happened.
 */
export async function othersPersonalTools(db: Database, orgId: string, runId: string, actorId: string) {
  const rows = await db
    .selectDistinct({ tool: auditLog.targetId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        eq(auditLog.runId, runId),
        eq(auditLog.action, TOOL_CALL),
        sql`${auditLog.details} ->> 'personalOf' <> ${actorId}`,
      ),
    );
  return new Set(rows.flatMap((r) => (r.tool ? [r.tool] : [])));
}

/**
 * Rows a tool writes about itself while the gateway records the same call (`tool.call`): the reader leaves
 * them out so one action is one row. They stay in the table for whoever reads it raw.
 */
const TOOL_CALL_ECHOES = [
  "message.posted_elsewhere",
  "message.sent_dm",
  "secret.requested",
  "desktop.app_opened",
  "desktop.file_opened",
];
/** A mailbox tool's own rows (`mail.sent`, `mail.archive`…), echoes too. */
const MAIL_ECHO = "mail.%";

export type AuditActorType = "person" | "agent" | "system" | "routine";

export interface AuditFilter {
  actorType?: AuditActorType;
  /** An agent's or a person's id. */
  actorId?: string;
  /** An agent's id: what it did, and what people applied from its cards (`details.via`). */
  via?: string;
  /** Any of these endings (`refused` and `failed` together: what went wrong). */
  outcome?: schema.AuditOutcome[];
  /** Only calls whose approval nobody has answered yet. */
  waiting?: boolean;
  /** `tool`: agents' tool calls only; `change`: everything else. */
  kind?: "tool" | "change";
  /**
   * Words to look for (trimmed, at most `AUDIT_QUERY_MAX` characters, taken literally: `%` and `_` are no wildcards)
   * in the action, the target's id and the details a reader is shown: the title, the reason, the gateway's refusal
   * and the connector. A row matches only on what this reader sees of it (`matchesShown`), so a hidden title, someone
   * else's own connection or a masked secret never answers a search.
   */
  q?: string;
  /** Rows at or after this moment (an ISO date or timestamp); ignored when it isn't one. */
  from?: string;
  /** Rows at or before this moment; a bare date (`YYYY-MM-DD`) takes that whole day (UTC). Ignored when invalid. */
  to?: string;
  /** Only what guardrails stopped or changed: refusals, guardrail rules, denied approvals and the workspace's brakes. */
  guardrailsOnly?: boolean;
  /** Only workspace, agent, access, connector and governance configuration changes (excludes tool calls and chatter). */
  configOnly?: boolean;
  /**
   * A bulk operation's id (docs/adr/doug-0152-auditable-ai-governance.md): its rows, unfolded. Without it, an operation
   * reads as its one `audit.operation` line.
   */
  operation?: string;
  /** Rows older than this id (ids grow with time): the next page. */
  before?: string;
  limit?: number;
}

export interface AuditRow {
  id: string;
  at: string;
  actor: { type: AuditActorType; id: string | null; name: string | null };
  action: string;
  target: { type: string; id: string | null };
  details: Record<string, unknown>;
  runId: string | null;
  channelId: string | null;
  /** Where it happened; null when there is no conversation or it was deleted. */
  channel: { id: string; name: string; kind: schema.ChannelKind } | null;
  onBehalfOf: { id: string; name: string | null } | null;
  outcome: schema.AuditOutcome | null;
  /** The approval a call waited for (or ran after), as it stands now: a `pending` row may be decided since. */
  approval: { id: string; status: string; decidedBy: { id: string; name: string | null } | null } | null;
  /** The secret a call waited for, as it stands now (`pending`, `delivered`, `declined`, `expired`, `canceled`). */
  secret: { id: string; status: (typeof schema.secretRequestStatusEnum.enumValues)[number] } | null;
  /** Its place in the workspace's hash chain and its hash (docs/adr/doug-0152-auditable-ai-governance.md); null before it. */
  seq: number | null;
  hash: string | null;
  /** The bulk operation it belongs to. */
  operationId: string | null;
  /** An `audit.operation` line: what the operation was and how many rows it holds (`?operation=<id>` opens them). */
  operation: { kind: string; summary: string; count: number } | null;
  /** What set it off: a message, an approval, a routine, a run, a job, a sync or a request. */
  cause: schema.AuditCause | null;
  /** Corrections appended later that cover this row (`annotateAudit`); history itself is never rewritten. */
  annotations: { id: string; at: string; note: string; key: string | null }[];
}

export const AUDIT_PAGE = 50;
export const AUDIT_PAGE_MAX = 200;
/** The longest search `listAudit` takes (`AuditFilter.q`); longer is cut. */
export const AUDIT_QUERY_MAX = 200;

/** Actions that are guardrails' own business besides refusals (`AuditFilter.guardrailsOnly`). */
const GUARDRAIL_ACTIONS = [
  "approval.denied",
  "agent.approval_rule_removed",
  "organization.approvals_level",
  "organization.usage_caps",
  "organization.purchase_limit",
  "organization.separate_operation",
];
/** The details a search reads (`AuditFilter.q`), as the reader is shown them. */
const SEARCHED_DETAILS = ["title", "reason", "refusal", "connector"] as const;

/** `text` taken literally inside a LIKE pattern: backslash, `%` and `_` escaped (Postgres' default escape is `\`). */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

const searchOf = (q: string | undefined) => {
  const text = q?.trim().slice(0, AUDIT_QUERY_MAX).trim();
  return text ? text : null;
};

/** A moment from a filter's string, or null when it isn't one; `endOfDay`: a bare date reaches the next midnight. */
function momentOf(value: string | undefined, endOfDay: boolean): { at: Date; before: boolean } | null {
  if (!value?.trim()) return null;
  const text = value.trim();
  const bareDate = /^\d{4}-\d{2}-\d{2}$/.test(text);
  const at = new Date(bareDate ? `${text}T00:00:00.000Z` : text);
  if (Number.isNaN(at.getTime())) return null;
  if (bareDate && endOfDay) return { at: new Date(at.getTime() + 86_400_000), before: true };
  return { at, before: false };
}

/** The search in SQL: the action and target always, the details only where no one else's own connection holds them. */
function searchSql(q: string, actorId: string): SQL {
  const pattern = `%${escapeLike(q)}%`;
  const on = (column: SQL) => sql`${column} ilike ${pattern}`;
  return or(
    on(sql`${auditLog.action}`),
    on(sql`coalesce(${auditLog.targetId}, '')`),
    and(
      sql`coalesce(${auditLog.details}->>'personalOf', ${actorId}) = ${actorId}`,
      or(...SEARCHED_DETAILS.map((k) => on(sql`coalesce(${auditLog.details}->>${k}, '')`))),
    ),
  ) as SQL;
}

/** Whether what this reader is shown of a row holds the search (the SQL only narrows: this decides). */
function matchesShown(row: AuditRow, q: string): boolean {
  const wanted = q.toLowerCase();
  const has = (v: unknown) => typeof v === "string" && v.toLowerCase().includes(wanted);
  return has(row.action) || has(row.target.id) || SEARCHED_DETAILS.some((k) => has(row.details[k]));
}

const guardrailSql = () =>
  or(
    eq(auditLog.outcome, "refused"),
    like(auditLog.action, "guardrail.%"),
    like(auditLog.action, "guardrails.%"),
    inArray(auditLog.action, GUARDRAIL_ACTIONS),
    sql`(${auditLog.details}->>'refusal') is not null`,
  );

/** Action prefixes for workspace, agent, access, connector, computer and governance configuration changes. */
const CONFIG_ACTION_PREFIXES = [
  "org.%",
  "organization.%",
  "guardrail.%",
  "guardrails.%",
  "usage.%",
  "agent.%",
  "role.%",
  "access_review.%",
  "memory_review%",
  "account.%",
  "ai_account.%",
  "credential.%",
  "connector.%",
  "database.%",
  "mail_account.%",
  "machine.%",
  "sandbox.%",
  "storage.%",
  "fixed_ip.%",
  "house_ai.%",
  "wallet.%",
  "live_voice.%",
  "right_hand_approvals.%",
  "approval_cover.%",
  "github_app.%",
  "webhook.%",
  "browser_profile.%",
  "sector.%",
  "group.%",
  "invitation.%",
  "invite_link.%",
] as const;

/** Individual config-change actions under areas that also record regular operational activity. */
const CONFIG_EXTRA_ACTIONS = [
  "member.role_changed",
  "member.roles_changed",
  "channel.permissions_changed",
  "channel.policies_updated",
  "meeting.settings_updated",
  "meeting.rules_updated",
  "meeting.auto_join_set",
  "phone.engine_changed",
  "phone.line_saved",
  "phone.line_removed",
  "whatsapp.brain_changed",
  "whatsapp.group_config_set",
  "whatsapp.group_dlp",
  "apps.connected",
  "apps.disconnected",
  "apps.scopes_changed",
  "apps.created",
  "apps.updated",
  "apps.token_created",
  "apps.token_revoked",
  "device.updated",
  "device.phone_updated",
  "device.phone_forgotten",
] as const;

/** Runtime detections and execution events under config prefixes that are not configuration changes. */
const CONFIG_EXCLUDED_ACTIONS = [
  "guardrails.dlp_detected",
  "guardrail.prompt_injection",
  "usage.continued",
  "machine.exec",
  "machine.task_started",
  "machine.task_canceled",
  "agent.merged_without_asking",
  "agent.mission_command_approval",
  "browser_profile.control",
] as const;

const configChangesSql = () =>
  and(
    ne(auditLog.action, TOOL_CALL),
    notInArray(auditLog.action, [...CONFIG_EXCLUDED_ACTIONS]),
    or(
      ...CONFIG_ACTION_PREFIXES.map((prefix) => like(auditLog.action, prefix)),
      inArray(auditLog.action, [...CONFIG_EXTRA_ACTIONS]),
    ),
  );

/** Tools whose input names a task or a wiki page. */
const CONTENT_TOOLS = /^(create_issue|update_issue|comment_issue|create_wiki_page|update_wiki_page|link_to_wiki)$/;

type AuditLogRow = typeof auditLog.$inferSelect;

/** The task or wiki page a row is about, when it says. */
function subjectOf(r: AuditLogRow): ToolCallSubject | null {
  if (r.action === TOOL_CALL) return (r.details.about as ToolCallSubject | undefined) ?? null;
  return r.targetId && (r.targetType === "issue" || r.targetType === "wiki_page")
    ? { type: r.targetType, id: r.targetId }
    : null;
}

/**
 * The rows that keep their title from this reader (ADR 0151). Administrators see everything; `view_audit` given to
 * anyone else shows a task's or a page's title only to who sees it. A tool call that doesn't say what it wrote (from
 * before it did, or one that failed) goes by its conversation: who doesn't read it doesn't get what was typed there.
 */
async function hiddenFrom(db: Database, orgId: string, userId: string, rows: AuditLogRow[]) {
  const subjects = rows.map((r) => [r, subjectOf(r)] as const);
  const ids = (type: ToolCallSubject["type"]) => subjects.flatMap(([, s]) => (s?.type === type ? [s.id] : []));
  const issueIds = ids("issue");
  const unnamed = rows.filter((r) => r.action === TOOL_CALL && CONTENT_TOOLS.test(r.targetId ?? "") && !subjectOf(r));
  const places = [...new Set(unnamed.flatMap((r) => (r.channelId ? [r.channelId] : [])))];
  const [seenIssues, seenPages, read, open] = await Promise.all([
    issueIds.length
      ? db
          .select({ id: issues.id })
          .from(issues)
          .where(and(inArray(issues.id, issueIds), taskSeenSql("issues", sql`${userId}::text`)))
      : Promise.resolve([]),
    visibleWikiPageIds(db, userId, ids("wiki_page")),
    readableChannelIds(db, orgId, userId, places),
    places.length
      ? db
          .select({ id: channels.id })
          .from(channels)
          .where(and(inArray(channels.id, places), eq(channels.kind, "channel"), eq(channels.visibility, "public")))
      : Promise.resolve([]),
  ]);
  const seen = new Set([...seenIssues.map((i) => i.id), ...seenPages]);
  const publicPlaces = new Set(open.map((c) => c.id));
  const hidden = new Set<string>();
  for (const [r, s] of subjects) {
    if (
      s
        ? !seen.has(s.id)
        : unnamed.includes(r) && !(r.channelId && (read.has(r.channelId) || publicPlaces.has(r.channelId)))
    )
      hidden.add(r.id);
  }
  return hidden;
}

/**
 * The conversations whose words this reader is shown in the trail, of `channelIds`: every one for an administrator
 * (null), else those they read and the public channels, as `hiddenFrom` decides for a tool call (ADR 0151). The
 * evidence pack's approvals go by it too (docs/adr/doug-0152-auditable-ai-governance.md).
 */
export async function auditChannelsShown(
  db: Database,
  membership: Membership,
  orgId: string,
  userId: string,
  channelIds: readonly string[],
): Promise<Set<string> | null> {
  if (can(membership, "administrator")) return null;
  const places = [...new Set(channelIds)];
  if (!places.length) return new Set();
  const [read, open] = await Promise.all([
    readableChannelIds(db, orgId, userId, places),
    db
      .select({ id: channels.id })
      .from(channels)
      .where(and(inArray(channels.id, places), eq(channels.kind, "channel"), eq(channels.visibility, "public"))),
  ]);
  return new Set([...read, ...open.map((c) => c.id)]);
}

/** Rows that carry a custom server's address: `view_audit` is not `manage_connectors`, so it leaves as its origin. */
const CUSTOM_SERVER_ACTIONS: readonly string[] = ["connector.custom_connected", "connector.custom_reconnected"];

/**
 * What a line about someone else's own connection (`personalOf`) keeps for anyone else: its name as others read it
 * (written so, `auditLabel`) and what a save says of the team's, never its tools, their levels or descriptions.
 */
const OTHERS_KEEP: readonly string[] = [
  ...["label", "connection", "from", "to", "level", "connector", "connectionId", "personal", "agentId"],
  ...["all", "connectors", "scopes", "allow", "deny"],
];
const othersOwn = (details: Record<string, unknown>, actorId: string) =>
  typeof details.personalOf === "string" && details.personalOf !== actorId
    ? Object.fromEntries(Object.entries(details).filter(([k]) => OTHERS_KEEP.includes(k)))
    : details;

/**
 * The org's audit log, newest first, for admins (`configure`): what people
 * changed and what agents did, with names (an agent or person since removed
 * keeps its id and a null name).
 */
export async function listAudit(
  db: Database,
  actorId: string,
  orgId: string,
  filter: AuditFilter = {},
  options: { recordRead?: boolean } = {},
): Promise<{ rows: AuditRow[]; next: string | null }> {
  const membership = await requirePermission(db, actorId, orgId, "view_audit");
  const limit = Math.min(Math.max(filter.limit ?? AUDIT_PAGE, 1), AUDIT_PAGE_MAX);
  const q = searchOf(filter.q);
  const from = momentOf(filter.from, false);
  const to = momentOf(filter.to, true);
  const found = await db
    .select()
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        filter.actorType ? eq(auditLog.actorType, filter.actorType) : undefined,
        filter.actorId ? eq(auditLog.actorId, filter.actorId) : undefined,
        filter.via
          ? or(
              and(eq(auditLog.actorType, "agent"), eq(auditLog.actorId, filter.via)),
              sql`${auditLog.details}->>'via' = ${filter.via}`,
            )
          : undefined,
        filter.outcome?.length ? inArray(auditLog.outcome, filter.outcome) : undefined,
        filter.waiting
          ? and(
              eq(auditLog.outcome, "pending"),
              sql`(exists (select 1 from ${approvals} where ${approvals.orgId} = ${auditLog.orgId}
                and ${approvals.id}::text = ${auditLog.details}->>'approvalId' and ${approvals.status} = 'pending')
              or exists (select 1 from ${secretRequests} where ${secretRequests.orgId} = ${auditLog.orgId}
                and ${secretRequests.id}::text = ${auditLog.details}->>'secretRequestId'
                and ${secretRequests.status} = 'pending'))`,
            )
          : undefined,
        sql`not (${auditLog.actorType} = 'agent' and (${inArray(auditLog.action, TOOL_CALL_ECHOES)}
          or ${auditLog.action} like ${MAIL_ECHO}))`,
        filter.operation
          ? eq(auditLog.operationId, filter.operation)
          : sql`(${auditLog.operationId} is null or ${auditLog.action} = 'audit.operation')`,
        filter.kind === "tool" ? eq(auditLog.action, TOOL_CALL) : undefined,
        filter.kind === "change" ? ne(auditLog.action, TOOL_CALL) : undefined,
        filter.before ? lt(auditLog.id, filter.before) : undefined,
        from ? gte(auditLog.createdAt, from.at) : undefined,
        to ? (to.before ? lt(auditLog.createdAt, to.at) : lte(auditLog.createdAt, to.at)) : undefined,
        filter.guardrailsOnly ? guardrailSql() : undefined,
        filter.configOnly ? configChangesSql() : undefined,
        q ? searchSql(q, actorId) : undefined,
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(limit + 1);
  const page = found.slice(0, limit);
  const rows = await auditRowsShown(db, membership, actorId, orgId, page);
  // Reading the trail is on the trail (ADR doug-0152): every page past the first, once per page.
  if (filter.before && options.recordRead !== false) {
    await recordAudit(db, {
      orgId,
      ...actingFor(actorId),
      action: "audit.read",
      target: { type: "audit_log", id: null },
      details: { filters: filtersShown(filter), count: rows.length },
    });
  }
  return {
    // A page can come back shorter than `limit` when a search matched only what this reader isn't shown; `next`
    // still follows the rows read, so paging goes on past them.
    rows: q ? rows.filter((r) => matchesShown(r, q)) : rows,
    next: found.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}

/**
 * Audit rows as one reader is shown them: names, hidden titles (ADR 0151), someone else's own connection
 * (`othersOwn`), masked inputs and server addresses. The one way rows leave the trail for a person, shared by
 * `listAudit`, the evidence pack's histories and an AI system card's history (docs/adr/doug-0152-auditable-ai-governance.md).
 * `membership` is the reader's, already checked for `view_audit` (or the governance reader's right).
 */
export async function auditRowsShown(
  db: Database,
  membership: Membership,
  actorId: string,
  orgId: string,
  page: AuditLogRow[],
): Promise<AuditRow[]> {
  const hidden = can(membership, "administrator") ? new Set<string>() : await hiddenFrom(db, orgId, actorId, page);
  // A call in someone else's personal connection keeps only that it happened, for admins too.
  for (const r of page)
    if (r.action === TOOL_CALL && typeof r.details.personalOf === "string" && r.details.personalOf !== actorId)
      hidden.add(r.id);

  const approvalOf = (r: (typeof page)[number]) =>
    typeof r.details.approvalId === "string" ? r.details.approvalId : null;
  const secretOf = (r: (typeof page)[number]) =>
    typeof r.details.secretRequestId === "string" ? r.details.secretRequestId : null;
  const ids = (of: (r: (typeof page)[number]) => string | null) => [
    ...new Set(page.map(of).filter((id): id is string => Boolean(id))),
  ];
  const approvalIds = ids(approvalOf);
  const secretIds = ids(secretOf);
  const channelIds = ids((r) => r.channelId);
  const [approvalRows, secretRows, channelRows] = await Promise.all([
    approvalIds.length
      ? db
          .select({ id: approvals.id, status: approvals.status, decidedBy: approvals.decidedByUserId })
          .from(approvals)
          .where(and(eq(approvals.orgId, orgId), inArray(approvals.id, approvalIds)))
      : Promise.resolve([]),
    secretIds.length
      ? db
          .select({ id: secretRequests.id, status: secretRequests.status })
          .from(secretRequests)
          .where(and(eq(secretRequests.orgId, orgId), inArray(secretRequests.id, secretIds)))
      : Promise.resolve([]),
    channelIds.length
      ? db
          .select({ id: channels.id, name: channels.name, kind: channels.kind })
          .from(channels)
          .where(and(eq(channels.orgId, orgId), inArray(channels.id, channelIds)))
      : Promise.resolve([]),
  ]);
  const approvalById = new Map(approvalRows.map((a) => [a.id, a]));
  const secretById = new Map(secretRows.map((s) => [s.id, s]));
  const channelById = new Map(channelRows.map((c) => [c.id, c]));

  const agentIds = new Set<string>();
  const userIds = new Set<string>();
  const routineIds = new Set<string>();
  for (const r of page) {
    if (r.actorType === "routine" && r.actorId) routineIds.add(r.actorId);
    if (r.actorType === "agent" && r.actorId) agentIds.add(r.actorId);
    if (r.actorType === "person" && r.actorId) userIds.add(r.actorId);
    if (r.onBehalfOfUserId) userIds.add(r.onBehalfOfUserId);
  }
  for (const a of approvalRows) if (a.decidedBy) userIds.add(a.decidedBy);
  const [agentRows, userRows, routineRows, annotations] = await Promise.all([
    agentIds.size
      ? db
          .select({ id: agents.id, name: agents.name })
          .from(agents)
          .where(and(eq(agents.orgId, orgId), inArray(agents.id, [...agentIds])))
      : Promise.resolve([]),
    userIds.size
      ? db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, [...userIds]))
      : Promise.resolve([]),
    routineIds.size
      ? db
          .select({ id: routines.id, name: routines.name })
          .from(routines)
          .where(and(eq(routines.orgId, orgId), inArray(routines.id, [...routineIds])))
      : Promise.resolve([]),
    page.length ? auditAnnotations(db, orgId) : Promise.resolve([]),
  ]);
  const agentName = new Map(agentRows.map((a) => [a.id, a.name]));
  const userName = new Map(userRows.map((u) => [u.id, u.name]));
  const routineName = new Map(routineRows.map((r) => [r.id, r.name]));
  const names: Record<string, Map<string, string>> = { agent: agentName, person: userName, routine: routineName };
  const nameOf = (type: string, id: string | null) => (id ? (names[type]?.get(id) ?? null) : null);

  return page.map((r) => ({
    id: r.id,
    at: r.createdAt.toISOString(),
    actor: { type: r.actorType as AuditActorType, id: r.actorId, name: nameOf(r.actorType, r.actorId) },
    action: r.action,
    target: { type: r.targetType, id: r.targetId },
    // A tool call's input was cleaned when it was written; the rest (a server's address, a database's
    // host…) is cleaned here, as it leaves.
    details: hidden.has(r.id)
      ? r.action === TOOL_CALL
        ? { kind: r.details.kind, behind: r.details.behind, input: {} }
        : {}
      : r.action === TOOL_CALL
        ? r.details
        : auditInput(
            !CUSTOM_SERVER_ACTIONS.includes(r.action)
              ? othersOwn(r.details, actorId)
              : r.details.personal === true && r.actorId !== actorId
                ? // Someone else's own server: its address and account stay theirs, as on the lists.
                  {
                    ...r.details,
                    serverUrl: "",
                    account: null,
                    label: othersLabel(
                      String(r.details.label ?? ""),
                      typeof r.details.account === "string" ? r.details.account : null,
                    ),
                  }
                : typeof r.details.serverUrl === "string"
                  ? { ...r.details, serverUrl: serverUrlShown(r.details.serverUrl) }
                  : r.details,
          ),
    runId: r.runId,
    channelId: r.channelId,
    channel: (r.channelId && (channelById.get(r.channelId) as AuditRow["channel"])) || null,
    onBehalfOf: r.onBehalfOfUserId ? { id: r.onBehalfOfUserId, name: userName.get(r.onBehalfOfUserId) ?? null } : null,
    outcome: r.outcome ?? null,
    approval: (() => {
      const a = approvalById.get(approvalOf(r) ?? "");
      if (!a) return null;
      return {
        id: a.id,
        status: a.status,
        decidedBy: a.decidedBy ? { id: a.decidedBy, name: userName.get(a.decidedBy) ?? null } : null,
      };
    })(),
    secret: secretById.get(secretOf(r) ?? "") ?? null,
    seq: r.seq ?? null,
    hash: r.hash ?? null,
    operationId: r.operationId ?? null,
    operation:
      r.action === "audit.operation"
        ? {
            kind: String(r.details.kind ?? ""),
            summary: String(r.details.summary ?? ""),
            count: Number(r.details.count ?? 0),
          }
        : null,
    cause: r.cause ?? null,
    annotations: annotations
      .filter((a) => a.id !== r.id && annotationCovers(a, r))
      .map((a) => ({ id: a.id, at: a.at, note: a.note, key: a.key })),
  }));
}

// ── Exporting it ──────────────────────────────────────────────────────────

/** The filters a read or an export was made with, as `audit.read` and `audit.exported` record them. */
function filtersShown(filter: AuditFilter): Record<string, unknown> {
  const { before: _before, limit: _limit, ...rest } = filter;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== false && v !== ""));
}

/** The most rows one export carries. */
export const AUDIT_EXPORT_MAX = 2000;
export type AuditExportFormat = "csv" | "json";

const CSV_HEADER = [
  "id",
  "at",
  "actor_type",
  "actor_id",
  "actor_name",
  "action",
  "target_type",
  "target_id",
  "outcome",
  "channel_name",
  "on_behalf_of",
  "refusal",
  "reason",
  "title",
  "seq",
  "hash",
  "operation_id",
  "cause",
  "annotations",
];

/**
 * One CSV cell: a text a spreadsheet would read as a formula (`=`, `+`, `-`, `@`, tab, carriage return first) gets a
 * leading `'`, then RFC 4180 quoting where a comma, quote or line break needs it.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

const detailText = (row: AuditRow, key: string) => {
  const v = row.details[key];
  return typeof v === "string" ? v : "";
};

/** Rows as the export's CSV (also the evidence pack's trail, docs/adr/doug-0152-auditable-ai-governance.md). */
export function auditCsv(rows: AuditRow[]): string {
  const lines = rows.map((r) =>
    [
      r.id,
      r.at,
      r.actor.type,
      r.actor.id,
      r.actor.name,
      r.action,
      r.target.type,
      r.target.id,
      r.outcome,
      r.channel?.name,
      r.onBehalfOf ? (r.onBehalfOf.name ?? r.onBehalfOf.id) : "",
      detailText(r, "refusal"),
      detailText(r, "reason"),
      detailText(r, "title"),
      r.seq,
      r.hash,
      r.operationId,
      r.cause ? `${r.cause.type}:${r.cause.id ?? ""}` : "",
      r.annotations.map((a) => a.note).join(" | "),
    ]
      .map(csvCell)
      .join(","),
  );
  // The byte order mark lets spreadsheets read it as UTF-8.
  return `\uFEFF${[CSV_HEADER.join(","), ...lines].join("\r\n")}\r\n`;
}

/**
 * Up to `max` rows newest first, read page by page through `listAudit` (so with its permission and masking), and
 * whether more were left out.
 */
export async function collectAudit(
  db: Database,
  actorId: string,
  orgId: string,
  filter: Omit<AuditFilter, "before" | "limit">,
  max: number,
): Promise<{ rows: AuditRow[]; truncated: boolean }> {
  const rows: AuditRow[] = [];
  let before: string | undefined;
  do {
    const page = await listAudit(
      db,
      actorId,
      orgId,
      { ...filter, before, limit: AUDIT_PAGE_MAX },
      { recordRead: false },
    );
    rows.push(...page.rows);
    before = page.next ?? undefined;
  } while (before && rows.length < max);
  return { rows: rows.slice(0, max), truncated: rows.length > max || before !== undefined };
}

/**
 * The audit log as a file, newest first, at most `AUDIT_EXPORT_MAX` rows. Read page by page through `listAudit`, so
 * the file holds exactly what its reader is shown there: the same permission, hidden titles, others' own connections
 * and masked secrets.
 */
export async function exportAudit(
  db: Database,
  actorId: string,
  orgId: string,
  filter: Omit<AuditFilter, "before" | "limit"> = {},
  format: AuditExportFormat = "csv",
): Promise<{ filename: string; contentType: string; body: string }> {
  const { rows: kept } = await collectAudit(db, actorId, orgId, filter, AUDIT_EXPORT_MAX);
  const name = `audit-${orgId.slice(0, 8)}`;
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "audit.exported",
    target: { type: "audit_log", id: null },
    details: { filters: filtersShown(filter), count: kept.length, format },
  });
  if (format === "json") {
    return {
      filename: `${name}.json`,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ exportedAt: new Date().toISOString(), count: kept.length, rows: kept }, null, 2),
    };
  }
  return { filename: `${name}.csv`, contentType: "text/csv; charset=utf-8", body: auditCsv(kept) };
}
