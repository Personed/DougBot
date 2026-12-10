import { and, type Executor, eq, inArray, isNull, or, schema, sql } from "@dougbot/db";
import { CONNECTOR_CATALOG, fillTitle } from "./connectors/catalog";
import { type ConnectorConnection, toolPrefixOfConnection } from "./connectors/connections";
import { COMPOSIO_ANY_ACTION, COMPOSIO_EXECUTOR, isCustom } from "./connectors/custom";
import { exposedToolName } from "./connectors/mcp";
import { NATIVE_SERVICES } from "./connectors/native/services";
import { ValidationError } from "./errors";
import { cutMarked, cutText, pgSafeText } from "./format";
import { mailboxAddresses } from "./mail/accounts";
import { draftCard, sendCard } from "./mail/card";
import { agentMailPolicies } from "./mail/policies";
import { type MailPreview, parseMailDetail } from "./mail/preview";
import { isEmailAddress, matchesAddressRules, normalizeAddress } from "./mail/text";
import type { Approval } from "./tools/gateway";
import { type JsonSchema, validateJson } from "./tools/json-schema";
import { WHATSAPP_TEXT_MAX } from "./whatsapp/conversations";
import { whatsappSendCard } from "./whatsapp/send-card";

/**
 * Editable outbound drafts (docs/adr/doug-0131-editable-approval-drafts.md): the person approving a message may
 * change its words before it goes out. The server alone says what can change, per call: the allowlist below is the
 * whole of it, and never a recipient (but a mailbox's Bcc, held to its rules), a conversation, an account, the
 * tool, its scope or its connection. The edited params are what the approval is then hashed to.
 */

const { auditLog, connectorConnections, connectorToolPins, mailAccounts } = schema;

export const DRAFT_FIELDS = ["from", "subject", "body", "bcc"] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];

/** What an approver changes: only the fields the approval's `editableDraft` offers. */
export interface ApprovalEdits {
  subject?: string;
  body?: string;
  bcc?: string[];
  from?: string;
}

/** What of a waiting request its approver may edit, with each field's whole current value. */
export interface ApprovalDraft {
  /** Null: this call has no subject that can change (a reply or a forward keeps its thread's). */
  subject: { value: string; maxLength: number; required: boolean } | null;
  body: { value: string; maxLength: number; required: boolean };
  /** A mailbox's hidden copies; null for everything else. */
  bcc: { value: string[]; max: number } | null;
  /** The addresses the agent may send this from; null when there is no choice. */
  from: { value: string; options: string[] } | null;
}

const MAIL_VERBS = ["send", "reply", "forward", "draft"] as const;
type MailVerb = (typeof MAIL_VERBS)[number];

const MAIL_BODY_MAX = 100_000;
const MAIL_SUBJECT_MAX = 500;
const BCC_MAX = 50;
const MESSAGE_BODY_MAX = 100_000;
const MESSAGE_SUBJECT_MAX = 998;
/** `APPROVAL_DETAIL_CHARS` and the title's cut in the gateway, kept the same for the rewritten card. */
const TITLE_CHARS = 300;
const NOTE_BODY_CHARS = 4000;
/** A connected tool's exposed name is cut here (`exposedToolName`). */
const TOOL_NAME_MAX = 64;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const addresses = (v: unknown) =>
  (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []).map(normalizeAddress).filter(Boolean);
const lines = (v: string) => v.replace(/\r\n?/g, "\n");

type Row = Pick<
  Approval,
  | "id"
  | "orgId"
  | "agentId"
  | "runId"
  | "missionId"
  | "status"
  | "tool"
  | "connectionId"
  | "params"
  | "title"
  | "detail"
>;

interface Written {
  params: Record<string, unknown>;
  title: string;
  detail: string;
}

interface DraftPlan {
  draft: ApprovalDraft;
  /** Bcc addresses this agent may use (empty: any). */
  allowedRecipients: string[];
  /** A connected app's own rules for a field, when its input schema is known. */
  rules: Partial<Record<"body" | "subject", JsonSchema>>;
  /** The call and its card with these values written in; only changed fields are given. */
  write(changes: ApprovalEdits): Written;
}

// ── Which calls are outbound messages ──────────────────────────────────────────

const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** A word anywhere in the name (or its plural) that makes a call something other than saying words to someone. */
const NEVER = new Set(
  "ad ads api approve archive bash budget campaign cancel charge check code command config count crypto delete deploy donation edit execute fetch find follow funds get gift hide http input invite invoice key like list lookup mark member merge money package pause pay payment payout permission pin port proxy query raw react read refund release remove request rollback run script search settings share shell sql status stdin template terminal tip token transaction transfer trash unpin user view webhook wire workbench".split(
    " ",
  ),
);
const never = (word: string) => NEVER.has(word) || (word.endsWith("s") && NEVER.has(word.slice(0, -1)));
const SAYS = new Set(["send", "reply", "forward", "publish"]);
const MAKES = new Set(["create", "add"]);
const SAID = new Set(["message", "tweet", "reply", "post"]);

/** A connected app's tool that sends, answers, posts or drafts a message, by its own name. */
export function isOutboundMessageTool(name: string) {
  const w = words(name);
  if (w.some(never)) return false;
  if (w.some((x) => SAYS.has(x))) return true;
  if (w.includes("draft")) return w.some((x) => MAKES.has(x) || x === "update" || x === "save");
  if (w.includes("post") && (w.includes("message") || w.includes("tweet"))) return true;
  return w.some((x) => MAKES.has(x)) && w.some((x) => SAID.has(x));
}

/** A tool that runs another by name (`{ name, arguments }`). */
const runsByName = (own: string) => {
  const w = words(own);
  return (
    w.some((x) => ["execute", "invoke", "call", "use", "run"].includes(x)) &&
    w.some((x) => ["tool", "action"].includes(x))
  );
};

const BODY_KEYS = ["text", "body", "message", "content"] as const;
/** Another form of the same text that would be sent instead of, or beside, the one edited. */
const OTHER_FORMS = ["html", "html_body", "htmlBody", "body_html", "blocks", "markdown_text", "rich_text"];
const given = (v: unknown) =>
  !(v === undefined || v === null || v === "" || v === false) && !(Array.isArray(v) && !v.length);

/** The one key a message's text is under, or null: none, two, or another form of it beside. */
function bodyKey(params: Record<string, unknown>) {
  const present = BODY_KEYS.filter((k) => str(params[k]).trim());
  if (present.length !== 1) return null;
  if (OTHER_FORMS.some((k) => given(params[k]))) return null;
  if (params.is_html === true || params.isHtml === true) return null;
  return present[0] ?? null;
}

/** Named as a mailbox's tool that writes a message (a connected app may be named so too). */
const isMailVerbTool = (tool: string) => tool.startsWith("mail_") && MAIL_VERBS.some((v) => tool.endsWith(`_${v}`));

/** Cheap: whether a waiting row could have anything to edit at all (no query). */
function candidate(row: Row) {
  if (row.status !== "pending" || !row.runId || row.missionId) return false;
  if (!row.connectionId) return row.tool === "whatsapp_send";
  if (isMailVerbTool(row.tool)) return true;
  const inner = isObject(row.params.arguments) ? row.params.arguments : null;
  return bodyKey(row.params) !== null || (inner !== null && bodyKey(inner) !== null);
}

// ── One plan per kind of call ──────────────────────────────────────────────────

type Mailbox = typeof mailAccounts.$inferSelect;

function mailPlan(
  row: Row,
  account: Mailbox,
  policy: { fromAddress: string | null; allowedRecipients: string[] },
): DraftPlan | null {
  const verb = MAIL_VERBS.find((v) => row.tool.endsWith(`_${v}`)) as MailVerb;
  const composes = verb === "send" || verb === "draft";
  const p = row.params;
  const kept = parseMailDetail(row.detail);
  // A reply or a forward gets its recipients from the original: without the card's own words they aren't known.
  if (!kept && !composes) return null;
  const preview: MailPreview = kept ?? {
    from: str(p.from) || account.defaultFrom || account.address,
    to: addresses(p.to),
    cc: addresses(p.cc),
    bcc: addresses(p.bcc),
    subject: str(p.subject),
    body: str(p.body),
    original: null,
  };
  const pinned = policy.fromAddress;
  const own = pinned ? [pinned] : [...mailboxAddresses(account)];
  const options = [...new Set(own.map(normalizeAddress))];
  const from = normalizeAddress(preview.from);
  return {
    draft: {
      subject: composes
        ? { value: str(p.subject), maxLength: MAIL_SUBJECT_MAX, required: str(p.subject).trim() !== "" }
        : null,
      body: { value: str(p.body), maxLength: MAIL_BODY_MAX, required: verb !== "forward" },
      bcc: { value: addresses(p.bcc), max: BCC_MAX },
      from: options.length > 1 && options.includes(from) ? { value: from, options } : null,
    },
    allowedRecipients: verb === "draft" ? [] : policy.allowedRecipients,
    rules: {},
    write(changes) {
      const params = { ...p };
      if (changes.subject !== undefined) params.subject = changes.subject;
      if (changes.body !== undefined) params.body = changes.body;
      if (changes.bcc !== undefined) {
        if (changes.bcc.length > 0) params.bcc = changes.bcc;
        else delete params.bcc;
      }
      if (changes.from !== undefined) params.from = changes.from;
      const next: MailPreview = {
        from: changes.from ?? preview.from,
        to: composes ? addresses(params.to) : preview.to,
        cc: composes ? addresses(params.cc) : preview.cc,
        bcc: changes.bcc ?? (composes ? addresses(params.bcc) : preview.bcc),
        subject: composes ? str(params.subject) : preview.subject,
        body: str(params.body),
        original: preview.original,
      };
      const card =
        verb === "draft" ? draftCard(account.address, next, Boolean(str(params.in_reply_to))) : sendCard(verb, next);
      return { params, ...card };
    },
  };
}

function whatsappPlan(row: Row): DraftPlan | null {
  const text = str(row.params.text);
  if (!text.trim()) return null;
  return {
    draft: {
      subject: null,
      body: { value: text, maxLength: WHATSAPP_TEXT_MAX, required: true },
      bcc: null,
      from: null,
    },
    allowedRecipients: [],
    rules: {},
    write(changes) {
      const params = { ...row.params, ...(changes.body !== undefined ? { text: changes.body } : {}) };
      return { params, ...whatsappSendCard(params) };
    },
  };
}

/** A connected app's own name for a tool: the call's name without what its connection adds. */
function ownName(tool: string, connection: ConnectorConnection) {
  let prefix = toolPrefixOfConnection(connection);
  if (CONNECTOR_CATALOG[connection.connector]?.native) prefix = prefix.replace(/-/g, "_");
  const start = `${prefix.replace(/[^a-zA-Z0-9_-]/g, "_")}_`;
  return tool.startsWith(start) ? tool.slice(start.length) : tool;
}

/** `own`: the app's own name for the tool; `pinned`: its input schema, when the server's is kept. */
function connectorPlan(
  row: Row,
  connection: ConnectorConnection,
  own: string,
  pinned: JsonSchema | undefined,
): DraftPlan | null {
  if (own === COMPOSIO_EXECUTOR || COMPOSIO_ANY_ACTION.has(own)) return null;
  const inner = row.params.arguments;
  const wrapped = typeof row.params.name === "string" && isObject(inner) && runsByName(own);
  const called = wrapped ? (row.params.name as string) : own;
  const values = wrapped ? (inner as Record<string, unknown>) : row.params;
  if (!isOutboundMessageTool(called)) return null;
  const key = bodyKey(values);
  if (!key) return null;
  const native = NATIVE_SERVICES[connection.connector]?.tools[own]?.input.properties;
  // A wrapped call's own schema isn't ours to know: the app it runs in has the last word.
  const properties = wrapped ? undefined : (native ?? (pinned?.properties as Record<string, JsonSchema> | undefined));
  const rules: DraftPlan["rules"] = {
    ...(properties?.[key] ? { body: properties[key] } : {}),
    ...(properties?.subject ? { subject: properties.subject } : {}),
  };
  const most = (rule: JsonSchema | undefined, fallback: number) =>
    typeof rule?.maxLength === "number" ? rule.maxLength : fallback;
  const subject = typeof values.subject === "string" ? values.subject : null;
  return {
    draft: {
      subject:
        subject === null
          ? null
          : { value: subject, maxLength: most(rules.subject, MESSAGE_SUBJECT_MAX), required: subject.trim() !== "" },
      body: { value: str(values[key]), maxLength: most(rules.body, MESSAGE_BODY_MAX), required: true },
      bcc: null,
      from: null,
    },
    allowedRecipients: [],
    rules,
    write(changes) {
      const next = {
        ...values,
        ...(changes.body !== undefined ? { [key]: changes.body } : {}),
        ...(changes.subject !== undefined ? { subject: changes.subject } : {}),
      };
      const params = wrapped ? { ...row.params, arguments: next } : next;
      const template = isCustom(connection) ? undefined : CONNECTOR_CATALOG[connection.connector]?.tools[own]?.title;
      let title = row.title;
      if (template && cutMarked(fillTitle(template, row.params), TITLE_CHARS) === row.title) {
        title = fillTitle(template, params);
      } else if (changes.subject !== undefined && subject && row.title.includes(subject)) {
        title = row.title.replace(subject, () => changes.subject as string);
      }
      const head = row.detail.split(" · ")[0] ?? "";
      const detail = [
        ...(head && !head.includes("=") ? [head] : []),
        ...Object.entries(params).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`),
      ].join(" · ");
      return { params, title, detail };
    },
  };
}

/** The plans of the waiting rows that have something to edit, by approval id; no query when none could. */
async function draftPlans(db: Executor, rows: readonly Row[]): Promise<Map<string, DraftPlan>> {
  const out = new Map<string, DraftPlan>();
  const open = rows.filter(candidate);
  if (open.length === 0) return out;
  const orgIds = [...new Set(open.map((r) => r.orgId))];
  const ids = [...new Set(open.flatMap((r) => r.connectionId ?? []))];
  const [mailboxes, connections] = ids.length
    ? await Promise.all([
        db
          .select()
          .from(mailAccounts)
          .where(
            and(inArray(mailAccounts.orgId, orgIds), inArray(mailAccounts.id, ids), isNull(mailAccounts.revokedAt)),
          ),
        db
          .select()
          .from(connectorConnections)
          .where(
            and(
              inArray(connectorConnections.orgId, orgIds),
              inArray(connectorConnections.id, ids),
              isNull(connectorConnections.revokedAt),
            ),
          ),
      ])
    : [[], []];
  const pins = connections.length
    ? await db
        .select({
          connectionId: connectorToolPins.connectionId,
          toolName: connectorToolPins.toolName,
          inputSchema: connectorToolPins.inputSchema,
        })
        .from(connectorToolPins)
        .where(
          and(
            inArray(connectorToolPins.orgId, orgIds),
            inArray(
              connectorToolPins.connectionId,
              connections.map((c) => c.id),
            ),
          ),
        )
    : [];
  for (const row of open) {
    let plan: DraftPlan | null = null;
    const account = isMailVerbTool(row.tool)
      ? mailboxes.find((m) => m.id === row.connectionId && m.orgId === row.orgId)
      : undefined;
    if (!row.connectionId) plan = whatsappPlan(row);
    else if (account) {
      const policy = (await agentMailPolicies(db, row.orgId, row.agentId, [account.id])).get(account.id);
      if (policy) plan = mailPlan(row, account, policy);
    } else {
      const connection = connections.find((c) => c.id === row.connectionId && c.orgId === row.orgId);
      if (connection) {
        const prefix = toolPrefixOfConnection(connection);
        const pin = pins.find(
          (p) => p.connectionId === connection.id && exposedToolName(prefix, p.toolName) === row.tool,
        );
        // A cut name may have lost the word that says what else it does: only the pinned original tells.
        const own = pin?.toolName ?? (row.tool.length < TOOL_NAME_MAX ? ownName(row.tool, connection) : null);
        if (own) plan = connectorPlan(row, connection, own, pin?.inputSchema as JsonSchema | undefined);
      }
    }
    if (plan) out.set(row.id, plan);
  }
  return out;
}

/** What each waiting request offers to edit (`ApprovalView.editableDraft`). */
export async function editableDrafts(db: Executor, rows: readonly Row[]) {
  const plans = await draftPlans(db, rows);
  return new Map([...plans].map(([id, plan]) => [id, plan.draft]));
}

// ── Writing an edit ────────────────────────────────────────────────────────────

const invalid = (message: string, code: string, params?: Record<string, string | number>) =>
  new ValidationError(message, code, params);

function text(value: unknown, field: "body" | "subject", at: { maxLength: number; required: boolean }) {
  if (typeof value !== "string") throw invalid(`\`${field}\` must be text`, "approval.edit_invalid", { field });
  const out = lines(pgSafeText(value));
  if (field === "subject" && out.includes("\n")) throw invalid("A subject is one line", "approval.subject_one_line");
  if (at.required && !out.trim()) {
    throw field === "body"
      ? invalid("Write the text", "approval.body_required")
      : invalid("Write the subject", "approval.subject_required");
  }
  if (out.length > at.maxLength) {
    throw invalid(`At most ${at.maxLength} characters`, "approval.text_too_long", { field, max: at.maxLength });
  }
  return out;
}

/** The changes among `edits`, checked against what the plan offers; a field left as it was is no change. */
function checked(plan: DraftPlan, edits: Record<string, unknown>): ApprovalEdits {
  const { draft } = plan;
  const out: ApprovalEdits = {};
  for (const [field, value] of Object.entries(edits)) {
    if (value === undefined) continue;
    if (!(DRAFT_FIELDS as readonly string[]).includes(field) || !draft[field as DraftField]) {
      throw invalid(`\`${field}\` can't be edited on this request`, "approval.field_not_editable", { field });
    }
    if (field === "body" || field === "subject") {
      const at = draft[field] as NonNullable<ApprovalDraft["subject"]>;
      if (typeof value === "string" && lines(value) === lines(at.value)) continue;
      const next = text(value, field, at);
      const rule = plan.rules[field];
      if (rule && validateJson(rule, next, field).length > 0) {
        throw invalid(`The app doesn't take this ${field}`, "approval.edit_invalid", { field });
      }
      out[field] = next;
    } else if (field === "bcc") {
      const at = draft.bcc as NonNullable<ApprovalDraft["bcc"]>;
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
        throw invalid("`bcc` is a list of addresses", "approval.edit_invalid", { field });
      }
      const next = [...new Set((value as string[]).map(normalizeAddress).filter(Boolean))];
      if (next.length > at.max) throw invalid(`At most ${at.max} addresses`, "approval.bcc_too_many", { max: at.max });
      const bad = next.find((a) => !isEmailAddress(a));
      if (bad !== undefined) {
        throw invalid(`"${bad}" is not an email address`, "approval.bcc_invalid", { value: cutText(bad, 100) });
      }
      if (next.join("\n") === at.value.join("\n")) continue;
      const outside =
        plan.allowedRecipients.length > 0
          ? next.find((a) => !at.value.includes(a) && !matchesAddressRules(plan.allowedRecipients, a))
          : undefined;
      if (outside) {
        throw invalid(`This agent may not email ${outside}`, "approval.recipient_not_allowed", { value: outside });
      }
      out.bcc = next;
    } else {
      const at = draft.from as NonNullable<ApprovalDraft["from"]>;
      const next = typeof value === "string" ? normalizeAddress(value) : "";
      if (!at.options.includes(next)) {
        throw invalid("The agent can't send from that address", "approval.from_not_allowed");
      }
      if (next !== at.value) out.from = next;
    }
  }
  return out;
}

/**
 * An approver's edits written into a waiting request: its new params and card words, and which fields changed. Null:
 * nothing changed. Throws on a request with nothing to edit, a field it doesn't offer or a value the field refuses.
 */
export async function applyDraftEdits(
  db: Executor,
  row: Row,
  edits: ApprovalEdits,
): Promise<(Written & { changed: DraftField[] }) | null> {
  const asked = Object.entries(edits).filter(([, v]) => v !== undefined);
  if (asked.length === 0) return null;
  const plan = (await draftPlans(db, [row])).get(row.id);
  if (!plan) throw invalid("This request's text can't be edited", "approval.not_editable");
  const changes = checked(plan, Object.fromEntries(asked));
  const changed = DRAFT_FIELDS.filter((f) => changes[f] !== undefined);
  if (changed.length === 0) return null;
  return { ...plan.write(changes), changed };
}

// ── Telling the agent ──────────────────────────────────────────────────────────

/** Which fields the person who approved it changed, from the audit log's `approval.approved` (names only). */
export async function editedFields(
  db: Executor,
  approval: Pick<Approval, "id" | "orgId" | "decidedByUserId">,
): Promise<DraftField[]> {
  if (!approval.decidedByUserId) return [];
  const [row] = await db
    .select({
      edited: sql<unknown>`${auditLog.details} -> 'edited'`.mapWith((value: unknown) =>
        typeof value === "string" ? JSON.parse(value) : value,
      ),
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, approval.orgId),
        // Theirs by hand, or recorded for them by automatic work (docs/adr/doug-0152-auditable-ai-governance.md §3).
        or(
          and(eq(auditLog.actorType, "person"), eq(auditLog.actorId, approval.decidedByUserId)),
          eq(auditLog.onBehalfOfUserId, approval.decidedByUserId),
        ),
        eq(auditLog.action, "approval.approved"),
        eq(auditLog.targetType, "approval"),
        eq(auditLog.targetId, approval.id),
      ),
    )
    .limit(1);
  const edited = Array.isArray(row?.edited) ? row.edited : [];
  return DRAFT_FIELDS.filter((f) => edited.includes(f));
}

/** What the agent reads beside the result of an action its approver edited: what really went out. */
export function editNote(approval: Pick<Approval, "params">, changed: readonly DraftField[]) {
  const p = approval.params;
  const values = isObject(p.arguments) && typeof p.name === "string" ? p.arguments : p;
  const said = changed.map((field) => {
    if (field === "subject") return `Subject: ${str(values.subject)}`;
    if (field === "from") return `From: ${str(values.from)}`;
    if (field === "bcc") return `Bcc: ${addresses(values.bcc).join(", ") || "(nobody)"}`;
    const body = str(BODY_KEYS.map((k) => values[k]).find((v) => typeof v === "string"));
    return `Text:\n${cutText(body, NOTE_BODY_CHARS)}`;
  });
  return [
    `The person who approved this edited it first (${changed.join(", ")}): the action uses their version, not the one you wrote. Don't send yours again or "correct" theirs.`,
    ...said,
  ].join("\n");
}
