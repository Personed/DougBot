/**
 * An agent's own mailbox (docs/adr/doug-0134-agent-mailbox.md): mail to `<name>@AGENT_MAIL_DOMAIN` reaches a Cloudflare
 * Email Worker (`deploy/agent-mail/`), which hands every message to this server as one signed request. Here: the
 * signature both sides make, and the raw message read into what the engine keeps. No sockets, no database.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { AddressObject, EmailAddress } from "mailparser";
import { htmlToText } from "./html-text";
import { MAX_TEXT_CHARS, snippetOf, toAddress } from "./imap-parse";
import type { MailAddress } from "./mail";

/** The headers the Worker sends with each message. */
export const AGENT_MAIL_HEADERS = {
  /** Unix seconds when it was signed (a retry signs again). */
  timestamp: "x-agent-mail-timestamp",
  /** The Worker's id for this delivery: the same message retried keeps it, so it is stored once. */
  delivery: "x-agent-mail-delivery",
  /** The envelope recipient (`RCPT TO`), lowercase: the mailbox it is for, whatever `To` says. */
  to: "x-agent-mail-to",
  /** The envelope sender (`MAIL FROM`). */
  from: "x-agent-mail-from",
  /** `v1=<hex HMAC-SHA256>`. */
  signature: "x-agent-mail-signature",
} as const;

/** How far a signature's time may be from this server's clock. */
export const AGENT_MAIL_SIGNATURE_WINDOW_MS = 5 * 60_000;

/** The largest message taken: above Cloudflare Email Routing's own 25 MiB, with room for the encoding. */
export const AGENT_MAIL_MAX_BYTES = 40 * 1024 * 1024;

const sha256Hex = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

/** What is signed: the time, the delivery, the recipient and the body's hash, so none can be swapped. */
function signedText(timestamp: string, delivery: string, to: string, body: Uint8Array) {
  return `v1.${timestamp}.${delivery}.${to.toLowerCase()}.${sha256Hex(body)}`;
}

/** The signature header's value (the Worker does the same with Web Crypto; tests and tools use this one). */
export function signAgentMail(secret: string, timestamp: string, delivery: string, to: string, body: Uint8Array) {
  return `v1=${createHmac("sha256", secret)
    .update(signedText(timestamp, delivery, to, body))
    .digest("hex")}`;
}

export class AgentMailSignatureError extends Error {
  constructor(reason: string) {
    super(`agent mail signature refused: ${reason}`);
    this.name = "AgentMailSignatureError";
  }
}

/** The delivery a signed request carries, or `AgentMailSignatureError`. */
export function verifyAgentMail(
  secret: string,
  headers: Headers,
  body: Uint8Array,
  now: Date = new Date(),
): { delivery: string; to: string; from: string } {
  const timestamp = headers.get(AGENT_MAIL_HEADERS.timestamp) ?? "";
  const delivery = headers.get(AGENT_MAIL_HEADERS.delivery) ?? "";
  const to = (headers.get(AGENT_MAIL_HEADERS.to) ?? "").trim().toLowerCase();
  const given = headers.get(AGENT_MAIL_HEADERS.signature) ?? "";
  if (!/^\d{1,12}$/.test(timestamp)) throw new AgentMailSignatureError("no time");
  if (!/^[A-Za-z0-9-]{8,80}$/.test(delivery)) throw new AgentMailSignatureError("no delivery id");
  if (!to.includes("@") || to.length > 320) throw new AgentMailSignatureError("no recipient");
  if (Math.abs(now.getTime() - Number(timestamp) * 1000) > AGENT_MAIL_SIGNATURE_WINDOW_MS)
    throw new AgentMailSignatureError("too old");
  const wanted = Buffer.from(signAgentMail(secret, timestamp, delivery, to, body));
  const got = Buffer.from(given);
  if (got.length !== wanted.length || !timingSafeEqual(got, wanted)) throw new AgentMailSignatureError("mismatch");
  return { delivery, to, from: (headers.get(AGENT_MAIL_HEADERS.from) ?? "").trim().toLowerCase().slice(0, 320) };
}

export interface InboundAttachment {
  /** Its place among the message's attachments: what the engine hands back to read it again. */
  index: number;
  filename: string;
  contentType: string;
  size: number;
}

/** A received message as the engine keeps it (the raw source is kept beside it). */
export interface InboundMail {
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  /** ISO 8601: the message's own date, else `receivedAt`. */
  date: string;
  /** Plain text (the HTML part as text when there is one), capped at `MAX_TEXT_CHARS`. */
  text: string;
  snippet: string;
  messageIdHeader: string | null;
  references: string[];
  attachments: InboundAttachment[];
}

function addresses(value: AddressObject | AddressObject[] | undefined): MailAddress[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out: MailAddress[] = [];
  const walk = (entries: EmailAddress[]) => {
    for (const entry of entries) {
      if (entry.group) walk(entry.group);
      const a = toAddress(entry);
      if (a) out.push(a);
    }
  };
  for (const item of list) walk(item.value);
  return out;
}

const cap = (text: string) => (text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n[…truncated]` : text);

/** Reads a raw message (RFC 5322). Never throws on a malformed one: what can't be read is left empty. */
export async function parseInboundMail(raw: Uint8Array, receivedAt: Date = new Date()): Promise<InboundMail> {
  const parsed = await (await import("mailparser")).simpleParser(Buffer.from(raw), {
    skipImageLinks: true,
    skipTextToHtml: true,
  });
  // The HTML part when there is one: it is what people see, and a text part may say something else.
  const plain =
    typeof parsed.html === "string" ? htmlToText(parsed.html.slice(0, MAX_TEXT_CHARS * 4)) : (parsed.text ?? "");
  const text = cap(plain.replace(/\r\n/g, "\n").trim());
  const references = parsed.references
    ? (Array.isArray(parsed.references) ? parsed.references : parsed.references.split(/\s+/)).filter(Boolean)
    : [];
  const date = parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : receivedAt;
  return {
    from: addresses(parsed.from)[0] ?? null,
    to: addresses(parsed.to),
    cc: addresses(parsed.cc),
    replyTo: addresses(parsed.replyTo),
    subject: (parsed.subject ?? "").slice(0, 998),
    date: date.toISOString(),
    text,
    snippet: snippetOf(text),
    messageIdHeader: parsed.messageId ?? null,
    references: references.slice(-50),
    attachments: (parsed.attachments ?? [])
      .filter((a) => a.contentDisposition !== "inline" || !a.contentId)
      .map((a, index) => ({
        index,
        filename: (a.filename || `attachment-${index + 1}`).replace(/[/\\\r\n]/g, "_").slice(0, 200),
        contentType: a.contentType || "application/octet-stream",
        size: a.size ?? a.content.byteLength,
      })),
  };
}

/** One attachment's bytes, read again from the raw message (`index` as `parseInboundMail` listed it). */
export async function inboundAttachment(
  raw: Uint8Array,
  index: number,
): Promise<{ filename: string; contentType: string; data: Uint8Array } | null> {
  const parsed = await (await import("mailparser")).simpleParser(Buffer.from(raw), {
    skipImageLinks: true,
    skipTextToHtml: true,
  });
  const listed = (parsed.attachments ?? []).filter((a) => a.contentDisposition !== "inline" || !a.contentId);
  const a = listed[index];
  if (!a) return null;
  return {
    filename: (a.filename || `attachment-${index + 1}`).replace(/[/\\\r\n]/g, "_").slice(0, 200),
    contentType: a.contentType || "application/octet-stream",
    data: new Uint8Array(a.content),
  };
}

/** Replies and forwards from an agent's mailbox read like the IMAP path's (subjects, thread headers, quoted text). */
export {
  forwardBody,
  forwardSubject,
  MAIL_REFERENCES_MAX,
  mailAttachmentFilename,
  mailAttachmentType,
  replyHeaders,
  replySubject,
  trimReferences,
} from "./imap-parse";
