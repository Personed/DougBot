import { and, desc, eq, gte, isNull, schema, sql } from "@talos/db";
import { recordAudit } from "../../../audit";
import { cutText } from "../../../format";
import {
  addressDomain,
  cutBody,
  isEmailAddress,
  matchesAddressRules,
  normalizeAddress,
  oneLine,
  wrapUntrusted,
} from "../../../mail/text";
import { recordOperatorEvent } from "../../../operator-events";
import { stepOutcomeOf } from "../../../step-outcome";
import { untrustedBlock } from "../../../untrusted";
import { json, type NativeCall, NativeError, type NativeTool, str } from "../types";
import { GOOGLE_GMAIL_COMPOSE_SCOPE, GOOGLE_GMAIL_MODIFY_SCOPE, GOOGLE_GMAIL_SEND_SCOPE, googleCall } from "./oauth";

const { mailAccounts, mailAgentPolicies, mailSends } = schema;

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const requiredReadModify = [GOOGLE_GMAIL_MODIFY_SCOPE] as const;
const requiredCompose = [GOOGLE_GMAIL_COMPOSE_SCOPE, GOOGLE_GMAIL_MODIFY_SCOPE] as const;
const requiredSend = [GOOGLE_GMAIL_SEND_SCOPE] as const;

const ATTACHMENT_TEXT_CHARS = 20_000;
const ARRAY_OF_ADDRESSES = { type: "array", items: { type: "string", maxLength: 320 }, maxItems: 50 } as const;

export interface GmailHeader {
  name?: string;
  value?: string;
}

export interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

export interface GmailRawMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

interface ParsedAttachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
}

export function decodeBase64Url(input: string): Uint8Array {
  return new Uint8Array(Buffer.from(input.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
}

export function headerOf(part: GmailPart | undefined, name: string): string {
  const target = name.toLowerCase();
  const found = part?.headers?.find((h) => h.name?.toLowerCase() === target);
  return found?.value?.trim() ?? "";
}

export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseEmailAddresses(raw: string): { name?: string; address: string }[] {
  if (!raw.trim()) return [];
  const out: { name?: string; address: string }[] = [];
  for (const piece of raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const s = piece.trim();
    if (!s) continue;
    const angle = s.match(/^(.*?)\s*<([^>]+)>$/);
    if (angle) {
      const addr = angle[2]!.trim().toLowerCase();
      const name = angle[1]!.replace(/^["']|["']$/g, "").trim();
      if (addr) out.push({ ...(name ? { name } : {}), address: addr });
    } else {
      const addr = s.toLowerCase();
      if (addr.includes("@")) out.push({ address: addr });
    }
  }
  return out;
}

function extractBodyAndAttachments(payload: GmailPart | undefined): {
  text: string;
  attachments: ParsedAttachment[];
} {
  const plain: string[] = [];
  const html: string[] = [];
  const attachments: ParsedAttachment[] = [];

  const visit = (part: GmailPart | undefined) => {
    if (!part) return;
    const mime = (part.mimeType ?? "").toLowerCase();
    const attId = part.body?.attachmentId;
    if (attId) {
      attachments.push({
        id: attId,
        filename: part.filename?.trim() || `attachment-${attachments.length + 1}`,
        contentType: mime || "application/octet-stream",
        size: part.body?.size ?? 0,
      });
    } else if (part.body?.data) {
      const decoded = Buffer.from(decodeBase64Url(part.body.data)).toString("utf8");
      if (mime === "text/plain") plain.push(decoded);
      else if (mime === "text/html") html.push(decoded);
      else if (!mime.startsWith("multipart/") && plain.length === 0 && html.length === 0) plain.push(decoded);
    }
    for (const child of part.parts ?? []) visit(child);
  };
  visit(payload);

  const text = plain.length > 0 ? plain.join("\n\n") : html.length > 0 ? stripHtml(html.join("\n\n")) : "";
  return { text, attachments };
}

const cleanHeaderVal = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const encodeHeaderSubject = (s: string) => {
  const clean = cleanHeaderVal(s);
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
};

const wrapBase64 = (buf: Uint8Array) =>
  Buffer.from(buf)
    .toString("base64")
    .replace(/.{1,76}/g, "$&\r\n")
    .trimEnd();

export function buildMimeBase64Url(input: {
  from?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: { filename: string; contentType: string; bytes: Uint8Array }[];
}): string {
  const headers: string[] = [];
  if (input.from) headers.push(`From: ${cleanHeaderVal(input.from)}`);
  if (input.to.length > 0) headers.push(`To: ${input.to.map(cleanHeaderVal).join(", ")}`);
  if (input.cc?.length) headers.push(`Cc: ${input.cc.map(cleanHeaderVal).join(", ")}`);
  if (input.bcc?.length) headers.push(`Bcc: ${input.bcc.map(cleanHeaderVal).join(", ")}`);
  headers.push(`Subject: ${encodeHeaderSubject(input.subject)}`);
  if (input.inReplyTo) headers.push(`In-Reply-To: ${cleanHeaderVal(input.inReplyTo)}`);
  if (input.references?.length) headers.push(`References: ${input.references.map(cleanHeaderVal).join(" ")}`);
  headers.push("MIME-Version: 1.0");

  if (!input.attachments || input.attachments.length === 0) {
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push("Content-Transfer-Encoding: 8bit");
    return Buffer.from(`${headers.join("\r\n")}\r\n\r\n${input.body}`, "utf8").toString("base64url");
  }

  const boundary = `talos_${crypto.randomUUID().replace(/-/g, "")}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const parts: string[] = [
    `--${boundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${input.body}`,
  ];
  for (const att of input.attachments) {
    const safeName = cleanHeaderVal(att.filename).replace(/"/g, "'") || "attachment";
    parts.push(
      `--${boundary}\r\nContent-Type: ${cleanHeaderVal(att.contentType || "application/octet-stream")}; name="${safeName}"\r\nContent-Disposition: attachment; filename="${safeName}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapBase64(att.bytes)}`,
    );
  }
  const full = `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n--${boundary}--`;
  return Buffer.from(full, "utf8").toString("base64url");
}

function addressListInput(v: unknown): string[] {
  if (Array.isArray(v))
    return v
      .filter((x): x is string => typeof x === "string")
      .map(normalizeAddress)
      .filter(Boolean);
  if (typeof v === "string") return v.split(",").map(normalizeAddress).filter(Boolean);
  return [];
}

interface LinkedMailPolicy {
  account: typeof mailAccounts.$inferSelect;
  policy: {
    folders: string[];
    senders: string[];
    windowDays: number | null;
    allowedRecipients: string[];
    dailySendCap: number;
    fromAddress: string | null;
  };
}

async function linkedMailPolicy(call: NativeCall): Promise<LinkedMailPolicy | null> {
  const [byConn] = await call.db
    .select()
    .from(mailAccounts)
    .where(
      and(
        eq(mailAccounts.orgId, call.connection.orgId),
        eq(mailAccounts.connectorConnectionId, call.connection.id),
        isNull(mailAccounts.revokedAt),
      ),
    );
  const byEmail =
    !byConn && call.connection.accountLabel
      ? (
          await call.db
            .select()
            .from(mailAccounts)
            .where(
              and(
                eq(mailAccounts.orgId, call.connection.orgId),
                eq(mailAccounts.address, call.connection.accountLabel.toLowerCase()),
                isNull(mailAccounts.revokedAt),
              ),
            )
            .orderBy(desc(mailAccounts.updatedAt))
        )[0]
      : undefined;
  const account = byConn ?? byEmail;
  if (!account) return null;
  const [row] = await call.db
    .select()
    .from(mailAgentPolicies)
    .where(
      and(
        eq(mailAgentPolicies.orgId, call.connection.orgId),
        eq(mailAgentPolicies.agentId, call.ctx.agentId),
        eq(mailAgentPolicies.accountId, account.id),
      ),
    );
  return {
    account,
    policy: {
      folders: row?.folders ?? [],
      senders: row?.senders ?? [],
      windowDays: row?.windowDays ?? null,
      allowedRecipients: row?.allowedRecipients ?? [],
      dailySendCap: row?.dailySendCap ?? 25,
      fromAddress: row?.fromAddress ?? null,
    },
  };
}

function assertActionEnabled(linked: LinkedMailPolicy | null, action: string) {
  if (linked?.account.offActions.includes(action)) {
    throw new NativeError("connector.refused", `${action} is turned off for ${linked.account.address}.`);
  }
}

function messageDateMs(msg: GmailRawMessage): number {
  const internal = Number(msg.internalDate);
  if (Number.isFinite(internal) && internal > 0) return internal;
  const parsed = Date.parse(headerOf(msg.payload, "Date"));
  return Number.isNaN(parsed) ? 0 : parsed;
}

function messageAllowedByPolicy(linked: LinkedMailPolicy | null, msg: GmailRawMessage): string | null {
  if (!linked) return null;
  const { policy } = linked;
  if (policy.folders.length > 0) {
    const labels = msg.labelIds ?? [];
    if (!labels.some((l) => policy.folders.includes(l))) {
      return `Not allowed: this agent may only access Gmail labels ${policy.folders.join(", ")}.`;
    }
  }
  if (policy.senders.length > 0) {
    const from = parseEmailAddresses(headerOf(msg.payload, "From"))[0]?.address ?? "";
    if (!from || !matchesAddressRules(policy.senders, from)) {
      return `Not allowed: this agent may only read mail from ${policy.senders.join(", ")}.`;
    }
  }
  if (policy.windowDays !== null) {
    const floor = Date.now() - policy.windowDays * 86_400_000;
    if (messageDateMs(msg) < floor) {
      return `Not allowed: this agent may only read mail from the last ${policy.windowDays} days.`;
    }
  }
  return null;
}

async function checkAndResolveSend(
  call: NativeCall,
  linked: LinkedMailPolicy | null,
  action: "send" | "reply" | "forward",
  input: { from?: string; to: string[]; cc: string[]; bcc: string[] },
) {
  assertActionEnabled(linked, action);
  const recipients = [...input.to, ...input.cc, ...input.bcc];
  if (input.to.length === 0) throw new NativeError("connector.refused", "Give at least one recipient in `to`.");
  const bad = recipients.find((a) => !isEmailAddress(a));
  if (bad) throw new NativeError("connector.refused", `"${bad}" is not a valid email address.`);
  if (!linked) return { from: input.from };

  const { account, policy } = linked;
  const own = [
    ...new Set(
      [account.address, ...account.aliases, ...(policy.fromAddress ? [policy.fromAddress] : [])].map(normalizeAddress),
    ),
  ].filter(Boolean);
  const resolvedFrom = input.from
    ? normalizeAddress(input.from)
    : (policy.fromAddress ?? account.defaultFrom ?? undefined);
  if (policy.fromAddress && resolvedFrom && resolvedFrom !== normalizeAddress(policy.fromAddress)) {
    throw new NativeError(
      "connector.refused",
      `Not allowed: send from ${policy.fromAddress} (the only From address this agent may use).`,
    );
  }
  if (input.from && own.length > 0 && !own.includes(normalizeAddress(input.from))) {
    throw new NativeError("connector.refused", `Not allowed: ${input.from} is not an address of ${account.address}.`);
  }
  if (policy.allowedRecipients.length > 0) {
    const outside = recipients.filter((r) => !matchesAddressRules(policy.allowedRecipients, r));
    if (outside.length > 0) {
      throw new NativeError(
        "connector.refused",
        `Not allowed: ${outside.join(", ")} not in allowed recipients (${policy.allowedRecipients.join(", ")}).`,
      );
    }
  }
  const now = new Date();
  const utcDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const [sentToday] = await call.db
    .select({ n: sql<number>`count(*)::int` })
    .from(mailSends)
    .where(
      and(eq(mailSends.agentId, call.ctx.agentId), eq(mailSends.accountId, account.id), gte(mailSends.sentAt, utcDay)),
    );
  if ((sentToday?.n ?? 0) >= policy.dailySendCap) {
    throw new NativeError(
      "connector.capped",
      `Not allowed: this agent reached its daily limit of ${policy.dailySendCap} emails from ${account.address}.`,
    );
  }
  return { from: resolvedFrom && resolvedFrom !== account.address ? resolvedFrom : undefined };
}

async function recordGmailSend(
  call: NativeCall,
  linked: LinkedMailPolicy | null,
  kind: "send" | "reply" | "forward",
  recipients: string[],
  subject: string,
  providerMessageId: string | null,
) {
  if (!linked) return;
  await call.db.insert(mailSends).values({
    orgId: call.connection.orgId,
    agentId: call.ctx.agentId,
    accountId: linked.account.id,
    runId: call.ctx.runId || null,
    kind,
    recipients,
    subject: subject.slice(0, 500),
    providerMessageId,
  });
  await recordAudit(call.db, {
    orgId: call.connection.orgId,
    actor: { type: "agent", id: call.ctx.agentId },
    action: "mail.sent",
    target: { type: "mail_account", id: linked.account.id },
    details: { kind, recipients, subject: cutText(subject, 200), runId: call.ctx.runId, via: "google" },
  });
  await recordOperatorEvent(call.db, {
    type: "mail.sent",
    orgId: call.connection.orgId,
    data: {
      agentId: call.ctx.agentId,
      runId: call.ctx.runId || null,
      kind,
      recipients: recipients.length,
      domains: [...new Set(recipients.map(addressDomain))],
    },
  });
}

function summarizeGmailMessage(msg: GmailRawMessage) {
  const from = headerOf(msg.payload, "From");
  const subject = oneLine(headerOf(msg.payload, "Subject"), 300);
  const dateMs = messageDateMs(msg);
  const dateIso = dateMs > 0 ? new Date(dateMs).toISOString() : headerOf(msg.payload, "Date");
  const unread = msg.labelIds?.includes("UNREAD") ?? false;
  return [
    `id: ${msg.id}${msg.threadId ? ` (thread ${msg.threadId})` : ""}`,
    `date: ${dateIso}`,
    `from: ${from || "(unknown)"}`,
    `subject: ${subject || "(no subject)"}`,
    ...(msg.labelIds?.length ? [`labels: ${msg.labelIds.join(", ")}`] : []),
    ...(unread ? ["flags: unread"] : []),
    `snippet: ${oneLine(msg.snippet ?? "", 200)}`,
  ].join("\n");
}

export const gmailTools: Record<string, NativeTool> = {
  gmail_search: {
    description:
      "Search Gmail messages (supports Gmail query syntax like `from:`, `subject:`, `is:unread`, `after:`). Returns ids, senders, subjects and short snippets.",
    external: true,
    requiredOAuthScopes: requiredReadModify,
    input: {
      properties: {
        query: { type: "string", maxLength: 500, description: "Gmail search query (e.g. 'is:unread from:@acme.com')." },
        label_ids: { type: "array", items: { type: "string", maxLength: 100 }, maxItems: 10 },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Default 15." },
        page_token: { type: "string", maxLength: 500 },
        include_spam_trash: { type: "boolean" },
      },
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "search");
      const params = new URLSearchParams({
        maxResults: String(Math.min(Math.max(Number(input.limit) || 15, 1), 50)),
      });
      if (str(input.query).trim()) params.set("q", str(input.query).trim());
      if (str(input.page_token).trim()) params.set("pageToken", str(input.page_token).trim());
      if (input.include_spam_trash === true) params.set("includeSpamTrash", "true");
      const labels = Array.isArray(input.label_ids)
        ? input.label_ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
      const effectiveLabels =
        labels.length > 0 ? labels : linked?.policy.folders.length ? [linked.policy.folders[0]!] : [];
      for (const l of effectiveLabels) params.append("labelIds", l);

      const list = await googleCall<{ messages?: { id: string; threadId?: string }[]; nextPageToken?: string }>(
        call,
        `${GMAIL_API}/messages?${params}`,
      );
      const refs = list.messages ?? [];
      if (refs.length === 0) return { content: "No Gmail messages found.", data: { count: 0 } };
      const detailed = await Promise.all(
        refs.map((r) =>
          googleCall<GmailRawMessage>(
            call,
            `${GMAIL_API}/messages/${encodeURIComponent(r.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
          ).catch(() => ({ id: r.id, threadId: r.threadId })),
        ),
      );
      const visible = detailed.filter((m) => !messageAllowedByPolicy(linked, m));
      if (visible.length === 0) return { content: "No Gmail messages found.", data: { count: 0 } };
      return {
        content: wrapUntrusted(visible.map(summarizeGmailMessage).join("\n\n")),
        data: { count: visible.length, nextPageToken: list.nextPageToken ?? null },
      };
    },
  },

  gmail_read: {
    description: "Read a Gmail message in full (headers, decoded text body and attachment list).",
    external: true,
    requiredOAuthScopes: requiredReadModify,
    input: {
      properties: {
        message_id: { type: "string", minLength: 1, maxLength: 300 },
      },
      required: ["message_id"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "read");
      const msg = await googleCall<GmailRawMessage>(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}?format=full`,
      );
      const refused = messageAllowedByPolicy(linked, msg);
      if (refused) throw new NativeError("connector.refused", refused);
      const { text, attachments } = extractBodyAndAttachments(msg.payload);
      const lines = [
        `id: ${msg.id}`,
        ...(msg.threadId ? [`thread: ${msg.threadId}`] : []),
        `date: ${headerOf(msg.payload, "Date")}`,
        `from: ${headerOf(msg.payload, "From") || "(unknown)"}`,
        `to: ${headerOf(msg.payload, "To")}`,
        ...(headerOf(msg.payload, "Cc") ? [`cc: ${headerOf(msg.payload, "Cc")}`] : []),
        ...(headerOf(msg.payload, "Reply-To") ? [`reply-to: ${headerOf(msg.payload, "Reply-To")}`] : []),
        `subject: ${oneLine(headerOf(msg.payload, "Subject"), 500)}`,
        ...(msg.labelIds?.length ? [`labels: ${msg.labelIds.join(", ")}`] : []),
        ...(attachments.length > 0
          ? [
              `attachments: ${attachments
                .map((a) => `${oneLine(a.filename, 120)} (id ${a.id}, ${a.contentType}, ${a.size} bytes)`)
                .join("; ")}`,
            ]
          : []),
        "",
        cutBody(text),
      ].join("\n");
      return {
        content: wrapUntrusted(lines),
        data: { messageId: msg.id, threadId: msg.threadId ?? null, attachments },
      };
    },
  },

  gmail_list_labels: {
    description: "List Gmail labels on the connected account.",
    requiredOAuthScopes: requiredReadModify,
    input: { properties: {} },
    async run(_input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "folders");
      const data = await googleCall<{ labels?: { id: string; name: string; type?: string }[] }>(
        call,
        `${GMAIL_API}/labels`,
      );
      const all = data.labels ?? [];
      const shown = linked?.policy.folders.length ? all.filter((l) => linked.policy.folders.includes(l.id)) : all;
      return {
        content: untrustedBlock(
          "gmail labels",
          shown.map((l) => `${l.id}${l.name !== l.id ? ` (${l.name})` : ""}${l.type ? ` [${l.type}]` : ""}`).join("\n"),
        ),
        data: { count: shown.length },
      };
    },
  },

  gmail_get_attachment: {
    description: "Download a Gmail message attachment into TALOS Drive and return its file id and text preview.",
    external: true,
    requiredOAuthScopes: requiredReadModify,
    input: {
      properties: {
        message_id: { type: "string", minLength: 1, maxLength: 300 },
        attachment_id: { type: "string", minLength: 1, maxLength: 1000 },
        filename: { type: "string", maxLength: 255 },
        content_type: { type: "string", maxLength: 200 },
      },
      required: ["message_id", "attachment_id"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "read");
      const msg = await googleCall<GmailRawMessage>(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}?format=full`,
      );
      const refused = messageAllowedByPolicy(linked, msg);
      if (refused) throw new NativeError("connector.refused", refused);
      const attId = str(input.attachment_id);
      const meta = extractBodyAndAttachments(msg.payload).attachments.find((a) => a.id === attId);
      const att = await googleCall<{ data?: string }>(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}/attachments/${encodeURIComponent(attId)}`,
      );
      if (!att.data) throw new NativeError("connector.refused", "Gmail returned an empty attachment.");
      if (!call.saveFile) throw new NativeError("connector.failed", "TALOS Drive isn't available to save attachments.");
      const bytes = decodeBase64Url(att.data);
      const filename = str(input.filename).trim() || meta?.filename || "attachment";
      const contentType = str(input.content_type).trim() || meta?.contentType || "application/octet-stream";
      const saved = await call.saveFile({
        title: filename,
        name: filename,
        bytes,
        contentType,
        note: `From Gmail message ${msg.id}`,
      });
      const preview =
        saved.text === undefined
          ? ""
          : `\n${untrustedBlock(`attachment ${filename}`, cutText(saved.text, ATTACHMENT_TEXT_CHARS), ATTACHMENT_TEXT_CHARS + 100)}`;
      return {
        content: `Saved Gmail attachment as file ${saved.id} (untrusted email content). ${saved.reach}${saved.note ? ` ${saved.note}` : ""}${preview}`,
        data: { artifact: { id: saved.id, title: saved.title } },
        ...(saved.images?.length ? { images: saved.images } : {}),
      };
    },
  },

  gmail_create_draft: {
    description: "Save a draft email in Gmail without sending it.",
    requiredOAuthScopes: requiredCompose,
    input: {
      properties: {
        to: ARRAY_OF_ADDRESSES,
        cc: ARRAY_OF_ADDRESSES,
        bcc: ARRAY_OF_ADDRESSES,
        subject: { type: "string", minLength: 1, maxLength: 500 },
        body: { type: "string", minLength: 1, maxLength: 100_000 },
        thread_id: { type: "string", maxLength: 300 },
        in_reply_to: { type: "string", maxLength: 300 },
      },
      required: ["subject", "body"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "draft");
      const raw = buildMimeBase64Url({
        from: linked?.policy.fromAddress ?? undefined,
        to: addressListInput(input.to),
        cc: addressListInput(input.cc),
        bcc: addressListInput(input.bcc),
        subject: str(input.subject),
        body: str(input.body),
        inReplyTo: str(input.in_reply_to) || undefined,
      });
      const created = await googleCall<{ id: string; message?: { id?: string; threadId?: string } }>(
        call,
        `${GMAIL_API}/drafts`,
        {
          method: "POST",
          body: JSON.stringify({
            message: { raw, ...(str(input.thread_id) ? { threadId: str(input.thread_id) } : {}) },
          }),
        },
        { writes: true },
      );
      return json(created);
    },
  },

  gmail_update_draft: {
    description: "Update an existing Gmail draft by draft_id (without sending).",
    requiredOAuthScopes: requiredCompose,
    input: {
      properties: {
        draft_id: { type: "string", minLength: 1, maxLength: 300 },
        to: ARRAY_OF_ADDRESSES,
        cc: ARRAY_OF_ADDRESSES,
        bcc: ARRAY_OF_ADDRESSES,
        subject: { type: "string", minLength: 1, maxLength: 500 },
        body: { type: "string", minLength: 1, maxLength: 100_000 },
        thread_id: { type: "string", maxLength: 300 },
      },
      required: ["draft_id", "subject", "body"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "draft");
      const raw = buildMimeBase64Url({
        from: linked?.policy.fromAddress ?? undefined,
        to: addressListInput(input.to),
        cc: addressListInput(input.cc),
        bcc: addressListInput(input.bcc),
        subject: str(input.subject),
        body: str(input.body),
      });
      const updated = await googleCall<{ id: string; message?: { id?: string; threadId?: string } }>(
        call,
        `${GMAIL_API}/drafts/${encodeURIComponent(str(input.draft_id))}`,
        {
          method: "PUT",
          body: JSON.stringify({
            message: { raw, ...(str(input.thread_id) ? { threadId: str(input.thread_id) } : {}) },
          }),
        },
        { writes: true },
      );
      return json(updated);
    },
  },

  gmail_modify_labels: {
    description: "Add and/or remove Gmail labels on a message.",
    requiredOAuthScopes: requiredReadModify,
    input: {
      properties: {
        message_id: { type: "string", minLength: 1, maxLength: 300 },
        add_labels: { type: "array", items: { type: "string", maxLength: 100 }, maxItems: 20 },
        remove_labels: { type: "array", items: { type: "string", maxLength: 100 }, maxItems: 20 },
      },
      required: ["message_id"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "organize");
      const addLabelIds = Array.isArray(input.add_labels)
        ? input.add_labels.filter((x): x is string => typeof x === "string")
        : [];
      const removeLabelIds = Array.isArray(input.remove_labels)
        ? input.remove_labels.filter((x): x is string => typeof x === "string")
        : [];
      const updated = await googleCall(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}/modify`,
        { method: "POST", body: JSON.stringify({ addLabelIds, removeLabelIds }) },
        { writes: true },
      );
      return json(updated);
    },
  },

  gmail_archive: {
    description: "Archive a Gmail message (removes INBOX label while keeping All Mail).",
    requiredOAuthScopes: requiredReadModify,
    input: {
      properties: { message_id: { type: "string", minLength: 1, maxLength: 300 } },
      required: ["message_id"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "organize");
      const updated = await googleCall(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}/modify`,
        { method: "POST", body: JSON.stringify({ removeLabelIds: ["INBOX"] }) },
        { writes: true },
      );
      return json(updated);
    },
  },

  gmail_mark: {
    description: "Mark a Gmail message read/unread and/or starred/unstarred.",
    requiredOAuthScopes: requiredReadModify,
    input: {
      properties: {
        message_id: { type: "string", minLength: 1, maxLength: 300 },
        unread: { type: "boolean" },
        starred: { type: "boolean" },
      },
      required: ["message_id"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "organize");
      const addLabelIds: string[] = [];
      const removeLabelIds: string[] = [];
      if (input.unread === true) addLabelIds.push("UNREAD");
      else if (input.unread === false) removeLabelIds.push("UNREAD");
      if (input.starred === true) addLabelIds.push("STARRED");
      else if (input.starred === false) removeLabelIds.push("STARRED");
      const updated = await googleCall(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}/modify`,
        { method: "POST", body: JSON.stringify({ addLabelIds, removeLabelIds }) },
        { writes: true },
      );
      return json(updated);
    },
  },

  gmail_send: {
    description:
      "Send a new email from the connected Gmail account. Always asks for human approval unless pre-approved.",
    requiredOAuthScopes: requiredSend,
    input: {
      properties: {
        to: ARRAY_OF_ADDRESSES,
        cc: ARRAY_OF_ADDRESSES,
        bcc: ARRAY_OF_ADDRESSES,
        subject: { type: "string", minLength: 1, maxLength: 500 },
        body: { type: "string", minLength: 1, maxLength: 100_000 },
        from: { type: "string", maxLength: 320 },
        thread_id: { type: "string", maxLength: 300 },
      },
      required: ["to", "subject", "body"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      const to = addressListInput(input.to);
      const cc = addressListInput(input.cc);
      const bcc = addressListInput(input.bcc);
      const { from } = await checkAndResolveSend(call, linked, "send", {
        from: str(input.from) || undefined,
        to,
        cc,
        bcc,
      });
      const subject = str(input.subject);
      const raw = buildMimeBase64Url({ from, to, cc, bcc, subject, body: str(input.body) });
      const sent = await googleCall<{ id?: string; threadId?: string }>(
        call,
        `${GMAIL_API}/messages/send`,
        {
          method: "POST",
          body: JSON.stringify({ raw, ...(str(input.thread_id) ? { threadId: str(input.thread_id) } : {}) }),
        },
        { writes: true },
      );
      const recipients = [...to, ...cc, ...bcc];
      await recordGmailSend(call, linked, "send", recipients, subject, sent.id ?? null);
      return json(
        { id: sent.id ?? null, threadId: sent.threadId ?? null, to: recipients, subject },
        { data: { outcome: stepOutcomeOf("messages_sent", 1) } },
      );
    },
  },

  gmail_reply: {
    description: "Reply to an existing Gmail message in its thread. Asks for human approval.",
    requiredOAuthScopes: requiredSend,
    input: {
      properties: {
        message_id: { type: "string", minLength: 1, maxLength: 300 },
        body: { type: "string", minLength: 1, maxLength: 100_000 },
        reply_all: { type: "boolean" },
        cc: ARRAY_OF_ADDRESSES,
        bcc: ARRAY_OF_ADDRESSES,
        from: { type: "string", maxLength: 320 },
      },
      required: ["message_id", "body"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      const orig = await googleCall<GmailRawMessage>(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}?format=full`,
      );
      const refused = messageAllowedByPolicy(linked, orig);
      if (refused) throw new NativeError("connector.refused", refused);
      const own = new Set(
        [call.connection.accountLabel ?? "", linked?.account.address ?? "", ...(linked?.account.aliases ?? [])]
          .map(normalizeAddress)
          .filter(Boolean),
      );
      const replyTo = parseEmailAddresses(headerOf(orig.payload, "Reply-To"));
      const fromOrig = parseEmailAddresses(headerOf(orig.payload, "From"));
      const primaryTarget = (replyTo.length > 0 ? replyTo : fromOrig).map((a) => a.address).filter((a) => !own.has(a));
      const to =
        primaryTarget.length > 0
          ? primaryTarget
          : parseEmailAddresses(headerOf(orig.payload, "To"))
              .map((a) => a.address)
              .filter((a) => !own.has(a));
      const extraCc =
        input.reply_all === true
          ? [...parseEmailAddresses(headerOf(orig.payload, "To")), ...parseEmailAddresses(headerOf(orig.payload, "Cc"))]
              .map((a) => a.address)
              .filter((a) => !own.has(a) && !to.includes(a))
          : [];
      const cc = [...new Set([...extraCc, ...addressListInput(input.cc)])];
      const bcc = addressListInput(input.bcc);
      const { from } = await checkAndResolveSend(call, linked, "reply", {
        from: str(input.from) || undefined,
        to,
        cc,
        bcc,
      });
      const origSubj = headerOf(orig.payload, "Subject");
      const subject = origSubj.toLowerCase().startsWith("re:") ? origSubj : `Re: ${origSubj}`.trim();
      const msgIdHeader = headerOf(orig.payload, "Message-ID");
      const refs = headerOf(orig.payload, "References").split(/\s+/).filter(Boolean);
      if (msgIdHeader && !refs.includes(msgIdHeader)) refs.push(msgIdHeader);

      const raw = buildMimeBase64Url({
        from,
        to,
        cc,
        bcc,
        subject,
        body: str(input.body),
        inReplyTo: msgIdHeader || undefined,
        references: refs.length > 0 ? refs : undefined,
      });
      const sent = await googleCall<{ id?: string; threadId?: string }>(
        call,
        `${GMAIL_API}/messages/send`,
        { method: "POST", body: JSON.stringify({ raw, ...(orig.threadId ? { threadId: orig.threadId } : {}) }) },
        { writes: true },
      );
      const recipients = [...to, ...cc, ...bcc];
      await recordGmailSend(call, linked, "reply", recipients, subject, sent.id ?? null);
      return json(
        { id: sent.id ?? null, threadId: sent.threadId ?? orig.threadId ?? null, to: recipients, subject },
        { data: { outcome: stepOutcomeOf("messages_sent", 1) } },
      );
    },
  },

  gmail_forward: {
    description:
      "Forward a Gmail message (with quoted body and attachments) to new recipients. Asks for human approval.",
    requiredOAuthScopes: requiredSend,
    input: {
      properties: {
        message_id: { type: "string", minLength: 1, maxLength: 300 },
        to: ARRAY_OF_ADDRESSES,
        cc: ARRAY_OF_ADDRESSES,
        bcc: ARRAY_OF_ADDRESSES,
        body: { type: "string", maxLength: 100_000 },
        from: { type: "string", maxLength: 320 },
      },
      required: ["message_id", "to"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      const to = addressListInput(input.to);
      const cc = addressListInput(input.cc);
      const bcc = addressListInput(input.bcc);
      const { from } = await checkAndResolveSend(call, linked, "forward", {
        from: str(input.from) || undefined,
        to,
        cc,
        bcc,
      });
      const orig = await googleCall<GmailRawMessage>(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}?format=full`,
      );
      const refused = messageAllowedByPolicy(linked, orig);
      if (refused) throw new NativeError("connector.refused", refused);
      const { text: origText, attachments: metaAttachments } = extractBodyAndAttachments(orig.payload);
      const origSubj = headerOf(orig.payload, "Subject");
      const subject = origSubj.toLowerCase().startsWith("fwd:") ? origSubj : `Fwd: ${origSubj}`.trim();
      const quoted = [
        str(input.body).trim(),
        "",
        "---------- Forwarded message ---------",
        `From: ${headerOf(orig.payload, "From")}`,
        `Date: ${headerOf(orig.payload, "Date")}`,
        `Subject: ${origSubj}`,
        `To: ${headerOf(orig.payload, "To")}`,
        "",
        origText,
      ]
        .filter((line, i) => !(i === 0 && line === ""))
        .join("\n");

      const downloadedAttachments: { filename: string; contentType: string; bytes: Uint8Array }[] = [];
      let totalAttBytes = 0;
      for (const att of metaAttachments) {
        if (totalAttBytes + att.size > 20 * 1024 * 1024) break;
        const data = await googleCall<{ data?: string }>(
          call,
          `${GMAIL_API}/messages/${encodeURIComponent(orig.id)}/attachments/${encodeURIComponent(att.id)}`,
        );
        if (data.data) {
          const bytes = decodeBase64Url(data.data);
          totalAttBytes += bytes.byteLength;
          if (totalAttBytes <= 20 * 1024 * 1024) {
            downloadedAttachments.push({ filename: att.filename, contentType: att.contentType, bytes });
          }
        }
      }

      const raw = buildMimeBase64Url({
        from,
        to,
        cc,
        bcc,
        subject,
        body: quoted,
        attachments: downloadedAttachments,
      });
      const sent = await googleCall<{ id?: string; threadId?: string }>(
        call,
        `${GMAIL_API}/messages/send`,
        { method: "POST", body: JSON.stringify({ raw }) },
        { writes: true },
      );
      const recipients = [...to, ...cc, ...bcc];
      await recordGmailSend(call, linked, "forward", recipients, subject, sent.id ?? null);
      return json(
        { id: sent.id ?? null, threadId: sent.threadId ?? null, to: recipients, subject },
        { data: { outcome: stepOutcomeOf("messages_sent", 1) } },
      );
    },
  },

  gmail_trash: {
    description: "Move a Gmail message to Trash. Always asks for human approval.",
    requiredOAuthScopes: requiredReadModify,
    input: {
      properties: { message_id: { type: "string", minLength: 1, maxLength: 300 } },
      required: ["message_id"],
    },
    async run(input, call) {
      const linked = await linkedMailPolicy(call);
      assertActionEnabled(linked, "delete");
      const trashed = await googleCall(
        call,
        `${GMAIL_API}/messages/${encodeURIComponent(str(input.message_id))}/trash`,
        { method: "POST" },
        { writes: true },
      );
      return json(trashed);
    },
  },
};
