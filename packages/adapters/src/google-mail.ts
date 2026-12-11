import { clampLimit, htmlToText, parseAddress, parseAddressList, snippetOf } from "./composio-mail";
import {
  type GoogleMailWatch,
  type MailAccountRef,
  type MailAttachment,
  MailAuthError,
  type MailConnector,
  MailError,
  type MailFolder,
  type MailFolderRole,
  type MailMessage,
  type MailPoller,
  type MailPollState,
  type MailProvider,
  type MailQuery,
  type MailSummary,
  type OutgoingMail,
} from "./mail";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_FORWARD_ATTACHMENTS_BYTES = 20 * 1024 * 1024;

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

interface GmailRawMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailPart;
}

class GmailHttpError extends MailError {
  constructor(
    message: string,
    retryable: boolean,
    readonly status: number,
  ) {
    super(message, retryable);
    this.name = "GmailHttpError";
  }
}

const ROLE_BY_LABEL: Record<string, MailFolderRole> = {
  INBOX: "inbox",
  SENT: "sent",
  DRAFT: "drafts",
  TRASH: "trash",
  SPAM: "spam",
  ALL: "all",
};

const SYSTEM_FOLDERS = new Set(["INBOX", "TRASH", "SPAM"]);

function decodeBase64Url(input: string): Uint8Array {
  return new Uint8Array(Buffer.from(input.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
}

function header(part: GmailPart | undefined, name: string): string {
  const target = name.toLowerCase();
  return part?.headers?.find((h) => h.name?.toLowerCase() === target)?.value?.trim() ?? "";
}

function allHeaders(part: GmailPart | undefined, name: string): string[] {
  const target = name.toLowerCase();
  return (part?.headers ?? [])
    .filter((h) => h.name?.toLowerCase() === target && typeof h.value === "string")
    .map((h) => h.value!.trim())
    .filter(Boolean);
}

function extractParts(payload: GmailPart | undefined): { text: string; attachments: MailAttachment[] } {
  const plain: string[] = [];
  const html: string[] = [];
  const attachments: MailAttachment[] = [];

  const visit = (part: GmailPart | undefined) => {
    if (!part) return;
    const mime = (part.mimeType ?? "").toLowerCase();
    if (part.body?.attachmentId) {
      attachments.push({
        id: part.body.attachmentId,
        filename: part.filename?.trim() || `attachment-${attachments.length + 1}`,
        contentType: mime || "application/octet-stream",
        size: part.body.size ?? 0,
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

  const text =
    plain.length > 0
      ? plain.join("\n\n").replace(/\r\n/g, "\n").trim()
      : html.length > 0
        ? htmlToText(html.join("\n\n"))
        : "";
  return { text, attachments };
}

function messageIsoDate(msg: GmailRawMessage): string {
  const internal = Number(msg.internalDate);
  if (Number.isFinite(internal) && internal > 0) return new Date(internal).toISOString();
  const parsed = Date.parse(header(msg.payload, "Date"));
  return Number.isNaN(parsed) ? new Date(0).toISOString() : new Date(parsed).toISOString();
}

function folderFromLabels(labelIds: string[] | undefined): string | undefined {
  if (!labelIds?.length) return undefined;
  for (const preferred of ["INBOX", "SENT", "DRAFT", "TRASH", "SPAM"]) {
    if (labelIds.includes(preferred)) return preferred;
  }
  return labelIds[0];
}

function toMailSummary(msg: GmailRawMessage, textFallback = "", hasAttachments = false): MailSummary {
  const from = parseAddress(header(msg.payload, "From"));
  const to = parseAddressList(header(msg.payload, "To"));
  const cc = parseAddressList(header(msg.payload, "Cc"));
  const labels = msg.labelIds ?? [];
  return {
    id: msg.id,
    ...(msg.threadId ? { threadId: msg.threadId } : {}),
    folder: folderFromLabels(labels),
    from,
    to,
    cc,
    subject: header(msg.payload, "Subject"),
    date: messageIsoDate(msg),
    snippet: snippetOf(msg.snippet || textFallback),
    unread: labels.includes("UNREAD"),
    flagged: labels.includes("STARRED"),
    hasAttachments,
  };
}

function toMailMessage(msg: GmailRawMessage): MailMessage {
  const { text, attachments } = extractParts(msg.payload);
  const summary = toMailSummary(msg, text, attachments.length > 0);
  const deliveredTo = [...allHeaders(msg.payload, "Delivered-To"), ...allHeaders(msg.payload, "X-Original-To")]
    .flatMap((v) => parseAddressList(v))
    .map((a) => a.address);
  const messageIdHeader = header(msg.payload, "Message-ID") || header(msg.payload, "Message-Id") || undefined;
  const refsRaw = header(msg.payload, "References");
  const references = refsRaw ? refsRaw.split(/\s+/).filter(Boolean) : undefined;
  return {
    ...summary,
    text,
    replyTo: parseAddressList(header(msg.payload, "Reply-To")),
    ...(deliveredTo.length > 0 ? { deliveredTo: [...new Set(deliveredTo)] } : {}),
    ...(messageIdHeader ? { messageIdHeader } : {}),
    ...(references?.length ? { references } : {}),
    attachments,
  };
}

const cleanHeader = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const encodeSubject = (s: string) => {
  const clean = cleanHeader(s);
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
};
const b64Lines = (bytes: Uint8Array) =>
  Buffer.from(bytes)
    .toString("base64")
    .replace(/.{1,76}/g, "$&\r\n")
    .trimEnd();

function encodeMimeMessage(input: {
  from?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: { filename: string; contentType: string; data: Uint8Array }[];
}): string {
  const lines: string[] = [];
  if (input.from) lines.push(`From: ${cleanHeader(input.from)}`);
  if (input.to.length > 0) lines.push(`To: ${input.to.map(cleanHeader).join(", ")}`);
  if (input.cc.length > 0) lines.push(`Cc: ${input.cc.map(cleanHeader).join(", ")}`);
  if (input.bcc.length > 0) lines.push(`Bcc: ${input.bcc.map(cleanHeader).join(", ")}`);
  lines.push(`Subject: ${encodeSubject(input.subject)}`);
  if (input.inReplyTo) lines.push(`In-Reply-To: ${cleanHeader(input.inReplyTo)}`);
  if (input.references?.length) lines.push(`References: ${input.references.map(cleanHeader).join(" ")}`);
  lines.push("MIME-Version: 1.0");

  if (!input.attachments?.length) {
    lines.push('Content-Type: text/plain; charset="UTF-8"');
    lines.push("Content-Transfer-Encoding: 8bit");
    return Buffer.from(`${lines.join("\r\n")}\r\n\r\n${input.text}`, "utf8").toString("base64url");
  }

  const boundary = `talos_${crypto.randomUUID().replace(/-/g, "")}`;
  lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const parts = [
    `--${boundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n${input.text}`,
  ];
  for (const att of input.attachments) {
    const safeName = cleanHeader(att.filename).replace(/"/g, "'") || "attachment";
    parts.push(
      `--${boundary}\r\nContent-Type: ${cleanHeader(att.contentType || "application/octet-stream")}; name="${safeName}"\r\nContent-Disposition: attachment; filename="${safeName}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64Lines(att.data)}`,
    );
  }
  return Buffer.from(`${lines.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n--${boundary}--`, "utf8").toString(
    "base64url",
  );
}

const escapeSearchPhrase = (s: string) => s.replace(/["\\]/g, " ").trim();

function buildGmailSearchQuery(query: MailQuery): string {
  const parts: string[] = [];
  if (query.from) parts.push(`from:(${query.from})`);
  if (query.to) parts.push(`to:(${query.to})`);
  if (query.subject) parts.push(`subject:"${escapeSearchPhrase(query.subject)}"`);
  if (query.text) parts.push(`"${escapeSearchPhrase(query.text)}"`);
  if (query.since) {
    const ms = Date.parse(query.since);
    if (!Number.isNaN(ms)) parts.push(`after:${Math.floor(ms / 1000)}`);
  }
  if (query.before) {
    const ms = Date.parse(query.before);
    if (!Number.isNaN(ms)) parts.push(`before:${Math.ceil(ms / 1000)}`);
  }
  if (query.unreadOnly) parts.push("is:unread");
  return parts.join(" ");
}

/**
 * Gmail REST adapter (`via = "google"`) sharing `MailConnector`, `MailPoller`, and optional Gmail push `watch` over
 * the engine's unified `connector_connections` Google Workspace OAuth tokens.
 */
export function createGoogleMailAdapter(options: { fetch?: typeof fetch } = {}): {
  connector: MailConnector;
  poller: MailPoller;
  watch: GoogleMailWatch;
} {
  const http = options.fetch ?? fetch;

  async function gmailCall<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    if (typeof init.body === "string" && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    let res: Response;
    try {
      res = await http(`${GMAIL_API}${path}`, {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(45_000),
      });
    } catch {
      throw new MailError("Gmail did not answer in time", true);
    }
    if (res.ok) return (res.status === 204 ? {} : await res.json().catch(() => ({}))) as T;

    const raw = await res.text().catch(() => "");
    let errBody: { error?: { message?: string; status?: string; errors?: { reason?: string }[] } } = {};
    try {
      errBody = JSON.parse(raw) as typeof errBody;
    } catch {
      errBody = {};
    }
    const reason = errBody.error?.errors?.[0]?.reason ?? errBody.error?.status ?? "";
    const msg = (errBody.error?.message ?? raw ?? `HTTP ${res.status}`).slice(0, 300);

    if (
      res.status === 401 ||
      (res.status === 403 && (reason === "insufficientPermissions" || reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT"))
    ) {
      throw new MailAuthError(msg || "Gmail refused the Google Workspace sign-in");
    }
    if (
      res.status === 429 ||
      res.status >= 500 ||
      (res.status === 403 &&
        (reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || reason === "quotaExceeded"))
    ) {
      throw new MailError(msg || `Gmail unavailable (${res.status})`, true);
    }
    throw new GmailHttpError(msg || `Gmail refused (${res.status})`, false, res.status);
  }

  function makeProvider(token: string): MailProvider {
    const fetchMessage = (id: string) =>
      gmailCall<GmailRawMessage>(token, `/messages/${encodeURIComponent(id)}?format=full`);

    async function prepareOutgoing(mail: OutgoingMail): Promise<{ raw: string; threadId?: string }> {
      let threadId: string | undefined;
      let inReplyTo: string | undefined;
      let references: string[] | undefined;
      let text = mail.text;
      let attachments = mail.attachments;

      if (mail.inReplyTo) {
        const orig = await fetchMessage(mail.inReplyTo);
        threadId = orig.threadId;
        const msgId = header(orig.payload, "Message-ID") || header(orig.payload, "Message-Id");
        const refs = header(orig.payload, "References").split(/\s+/).filter(Boolean);
        if (msgId) {
          inReplyTo = msgId;
          if (!refs.includes(msgId)) refs.push(msgId);
        }
        if (refs.length > 0) references = refs;
      } else if (mail.forwardOf) {
        const orig = await fetchMessage(mail.forwardOf);
        const origParsed = toMailMessage(orig);
        text = [
          mail.text.trim(),
          "",
          "---------- Forwarded message ---------",
          `From: ${header(orig.payload, "From")}`,
          `Date: ${header(orig.payload, "Date")}`,
          `Subject: ${origParsed.subject}`,
          `To: ${header(orig.payload, "To")}`,
          "",
          origParsed.text,
        ]
          .filter((l, i) => !(i === 0 && l === ""))
          .join("\n");
        const collected: { filename: string; contentType: string; data: Uint8Array }[] = [];
        let totalBytes = 0;
        for (const att of origParsed.attachments) {
          if (totalBytes + att.size > MAX_FORWARD_ATTACHMENTS_BYTES) break;
          const got = await gmailCall<{ data?: string }>(
            token,
            `/messages/${encodeURIComponent(orig.id)}/attachments/${encodeURIComponent(att.id)}`,
          );
          if (got.data) {
            const bytes = decodeBase64Url(got.data);
            totalBytes += bytes.byteLength;
            if (totalBytes <= MAX_FORWARD_ATTACHMENTS_BYTES) {
              collected.push({ filename: att.filename, contentType: att.contentType, data: bytes });
            }
          }
        }
        if (collected.length > 0) attachments = collected;
      }

      const raw = encodeMimeMessage({
        from: mail.from,
        to: mail.to,
        cc: mail.cc,
        bcc: mail.bcc,
        subject: mail.subject,
        text,
        inReplyTo,
        references,
        attachments,
      });
      return { raw, ...(threadId ? { threadId } : {}) };
    }

    const provider: MailProvider = {
      async listFolders(): Promise<MailFolder[]> {
        const res = await gmailCall<{ labels?: { id: string; name: string }[] }>(token, "/labels");
        return (res.labels ?? []).map((l) => ({
          id: l.id,
          name: l.name,
          ...(ROLE_BY_LABEL[l.id] ? { role: ROLE_BY_LABEL[l.id] } : {}),
        }));
      },

      async search(query: MailQuery): Promise<MailSummary[]> {
        const params = new URLSearchParams({ maxResults: String(clampLimit(query.limit)) });
        const q = buildGmailSearchQuery(query);
        if (q) params.set("q", q);
        if (query.folder && query.folder !== "ALL") {
          params.append("labelIds", query.folder);
        } else if (!query.folder) {
          params.append("labelIds", "INBOX");
        }
        const list = await gmailCall<{ messages?: { id: string }[] }>(token, `/messages?${params}`);
        const refs = list.messages ?? [];
        if (refs.length === 0) return [];
        const fetched = await Promise.all(refs.map((r) => fetchMessage(r.id).catch(() => null)));
        return fetched
          .filter((m): m is GmailRawMessage => m !== null)
          .map((m) => {
            const { text, attachments } = extractParts(m.payload);
            return toMailSummary(m, text, attachments.length > 0);
          });
      },

      async read(id: string): Promise<MailMessage> {
        return toMailMessage(await fetchMessage(id));
      },

      async attachment(messageId: string, attachmentId: string) {
        const msg = await fetchMessage(messageId);
        const meta = extractParts(msg.payload).attachments.find((a) => a.id === attachmentId);
        const att = await gmailCall<{ data?: string }>(
          token,
          `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
        );
        if (!att.data) throw new MailError("Gmail returned an empty attachment", false);
        return {
          filename: meta?.filename || "attachment",
          contentType: meta?.contentType || "application/octet-stream",
          data: decodeBase64Url(att.data),
        };
      },

      async createDraft(mail: OutgoingMail): Promise<{ id: string }> {
        const { raw, threadId } = await prepareOutgoing(mail);
        const created = await gmailCall<{ id: string }>(token, "/drafts", {
          method: "POST",
          body: JSON.stringify({ message: { raw, ...(threadId ? { threadId } : {}) } }),
        });
        return { id: created.id };
      },

      async send(mail: OutgoingMail): Promise<{ id: string | null }> {
        const { raw, threadId } = await prepareOutgoing(mail);
        const sent = await gmailCall<{ id?: string }>(token, "/messages/send", {
          method: "POST",
          body: JSON.stringify({ raw, ...(threadId ? { threadId } : {}) }),
        });
        return { id: sent.id ?? null };
      },

      async move(id: string, folder: string): Promise<void> {
        if (folder === "TRASH") {
          await provider.trash(id);
          return;
        }
        const current = await gmailCall<{ labelIds?: string[] }>(
          token,
          `/messages/${encodeURIComponent(id)}?format=minimal`,
        );
        const removeLabelIds = (current.labelIds ?? []).filter((l) => SYSTEM_FOLDERS.has(l) && l !== folder);
        const addLabelIds = current.labelIds?.includes(folder) ? [] : [folder];
        if (removeLabelIds.length === 0 && addLabelIds.length === 0) return;
        await gmailCall(token, `/messages/${encodeURIComponent(id)}/modify`, {
          method: "POST",
          body: JSON.stringify({ addLabelIds, removeLabelIds }),
        });
      },

      async setFlags(id: string, flags: { read?: boolean; flagged?: boolean }): Promise<void> {
        const addLabelIds: string[] = [];
        const removeLabelIds: string[] = [];
        if (flags.read === true) removeLabelIds.push("UNREAD");
        else if (flags.read === false) addLabelIds.push("UNREAD");
        if (flags.flagged === true) addLabelIds.push("STARRED");
        else if (flags.flagged === false) removeLabelIds.push("STARRED");
        if (addLabelIds.length === 0 && removeLabelIds.length === 0) return;
        await gmailCall(token, `/messages/${encodeURIComponent(id)}/modify`, {
          method: "POST",
          body: JSON.stringify({ addLabelIds, removeLabelIds }),
        });
      },

      async archive(id: string): Promise<void> {
        await gmailCall(token, `/messages/${encodeURIComponent(id)}/modify`, {
          method: "POST",
          body: JSON.stringify({ removeLabelIds: ["INBOX"] }),
        });
      },

      async trash(id: string): Promise<void> {
        await gmailCall(token, `/messages/${encodeURIComponent(id)}/trash`, { method: "POST" });
      },

      async close(): Promise<void> {},
    };
    return provider;
  }

  return {
    connector: {
      async open(account: MailAccountRef): Promise<MailProvider> {
        if (!account.accessToken) throw new MailAuthError("Missing Google Workspace access token for Gmail");
        return makeProvider(account.accessToken);
      },
    },

    poller: {
      async newMessages(
        account: MailAccountRef,
        folder: string,
        state: MailPollState | null,
        pollOptions: { limit?: number } = {},
      ): Promise<{ messages: MailSummary[]; state: MailPollState }> {
        const token = account.accessToken;
        if (!token) throw new MailAuthError("Missing Google Workspace access token for Gmail");
        const limit = clampLimit(pollOptions.limit ?? 50);

        if (!state?.cursor) {
          const profile = await gmailCall<{ historyId?: string }>(token, "/profile");
          return {
            messages: [],
            state: { lastUid: 0, uidValidity: 0, cursor: profile.historyId ? String(profile.historyId) : null },
          };
        }

        const addedIds = new Set<string>();
        let nextCursor = state.cursor;
        let pageToken: string | undefined;
        try {
          do {
            const params = new URLSearchParams({
              startHistoryId: state.cursor,
              historyTypes: "messageAdded",
              maxResults: "100",
            });
            if (folder && folder !== "ALL") params.set("labelId", folder);
            if (pageToken) params.set("pageToken", pageToken);
            const page = await gmailCall<{
              historyId?: string;
              nextPageToken?: string;
              history?: { messagesAdded?: { message?: { id?: string; labelIds?: string[] } }[] }[];
            }>(token, `/history?${params}`);
            if (page.historyId) nextCursor = String(page.historyId);
            for (const entry of page.history ?? []) {
              for (const added of entry.messagesAdded ?? []) {
                const msg = added.message;
                if (!msg?.id) continue;
                if (folder && folder !== "ALL" && msg.labelIds && !msg.labelIds.includes(folder)) continue;
                addedIds.add(msg.id);
              }
            }
            pageToken = page.nextPageToken;
          } while (pageToken && addedIds.size < limit);
        } catch (error) {
          if (error instanceof GmailHttpError && error.status === 404) {
            // `historyId` expired (older than ~7 days): re-baseline from current profile and return recent messages
            // so `mail_seen` deduplicates safely without breaking the watch.
            const profile = await gmailCall<{ historyId?: string }>(token, "/profile");
            const recent = await makeProvider(token).search({
              folder: folder === "ALL" ? "ALL" : folder || "INBOX",
              limit,
            });
            return {
              messages: recent,
              state: { lastUid: 0, uidValidity: 0, cursor: profile.historyId ? String(profile.historyId) : nextCursor },
            };
          }
          throw error;
        }

        if (addedIds.size === 0) {
          return { messages: [], state: { lastUid: 0, uidValidity: 0, cursor: nextCursor } };
        }
        const provider = makeProvider(token);
        const ids = [...addedIds].slice(0, limit);
        const fetched = await Promise.all(
          ids.map((id) =>
            provider.read(id).catch((err) => {
              if (err instanceof GmailHttpError && err.status === 404) return null;
              throw err;
            }),
          ),
        );
        return {
          messages: fetched.filter((m): m is MailMessage => m !== null),
          state: { lastUid: 0, uidValidity: 0, cursor: nextCursor },
        };
      },
    },

    async watch(accessToken: string, topicName: string): Promise<{ historyId: string; expiration: Date }> {
      const res = await gmailCall<{ historyId?: string; expiration?: string }>(accessToken, "/watch", {
        method: "POST",
        body: JSON.stringify({
          topicName,
          labelIds: ["INBOX"],
          labelFilterBehavior: "INCLUDE",
        }),
      });
      const expMs = Number(res.expiration);
      return {
        historyId: String(res.historyId ?? ""),
        expiration: new Date(Number.isFinite(expMs) && expMs > 0 ? expMs : Date.now() + 7 * 86_400_000),
      };
    },
  };
}
