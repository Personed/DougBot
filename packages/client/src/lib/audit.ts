import type { TFunction } from "i18next";
import type { AuditIntegrity, AuditQuery, AuditRow } from "../api/types";
import { serviceKey, toolActivity } from "./activity";
import { approvalTitle } from "./approval-words";
import { billingHoldOf } from "./billing";
import { reviewFlaggedOf } from "./errors";
import { lowerFirst } from "./format";
import { COMPUTERS_ROW } from "./roles";
import { stepLabel, toolWhy } from "./work";

/*
 * Configurações › Auditoria in words, for the web and the phone alike: the shortcuts on top, a row's sentence
 * (who, what), the line under it (about what, asked by whom, where), how it ended and its panel's facts.
 */

export const TOOL_CALL = "tool.call";

/**
 * The shortcuts over the list: one view at a time. `settings`: workspace, agent, access and governance configuration
 * changes; `guardrails`: only guardrail and security events (docs/adr/doug-0136-guardrails-and-governance.md).
 */
export type AuditShow = "all" | "settings" | "guardrails" | "problems" | "waiting" | "people";
export const AUDIT_SHOWS: readonly AuditShow[] = ["all", "settings", "guardrails", "problems", "waiting", "people"];

/** The period the list covers, counted back from now (ADR doug-0136). */
export type AuditRange = "7d" | "30d" | "90d" | "all";
export const AUDIT_RANGES: readonly AuditRange[] = ["7d", "30d", "90d", "all"];
const RANGE_DAYS: Record<Exclude<AuditRange, "all">, number> = { "7d": 7, "30d": 30, "90d": 90 };

/** Where a period starts, as the server's `from` (ISO); undefined for all time. */
export function auditRangeFrom(range: AuditRange, now = new Date()): string | undefined {
  if (range === "all") return undefined;
  return new Date(now.getTime() - RANGE_DAYS[range] * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * What a shortcut and the agent filter (an agent's id, or null for every agent) ask the server. An agent: what it did
 * and what people applied from its cards (`via`, ADR 0137). `extra`: the search's words and the period (ADR doug-0136).
 */
export function auditQueryOf(
  show: AuditShow,
  agentId: string | null,
  extra?: { q?: string; range?: AuditRange; now?: Date },
): AuditQuery {
  const q = extra?.q?.trim();
  const from = extra?.range && extra.range !== "all" ? auditRangeFrom(extra.range, extra.now) : undefined;
  const more: AuditQuery = { ...(q ? { q } : {}), ...(from ? { from } : {}) };
  const agent: AuditQuery = agentId ? { via: agentId } : {};
  if (show === "problems") return { ...agent, outcome: ["refused", "failed"], ...more };
  if (show === "waiting") return { ...agent, waiting: true, ...more };
  if (show === "guardrails") return { ...agent, guardrailsOnly: true, ...more };
  if (show === "settings") return { configOnly: true, ...more };
  if (show === "people") return { actorType: "person", kind: "change", ...more };
  return { ...agent, ...more };
}

export const auditStr = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** A call that didn't go through: refused (by the Tool Gateway, a rule, a person) or failed. */
const notThrough = (row: AuditRow) =>
  row.action === TOOL_CALL && (row.outcome === "refused" || row.outcome === "failed");

/**
 * A row's reason as its panel says it: a billing hold's code (ADR 0079) and the category an automatic review hold
 * names (`review.<category>`) in words, never as they come. A call that didn't go through says why only in words, by
 * its refusal's code (`details.refusal`, as its line in the chat): what the tool said goes to the technical part.
 */
export function auditReason(t: TFunction, row: AuditRow): string | null {
  if (notThrough(row)) {
    const refusal = auditStr(row.details.refusal);
    // A guardrail's refusal (ADR doug-0136) has the audit's own words; the rest are the chat's.
    if (refusal && GUARDRAIL_REFUSALS.has(refusal)) return t(`audit.refusal.${refusal}` as never);
    return toolWhy(t, { refusal });
  }
  const reason = auditStr(row.details.reason);
  if (!reason || row.action !== "organization.standing_changed" || row.details.to !== "hold") return reason;
  const billing = billingHoldOf({ state: "hold", reason });
  if (billing) return t(`standing.notification.billing.${billing}`);
  const flagged = reviewFlaggedOf(reason);
  return flagged ? t(`standing.cloud.reviewWhat.${flagged}`) : reason;
}

/** The refusals a guardrail writes (`GUARDRAIL_REFUSALS` in `packages/engine/src/guardrails.ts`). */
const GUARDRAIL_REFUSALS = new Set([
  "guardrail_paused",
  "guardrail_domain",
  "guardrail_outbound",
  "guardrail_approval",
  "guardrail_dlp",
]);

/** The guardrails' own audit actions (`GUARDRAIL_AUDIT_ACTIONS`), each with a sentence of its own. */
const GUARDRAIL_ACTIONS = ["policies_updated", "pause_changed", "agent_pause_changed", "dlp_detected"] as const;

/** The audit action the Tool Gateway writes for a page that hid instructions for agents (ADR 0117 addendum). */
export const PROMPT_INJECTION_ACTION = "guardrail.prompt_injection";

/** The longest a name or a title is shown on a line; the whole of it is in the row's detail (ADR doug-0152). */
export const AUDIT_NAME_MAX = 80;

/** A name or a title cut at `AUDIT_NAME_MAX` characters, with an ellipsis; whole when it fits. */
export function auditCut(text: string, max = AUDIT_NAME_MAX): string {
  const chars = [...text];
  return chars.length > max
    ? `${chars
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`
    : text;
}

/**
 * Who did it, always said (docs/adr/doug-0152-auditable-ai-governance.md): "Sistema", "Rotina Resumo", "Ada em nome de
 * Ana" (a change an agent, the system or a routine made for someone; an agent's tool call says who asked under its
 * line instead).
 */
export function auditActorName(t: TFunction, row: AuditRow): string {
  const person = row.onBehalfOf ? auditCut(row.onBehalfOf.name ?? t("audit.removed")) : null;
  const forSomeone = person && row.action !== TOOL_CALL;
  if (row.actor.type === "system") return forSomeone ? t("audit.actor.systemFor", { person }) : t("audit.actor.system");
  if (row.actor.type === "routine") {
    const name = auditCut(row.actor.name ?? t("audit.removed"));
    return forSomeone ? t("audit.actor.routineFor", { name, person }) : t("audit.actor.routine", { name });
  }
  const name = auditCut(row.actor.name ?? t("audit.removed"));
  if (row.actor.type === "agent" && forSomeone) return t("audit.actor.agentFor", { name, person });
  return name;
}

/** Why the system acted, said under its line: what set it off, and the reason it wrote (cut; whole in the detail). */
export function auditSystemReason(t: TFunction, row: AuditRow): string | null {
  if (row.actor.type === "person" || row.action === TOOL_CALL) return null;
  const reason = auditStr(row.details.reason);
  const cause = row.cause ? t(`audit.actor.cause.${row.cause.type}`) : null;
  const parts = [cause, reason ? auditCut(reason) : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** An operation's line (`audit.operation`): "Limpeza do sistema: 403 linhas". */
export function auditOperationText(t: TFunction, row: AuditRow): string | null {
  const op = row.operation;
  if (!op) return null;
  const known = OPERATION_KINDS.find((k) => k === op.kind);
  return known
    ? t(`audit.operation.kind.${known}`, { n: op.count })
    : t("audit.operation.other", { summary: auditCut(op.summary), n: op.count });
}

/** The operations the apps have words for; any other reads as its summary. */
const OPERATION_KINDS = ["duplicate_cleanup", "sync", "bulk_change"] as const;

/** A correction over a row, in the reader's words where it is a known one; else its note as written. */
export function auditAnnotationText(t: TFunction, a: AuditRow["annotations"][number]): string {
  if (a.key?.startsWith("twin-loop-2026-11-17")) return t("audit.annotation.twinLoop");
  return a.note;
}

/** What "Verificar integridade" found, in words. */
export function auditIntegrityText(t: TFunction, r: AuditIntegrity): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  if (r.headSeq === 0) lines.push(t("audit.integrity.empty"));
  else if (r.firstBreak) {
    lines.push(t("audit.integrity.broken", { seq: r.firstBreak.seq }));
    lines.push(t(`audit.integrity.why.${r.firstBreak.why}`));
  } else if (r.fromSeq > 1) lines.push(t("audit.integrity.recent", { n: r.checked, from: r.fromSeq, head: r.headSeq }));
  else lines.push(t("audit.integrity.whole", { n: r.checked, head: r.headSeq }));
  if (r.checkpoints.length) {
    const good = r.checkpoints.filter((c) => c.ok).length;
    lines.push(t("audit.integrity.checkpoints", { good, total: r.checkpoints.length }));
  }
  if (r.unchained > 0) lines.push(t("audit.integrity.unchained", { n: r.unchained }));
  return { ok: r.ok, lines };
}

const PORTAL_CLIENT_AUDIT: Record<string, "made" | "renamed" | "hidden" | "shown" | "color" | "logo" | "logoRemoved"> =
  {
    "portal.client_made": "made",
    "portal.client_renamed": "renamed",
    "portal.client_hidden": "hidden",
    "portal.client_shown": "shown",
    "portal.client_color_set": "color",
    "portal.client_logo_set": "logo",
    "portal.client_logo_removed": "logoRemoved",
  };

/** "Usou o Gmail", "Criou uma tarefa", "Aprovou um pedido", "Criou uma rotina". */
export function auditPhrase(t: TFunction, row: AuditRow, locale?: string): string {
  if (row.action === TOOL_CALL) {
    const kind = auditStr(row.details.kind);
    const connector = auditStr(row.details.connector);
    if (connector) return t(kind === "read" ? "audit.call.consulted" : "audit.call.used", { app: connector });
    if (kind === "computer") return t("audit.call.computer");
    // The chat's words for our own tools ("Criou uma tarefa"); its guesses from a name's prefix ("Leu o
    // Drive" for `drive_delete`) only fit reads, so anything else says the tool's name.
    const guessed = toolActivity(row.target.id, null, null);
    const activity =
      (guessed.kind === "consulting" || guessed.kind === "readingDrive") && kind !== "read"
        ? { kind: "usingTool" as const }
        : guessed;
    return stepLabel(t, { ...activity, tool: row.target.id ?? "" }, locale);
  }
  if (row.action === PROMPT_INJECTION_ACTION) return t("governance.incidents.kind.prompt_injection");
  if (row.action.startsWith("guardrails.")) {
    const what = GUARDRAIL_ACTIONS.find((s) => s === row.action.slice("guardrails.".length));
    if (what) return t(`audit.change.guardrails.${what}`);
  }
  if (row.action === "agent.merged_without_asking") {
    return t("audit.change.mergedWithoutAsking", { repo: row.target.id ?? "" });
  }
  if (row.action === "issue.status_auto_changed") {
    const to = auditStr(row.details.to);
    const status = to ? t(`issues.status.${to}`, { defaultValue: to }) : "";
    const reasonKey = auditStr(row.details.reason);
    const reason = reasonKey ? t(`issues.autoReason.${reasonKey}`, { defaultValue: reasonKey }) : "";
    return t("audit.change.issueStatusAutoChanged", {
      number: row.details.number ? String(row.details.number) : "",
      status,
      reason,
    });
  }
  // A post an administrator approved in the client's place at the approval portal (ADR 9001 §19).
  if (row.action === "portal.approved_for_client") {
    return t("audit.change.portalApprovedForClient", { title: auditStr(row.details.title) ?? "" });
  }
  // How one of the approval portal's clients is known (ADR 9001, addendum 2026-11-18).
  const portalClient = PORTAL_CLIENT_AUDIT[row.action];
  if (portalClient)
    return t(`audit.change.portalClient.${portalClient}`, { client: auditStr(row.details.client) ?? "" });
  const [area = "", rest = ""] = row.action.split(".");
  if (area === "approval") {
    const status = (["approved", "refused", "expired"] as const).find((s) => s === rest);
    if (status) return t(`audit.change.approval.${status}`);
  }
  if (area === "member") {
    const what = (["joined", "left", "role_changed"] as const).find((s) => s === rest);
    if (what) return t(`audit.change.member.${what}`);
  }
  // "Quem pode…" (ADR 0085 addendum of 2026-11-13): the row, in the permission's own words.
  if (row.action === "role.permission_set") {
    const key = auditStr(row.details.row);
    if (key === COMPUTERS_ROW) return t("audit.change.role.permission_set_computers");
    if (key) return t("audit.change.role.permission_set", { short: t(`permissions.${key}.short` as never) });
  }
  // AI apps (ADR 0119): the app's or the token's name, as it was shown when it happened.
  if (area === "apps") {
    const what = (
      ["connected", "scopes_changed", "disconnected", "token_created", "token_revoked", "message_sent"] as const
    ).find((s) => s === rest);
    const app = auditStr(row.details.app) ?? auditStr(row.details.client);
    if (what && app) return t(`audit.change.apps.${what}`, { app });
  }
  // The Vault (ADR 0144): its own sentences, since a value shown or copied and a password manager connected don't
  // read as "<verb> <area>".
  if (area === "vault") {
    const what = VAULT_ACTIONS.find((s) => s === rest);
    if (what) return t(`audit.change.vault.${what}`);
  }
  const last = (rest.split("_").at(-1) ?? "").replace("cancelled", "canceled");
  const verb = VERBS.find((v) => v === last) ?? "other";
  const where = AREAS.find((a) => a === area) ?? "other";
  return t("audit.change.pattern", {
    verb: t(`audit.change.verb.${verb}`),
    area: t(`audit.change.area.${where}`),
  });
}

/** The sentence in two parts, so the name can be drawn bold. An operation's line is its own text. */
export function auditSentence(t: TFunction, row: AuditRow, locale: string): { name: string | null; text: string } {
  const name = auditActorName(t, row);
  const text = auditOperationText(t, row) ?? auditPhrase(t, row, locale);
  return { name, text: lowerFirst(text, locale) };
}

/** The Vault's actions (ADR 0144), each with a sentence of its own. */
const VAULT_ACTIONS = [
  "item_created",
  "item_changed",
  "item_deleted",
  "item_moved",
  "item_used",
  "imported",
  "keys_imported",
  "connection_added",
  "connection_changed",
  "connection_removed",
] as const;

/** A change's action is `area.what_happened`: its last word is the verb ("page_created" → created). */
const VERBS = [
  "created",
  "deleted",
  "updated",
  "changed",
  "connected",
  "disconnected",
  "reconnected",
  "removed",
  "added",
  "started",
  "stopped",
  "paused",
  "renamed",
  "restored",
  "moved",
  "activated",
  "imported",
  "shared",
  "uploaded",
  "requested",
  "delivered",
  "declined",
  "expired",
  "canceled",
  "sent",
  "push",
  "fetch",
  "exec",
  "resent",
  "revoked",
  "archived",
  "shown",
  "copied",
  "used",
] as const;
const AREAS = [
  "routine",
  "wiki",
  "mission",
  "thread",
  "channel",
  "artifact",
  "agent",
  "machine",
  "sandbox",
  "connector",
  "database",
  "mail_account",
  "mail",
  "secret",
  "skill",
  "storage",
  "organization",
  "account",
  "github_app",
  "git",
  "import",
  "webhook",
  "issue",
  "message",
  "run",
  "member",
  "invitation",
  "credential",
  "vault",
  "video_review",
  // Doug Wallet's services, switched on and off (docs/adr/doug-0135-doug-wallet.md §9).
  "wallet",
] as const;

/** What a call or a change didn't go through with, in the tool's own words (often English): the technical part's. */
export const auditToolSaid = (row: AuditRow) => (notThrough(row) ? auditStr(row.details.reason) : null);

/** A call's title as its approval card says it, in the person's language (the server's is English). */
function auditCallTitle(t: TFunction, row: AuditRow) {
  const title = auditStr(row.details.title);
  if (!title) return null;
  const input = row.details.input;
  const params = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  // The row keeps the connection's label ("GitHub"): its key tells the tool's own name apart from it.
  const label = auditStr(row.details.connector);
  return approvalTitle(t, { tool: row.target.id ?? "", title, params, connector: label ? serviceKey(label) : null });
}

/** What the row is about in its own words (the call's title in the person's words, a change's name), whole. */
export const auditHintFull = (t: TFunction, row: AuditRow) =>
  (row.action === TOOL_CALL ? auditCallTitle(t, row) : auditStr(row.details.title)) ??
  auditStr(row.details.name) ??
  auditStr(row.details.label) ??
  auditStr(row.details.subject) ??
  auditStr(row.details.email);

/** The same, cut at `AUDIT_NAME_MAX` for a line (an 822-character label once filled a screen). */
export const auditHint = (t: TFunction, row: AuditRow) => {
  const hint = auditHintFull(t, row);
  return hint ? auditCut(hint) : null;
};

/** Where it happened: "#geral", "conversa privada". */
export function auditWhere(t: TFunction, row: AuditRow) {
  const c = row.channel;
  if (!c) return null;
  if (c.kind === "dm") return t("audit.where.dm");
  return `#${auditCut(c.name)}`;
}

/** The routine behind a call, by name. */
export const auditRoutine = (row: AuditRow) => auditStr((row.details.routine as { name?: unknown } | undefined)?.name);

/** Who is behind a call: "pedido por Ana", "rotina Resumo", "por conta própria". */
export function auditBehind(t: TFunction, row: AuditRow) {
  const behind = auditStr(row.details.behind);
  if (behind === "person" && row.onBehalfOf) {
    return t("audit.behind.person", { name: auditCut(row.onBehalfOf.name ?? t("audit.removed")) });
  }
  if (behind === "routine") {
    const name = auditRoutine(row);
    return name ? t("audit.behind.routine", { name: auditCut(name) }) : t("audit.behind.routineAny");
  }
  if (behind === "unattended") return t("audit.behind.unattended");
  return null;
}

/** The line under the sentence: about what · who asked · where. */
export function auditSubLine(t: TFunction, row: AuditRow) {
  return [auditHint(t, row), auditBehind(t, row), auditWhere(t, row)].filter(Boolean).join(" · ");
}

/**
 * How it ended, as each app draws it: `done` (green), `waiting` (amber), `refused` and `failed` (their own
 * mark), or `neutral` (a person's decision, an expiry).
 */
export type AuditMood = "done" | "waiting" | "refused" | "failed" | "neutral";
/** The mark beside the words (each app has its own icon for it). */
export type AuditMark = "check" | "block" | "clock" | "stop" | "alert" | "waiting";
export interface AuditOutcome {
  mood: AuditMood;
  mark: AuditMark;
  text: string;
}

/**
 * How it ended: a call's outcome (a waiting call says what became of its approval or of the secret it asked
 * for); an approval's decision. Null for the rest.
 */
export function auditOutcome(t: TFunction, row: AuditRow): AuditOutcome | null {
  if (row.action === TOOL_CALL) {
    if (row.outcome === "pending" && row.approval && row.approval.status !== "pending") {
      const s = row.approval.status;
      if (s === "approved") return { mood: "neutral", mark: "check", text: t("audit.outcome.approved") };
      if (s === "refused") return { mood: "refused", mark: "block", text: t("audit.outcome.refusedByPerson") };
      if (s === "expired") return { mood: "neutral", mark: "clock", text: t("audit.outcome.expired") };
      return { mood: "neutral", mark: "stop", text: t("audit.outcome.canceled") };
    }
    if (row.outcome === "pending" && row.secret && row.secret.status !== "pending") {
      const s = row.secret.status;
      if (s === "delivered") return { mood: "neutral", mark: "check", text: t("audit.outcome.delivered") };
      if (s === "declined") return { mood: "refused", mark: "block", text: t("audit.outcome.declined") };
      if (s === "expired") return { mood: "neutral", mark: "clock", text: t("audit.outcome.expired") };
      return { mood: "neutral", mark: "stop", text: t("audit.outcome.canceled") };
    }
    if (row.outcome === "done") return { mood: "done", mark: "check", text: t("audit.outcome.done") };
    if (row.outcome === "failed") return { mood: "failed", mark: "alert", text: t("audit.outcome.failed") };
    if (row.outcome === "refused") return { mood: "refused", mark: "block", text: t("audit.outcome.refused") };
    if (row.outcome === "pending") {
      const text = row.secret ? t("audit.outcome.pendingSecret") : t("audit.outcome.pending");
      return { mood: "waiting", mark: "waiting", text };
    }
    return null;
  }
  if (row.action === "approval.approved") return { mood: "neutral", mark: "check", text: t("audit.outcome.approved") };
  if (row.action === "approval.refused") {
    return { mood: "neutral", mark: "block", text: t("audit.outcome.refusedByPerson") };
  }
  if (row.action === "approval.expired") return { mood: "neutral", mark: "clock", text: t("audit.outcome.expired") };
  return null;
}

/** Which heading the reason gets in the panel ("Por que foi recusado", "O que deu errado"…). */
export const auditReasonKey = (row: AuditRow) =>
  row.outcome === "refused" || row.outcome === "failed" || row.outcome === "pending" ? row.outcome : "other";

/** The approval as it stands now: "Aprovado por Ana", "Ainda ninguém respondeu". */
export function auditApprovalText(t: TFunction, a: NonNullable<AuditRow["approval"]>) {
  const who = a.decidedBy?.name ?? t("audit.panel.someone");
  if (a.status === "pending") return t("audit.panel.approvalWaiting");
  if (a.status === "approved") return t("audit.panel.approvalApproved", { name: who });
  if (a.status === "refused") return t("audit.panel.approvalRefused", { name: who });
  if (a.status === "expired") return t("audit.panel.approvalExpired");
  return t("audit.panel.approvalCanceled");
}

/** The secret a call asked for, as it stands now: "Entregue", "Recusado", "Ainda ninguém respondeu". */
export function auditSecretText(t: TFunction, s: NonNullable<AuditRow["secret"]>) {
  if (s.status === "pending") return t("audit.panel.approvalWaiting");
  if (s.status === "delivered") return t("audit.panel.secretDelivered");
  if (s.status === "declined") return t("audit.panel.secretDeclined");
  if (s.status === "expired") return t("audit.panel.approvalExpired");
  return t("audit.panel.approvalCanceled");
}

/** A value the audit kept hidden (a secret-looking field's). */
export const AUDIT_HIDDEN = "***";

/**
 * A change's details worth showing: never an id (`connectionId`, `agentIds`…), nor the call's own fields, nor what has
 * its own place (a DLP detection's findings, `auditDlp`; the sites that hid instructions, `auditHiddenHosts`).
 */
const HIDDEN_DETAILS = new Set([
  "kind",
  "behind",
  "input",
  "reason",
  "refusal",
  "routine",
  "dlp",
  "hiddenInstructions",
  "personalOf",
]);
const AN_ID = /(?:^ids?|Ids?|_ids?)$/;
export function auditDetailEntries(details: Record<string, unknown>): [string, unknown][] {
  return Object.entries(details).filter(([k, v]) => !HIDDEN_DETAILS.has(k) && !AN_ID.test(k) && v !== null && v !== "");
}

/** A kept value as text (a nested one as JSON). */
export const auditValueText = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/** One changed field in an audit row's details: its name when known, and its values before and after. */
export interface AuditDiffEntry {
  field: string | null;
  before: unknown;
  after: unknown;
}

const DIFF_PAIRS: readonly [string, string][] = [
  ["before", "after"],
  ["from", "to"],
  ["previous", "next"],
];

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const diffPairOf = (obj: Record<string, unknown>): [string, string] | null => {
  for (const pair of DIFF_PAIRS) {
    if (pair[0] in obj && pair[1] in obj) return pair;
  }
  return null;
};

const sameDiffValue = (a: unknown, b: unknown) => {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

/**
 * Extracts scannable before → after changes from a row's details (`before`/`after`, `from`/`to`, `previous`/`next`
 * pairs, per-field diff objects, or arrays of `{ name, before, after }`), preserving `AUDIT_HIDDEN` secret masking,
 * and returns the remaining non-diff detail entries so nothing is duplicated.
 */
export function auditDiffEntries(details: Record<string, unknown>): {
  diffs: AuditDiffEntry[];
  remaining: [string, unknown][];
} {
  const diffs: AuditDiffEntry[] = [];
  const consumed = new Set<string>();

  const topPair = diffPairOf(details);
  if (topPair) {
    const [beforeKey, afterKey] = topPair;
    const beforeVal = details[beforeKey];
    const afterVal = details[afterKey];
    consumed.add(beforeKey);
    consumed.add(afterKey);
    if (isPlainRecord(beforeVal) && isPlainRecord(afterVal)) {
      const keys = new Set([...Object.keys(beforeVal), ...Object.keys(afterVal)]);
      let added = 0;
      for (const key of keys) {
        if (AN_ID.test(key)) continue;
        const b = beforeVal[key];
        const a = afterVal[key];
        if (b === AUDIT_HIDDEN || a === AUDIT_HIDDEN || !sameDiffValue(b, a)) {
          diffs.push({ field: key, before: b, after: a });
          added++;
        }
      }
      if (added === 0 && !sameDiffValue(beforeVal, afterVal)) {
        diffs.push({ field: null, before: beforeVal, after: afterVal });
      }
    } else {
      diffs.push({ field: null, before: beforeVal, after: afterVal });
    }
  }

  const remaining: [string, unknown][] = [];
  for (const [k, v] of auditDetailEntries(details)) {
    if (consumed.has(k)) continue;
    if (isPlainRecord(v)) {
      const pair = diffPairOf(v);
      if (pair && Object.keys(v).length === 2) {
        diffs.push({ field: k, before: v[pair[0]], after: v[pair[1]] });
        continue;
      }
    }
    if (Array.isArray(v) && v.length > 0 && v.every((item) => isPlainRecord(item) && diffPairOf(item) !== null)) {
      for (const item of v as Record<string, unknown>[]) {
        const pair = diffPairOf(item);
        if (!pair) continue;
        const field = auditStr(item.name) ?? auditStr(item.field) ?? auditStr(item.key) ?? k;
        diffs.push({ field, before: item[pair[0]], after: item[pair[1]] });
      }
      continue;
    }
    remaining.push([k, v]);
  }

  return { diffs, remaining };
}

/** One detector's findings in a DLP detection: its name in words, how many and samples already masked. */
export interface AuditDlpFinding {
  detector: string;
  label: string;
  count: number;
  samples: string[];
}

const DLP_ACTIONS = ["audit", "approve", "block", "redact"] as const;
const DLP_DETECTORS = ["cpf", "cnpj", "creditCard", "email", "phoneBr", "pixKey", "customTerm"] as const;

/**
 * What a DLP detection found (`details.dlp`, ADR doug-0136): what the policy did, in words, and each detector's count
 * with its masked samples. The engine keeps only masked samples (`maskDlpSample`); a sample that still reads as a raw
 * value (no mask character) is dropped here too. Null for a row without one.
 */
export function auditDlp(t: TFunction, row: AuditRow): { action: string | null; findings: AuditDlpFinding[] } | null {
  const dlp = row.details.dlp;
  if (!dlp || typeof dlp !== "object" || Array.isArray(dlp)) return null;
  const d = dlp as { action?: unknown; findings?: unknown };
  const mode = DLP_ACTIONS.find((a) => a === d.action);
  const findings = (Array.isArray(d.findings) ? d.findings : []).flatMap((f): AuditDlpFinding[] => {
    if (!f || typeof f !== "object") return [];
    const { detector, count, samplesMasked } = f as { detector?: unknown; count?: unknown; samplesMasked?: unknown };
    const id = auditStr(detector);
    if (!id) return [];
    const known = DLP_DETECTORS.find((k) => k === id);
    const samples = (Array.isArray(samplesMasked) ? samplesMasked : [])
      .filter((v): v is string => typeof v === "string" && MASKED.test(v))
      .slice(0, 3);
    return [
      {
        detector: id,
        label: known ? t(`governance.dlp.detector.${known}`) : humanWord(id),
        count: typeof count === "number" && count > 0 ? count : 1,
        samples,
      },
    ];
  });
  if (!mode && findings.length === 0) return null;
  return { action: mode ? t(`audit.dlpAction.${mode}`) : null, findings };
}

/** A masked sample shows its mask (`maskDlpSample`): `***.***.***-12`, `j***@acme.com`, `[REDACTED]`. */
const MASKED = /\*|^\[REDACTED\]$/;
const humanWord = (id: string) =>
  id
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();

/** The sites a read page hid instructions for agents on (`details.hiddenInstructions`): hosts only, never the text. */
export function auditHiddenHosts(row: AuditRow): string[] {
  const value = row.details.hiddenInstructions;
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const hosts = list.flatMap((item) => {
    const host = auditStr(typeof item === "string" ? item : (item as { host?: unknown } | null)?.host);
    return host && HOST.test(host) ? [host.toLowerCase()] : [];
  });
  return [...new Set(hosts)];
}
const HOST = /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/i;
