/**
 * Official Meta WhatsApp Cloud API adapter behind `WhatsAppGateway` (docs/adr/doug-0001-whatsapp-numbers.md).
 *
 * Unlike WhatsApp Web gateways that run a separate session service and pair via QR code, Meta Cloud API talks
 * directly to the Graph API using a Phone Number ID and system-user access token stored sealed inside
 * `whatsapp_accounts.tokenCiphertext` (`serializeMetaCloudToken` / `parseMetaCloudToken`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  bareJid,
  fileTimeoutMs,
  jidPhone,
  type WhatsAppEvent,
  type WhatsAppGateway,
  WhatsAppGatewayError,
  type WhatsAppMessage,
  type WhatsAppMessageKind,
} from "./whatsapp";

/** Credentials sealed inside `whatsapp_accounts.tokenCiphertext` for a Meta WhatsApp Cloud API number. */
export interface MetaCloudCredentials {
  phoneNumberId: string;
  accessToken: string;
  appSecret?: string;
  verifyToken?: string;
}

/** Serializes Meta Cloud API credentials as JSON for storage inside the encrypted token column. */
export function serializeMetaCloudToken(creds: MetaCloudCredentials): string {
  return JSON.stringify({
    phoneNumberId: creds.phoneNumberId,
    accessToken: creds.accessToken,
    ...(creds.appSecret ? { appSecret: creds.appSecret } : {}),
    ...(creds.verifyToken ? { verifyToken: creds.verifyToken } : {}),
  });
}

/** Parses and validates serialized Meta Cloud API credentials, throwing `WhatsAppGatewayError(400, ...)` if invalid. */
export function parseMetaCloudToken(token: string): MetaCloudCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(token);
  } catch {
    throw new WhatsAppGatewayError(400, "Invalid Meta Cloud API token: expected JSON credentials");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new WhatsAppGatewayError(400, "Invalid Meta Cloud API token: expected a JSON object");
  }
  const raw = parsed as Record<string, unknown>;
  const phoneNumberId = str(raw.phoneNumberId).trim();
  const accessToken = str(raw.accessToken).trim();
  if (!phoneNumberId || !accessToken) {
    throw new WhatsAppGatewayError(400, "Invalid Meta Cloud API token: phoneNumberId and accessToken are required");
  }
  const appSecret = str(raw.appSecret).trim();
  const verifyToken = str(raw.verifyToken).trim();
  return {
    phoneNumberId,
    accessToken,
    ...(appSecret ? { appSecret } : {}),
    ...(verifyToken ? { verifyToken } : {}),
  };
}

export interface MetaCloudGatewayOptions {
  /** Graph API version segment (default `"v21.0"`). */
  apiVersion?: string;
  /** Tests pass a fake. */
  fetch?: typeof fetch;
  /** Graph API origin (default `"https://graph.facebook.com"`). */
  baseUrl?: string;
}

const DEFAULT_API_VERSION = "v21.0";
const DEFAULT_BASE_URL = "https://graph.facebook.com";
const TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

const META_MEDIA_KEYS = ["imageMessage", "audioMessage", "videoMessage", "documentMessage", "stickerMessage"] as const;

const META_INBOUND_MEDIA_TYPES = new Set(["image", "video", "audio", "document", "sticker"]);

/**
 * Meta WhatsApp Cloud API implementation of `WhatsAppGateway`.
 *
 * Each method receives the serialized `MetaCloudCredentials` string as `token`, authenticates to the Graph API with
 * `Authorization: Bearer {accessToken}`, and maps Graph API errors into `WhatsAppGatewayError`.
 */
export function createMetaCloudGateway(options?: MetaCloudGatewayOptions): WhatsAppGateway {
  const http = options?.fetch ?? fetch;
  const base = (options?.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const version = (options?.apiVersion ?? DEFAULT_API_VERSION).replace(/^\/+|\/+$/g, "");
  const endpoint = (path: string) => `${base}/${version}${path}`;

  const callJson = async (
    creds: MetaCloudCredentials,
    method: string,
    path: string,
    body?: unknown,
    timeoutMs = TIMEOUT_MS,
  ): Promise<unknown> => {
    let res: Response;
    try {
      res = await http(endpoint(path), {
        method,
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new WhatsAppGatewayError(0, `Meta Cloud API didn't answer: ${String(error)}`);
    }
    const parsed = await readJsonSafe(res);
    if (!res.ok) throw new WhatsAppGatewayError(res.status, metaErrorMessage(parsed, res.status));
    return parsed;
  };

  return {
    name: "meta-cloud",

    async createInstance() {
      throw new WhatsAppGatewayError(400, "Meta Cloud API instances are created from Phone Number ID");
    },

    async connect() {},

    async status(token) {
      const creds = parseMetaCloudToken(token);
      let res: Response;
      try {
        res = await http(
          endpoint(`/${encodeURIComponent(creds.phoneNumberId)}?fields=id,display_phone_number,verified_name`),
          {
            method: "GET",
            headers: { Authorization: `Bearer ${creds.accessToken}` },
            signal: AbortSignal.timeout(TIMEOUT_MS),
          },
        );
      } catch (error) {
        throw new WhatsAppGatewayError(0, `Meta Cloud API didn't answer: ${String(error)}`);
      }
      return res.ok ? { connected: true, loggedIn: true } : { connected: false, loggedIn: false };
    },

    async logout() {},

    async deleteInstance() {},

    async sendText(token, { to, text, replyTo }) {
      const creds = parseMetaCloudToken(token);
      const digits = recipientDigits(to);
      const data = rec(
        await callJson(creds, "POST", `/${encodeURIComponent(creds.phoneNumberId)}/messages`, {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: digits,
          type: "text",
          text: { preview_url: false, body: text },
          ...(replyTo ? { context: { message_id: replyTo } } : {}),
        }),
      );
      const id = firstMessageId(data);
      if (!id) throw new WhatsAppGatewayError(502, "Meta Cloud API sent a message without an id");
      return { id, at: new Date() };
    },

    async sendFile(token, { to, kind, bytes, mimeType, fileName, caption, replyTo, gif, voice }) {
      const creds = parseMetaCloudToken(token);
      const digits = recipientDigits(to);
      const bareMime = mimeType.split(";")[0]?.trim() || "application/octet-stream";
      const isVoicePtt = kind === "audio" && Boolean(voice) && bareMime === "audio/ogg";

      // Step 1: upload media bytes to Meta's media endpoint to obtain a reusable media id.
      const form = new FormData();
      form.set("messaging_product", "whatsapp");
      form.set("type", bareMime);
      const blob = bytes instanceof Blob ? bytes : new Blob([bytes as Uint8Array<ArrayBuffer>], { type: bareMime });
      form.set("file", new File([blob], fileName, { type: bareMime }), fileName);

      let uploadRes: Response;
      try {
        uploadRes = await http(endpoint(`/${encodeURIComponent(creds.phoneNumberId)}/media`), {
          method: "POST",
          headers: { Authorization: `Bearer ${creds.accessToken}` },
          body: form,
          signal: AbortSignal.timeout(fileTimeoutMs(blob.size)),
        });
      } catch (error) {
        throw new WhatsAppGatewayError(0, `Meta Cloud API didn't answer: ${String(error)}`);
      }
      const uploaded = await readJsonSafe(uploadRes);
      if (!uploadRes.ok) {
        throw new WhatsAppGatewayError(uploadRes.status, metaErrorMessage(uploaded, uploadRes.status));
      }
      const mediaId = str(rec(uploaded).id);
      if (!mediaId) throw new WhatsAppGatewayError(502, "Meta Cloud API uploaded media without an id");

      // Step 2: send the message referencing the uploaded media id.
      const mediaPayload: Record<string, unknown> = {
        id: mediaId,
        ...(caption && kind !== "audio" ? { caption } : {}),
        ...(kind === "document" ? { filename: fileName } : {}),
        ...(isVoicePtt ? { voice: true } : {}),
      };
      const sent = rec(
        await callJson(creds, "POST", `/${encodeURIComponent(creds.phoneNumberId)}/messages`, {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: digits,
          type: kind,
          [kind]: mediaPayload,
          ...(replyTo ? { context: { message_id: replyTo } } : {}),
        }),
      );
      const id = firstMessageId(sent);
      if (!id) throw new WhatsAppGatewayError(502, "Meta Cloud API sent a file without an id");
      return {
        id,
        at: new Date(),
        message: {
          metaMediaId: mediaId,
          kind,
          mimeType: bareMime,
          fileName,
          ...(isVoicePtt ? { voice: true } : {}),
          ...(kind === "video" && gif ? { gif: true } : {}),
        },
      };
    },

    async sendSticker() {
      throw new WhatsAppGatewayError(400, "Meta Cloud API sticker sending requires a WebP media upload");
    },

    async markRead(token, { ids }) {
      const messageId = ids[ids.length - 1];
      if (!messageId) return;
      const creds = parseMetaCloudToken(token);
      await callJson(creds, "POST", `/${encodeURIComponent(creds.phoneNumberId)}/messages`, {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
      });
    },

    async setTyping() {},

    async react(token, { chat, id, emoji }) {
      const creds = parseMetaCloudToken(token);
      const digits = recipientDigits(chat);
      await callJson(creds, "POST", `/${encodeURIComponent(creds.phoneNumberId)}/messages`, {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: digits,
        type: "reaction",
        reaction: { message_id: id, emoji },
      });
    },

    async revoke() {
      throw new WhatsAppGatewayError(400, "Meta Cloud API does not support revoking sent messages");
    },

    async requestHistory() {
      throw new WhatsAppGatewayError(400, "Meta Cloud API does not support requesting chat history");
    },

    async profilePhoto() {
      return null;
    },

    async downloadMedia(token, { message }) {
      const creds = parseMetaCloudToken(token);
      const mediaId = extractMetaMediaId(message);
      if (!mediaId) {
        throw new WhatsAppGatewayError(400, "No Meta Cloud API media id found in message");
      }

      // Step 1: resolve the short-lived download URL and MIME type from Graph API.
      const meta = rec(await callJson(creds, "GET", `/${encodeURIComponent(mediaId)}`));
      const mediaUrl = str(meta.url);
      if (!mediaUrl) {
        throw new WhatsAppGatewayError(502, "Meta Cloud API returned media metadata without a url");
      }

      // Step 2: download the binary media using the same Bearer token.
      let res: Response;
      try {
        res = await http(mediaUrl, {
          method: "GET",
          headers: { Authorization: `Bearer ${creds.accessToken}` },
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        });
      } catch (error) {
        throw new WhatsAppGatewayError(0, `Meta Cloud API didn't answer: ${String(error)}`);
      }
      if (!res.ok) {
        const parsed = await readJsonSafe(res);
        throw new WhatsAppGatewayError(res.status, metaErrorMessage(parsed, res.status));
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      const mimeType =
        str(meta.mime_type) || res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
      return { mimeType, bytes };
    },
  };
}

/**
 * Verifies Meta's `X-Hub-Signature-256` webhook header (`sha256=<hmac-sha256-hex>`) using constant-time comparison.
 * Returns `false` for missing, empty, or malformed headers.
 */
export function verifyMetaWebhookSignature(
  rawBody: Uint8Array | string,
  signatureHeader: string | undefined,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret || !signatureHeader.startsWith("sha256=")) return false;
  const hex = signatureHeader.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const provided = Buffer.from(hex, "hex");
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/**
 * Parses a Meta WhatsApp Cloud API webhook payload (`entry[].changes[].value`) into normalized `WhatsAppEvent` items.
 *
 * Inbound messages produce `raw` shapes compatible with `whatsappFileMessage` and `whatsappMessageDetails` in
 * `whatsapp.ts` so downstream media downloads and message detail renderers work identically across gateways.
 */
export function parseMetaWebhookEvents(payload: unknown, instanceId: string): WhatsAppEvent[] {
  if (!instanceId) return [];
  const root = rec(payload);
  const entries = Array.isArray(root.entry) ? root.entry : [];
  const events: WhatsAppEvent[] = [];

  for (const rawEntry of entries) {
    const entry = rec(rawEntry);
    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    for (const rawChange of changes) {
      const change = rec(rawChange);
      const field = str(change.field);
      if (field && field !== "messages") continue;
      const value = rec(change.value);

      const contactNames = new Map<string, string>();
      for (const rawContact of Array.isArray(value.contacts) ? value.contacts : []) {
        const contact = rec(rawContact);
        const waId = str(contact.wa_id).trim();
        const name = str(rec(contact.profile).name).trim();
        if (waId && name) {
          contactNames.set(waId, name);
          const digits = waId.replace(/\D/g, "");
          if (digits) contactNames.set(digits, name);
        }
      }

      for (const rawMessage of Array.isArray(value.messages) ? value.messages : []) {
        const parsed = parseMetaMessage(rec(rawMessage), contactNames);
        if (parsed) events.push({ kind: "message", instanceId, message: parsed });
      }

      for (const rawStatus of Array.isArray(value.statuses) ? value.statuses : []) {
        const status = rec(rawStatus);
        const state = str(status.status);
        if (state !== "delivered" && state !== "read" && state !== "failed") continue;
        const id = str(status.id);
        const recipient = str(status.recipient_id).replace(/\D/g, "");
        if (!id || !recipient) continue;
        events.push({
          kind: "receipt",
          instanceId,
          chat: `${recipient}@s.whatsapp.net`,
          ids: [id],
          state,
          ...(state === "failed" ? { error: metaStatusError(status) } : {}),
        });
      }
    }
  }

  return events;
}

const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const cleanStr = (value: unknown): string => str(value).replaceAll("\u0000", "");

function numOrStr(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function recipientDigits(to: string): string {
  const digits = jidPhone(to) ?? to.replace(/\D/g, "");
  if (!digits) {
    throw new WhatsAppGatewayError(400, "Meta Cloud API requires a phone number recipient");
  }
  return digits;
}

function firstMessageId(data: Record<string, unknown>): string {
  const messages = Array.isArray(data.messages) ? data.messages : [];
  return str(rec(messages[0]).id);
}

function extractMetaMediaId(message: Record<string, unknown>): string {
  const direct = str(message.metaMediaId).trim();
  if (direct) return direct;
  for (const key of META_MEDIA_KEYS) {
    const part = rec(message[key]);
    const nested = str(part.id).trim() || str(part.metaMediaId).trim();
    if (nested) return nested;
  }
  return str(message.id).trim();
}

async function readJsonSafe(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function metaErrorMessage(parsed: unknown, status: number): string {
  const root = rec(parsed);
  if (typeof root.error === "string" && root.error) return root.error;
  const err = rec(root.error);
  const message = str(err.message);
  return message || `HTTP ${status}`;
}

/** The longest reason kept for a message Meta didn't deliver. */
const STATUS_ERROR_MAX = 500;

/**
 * Why Meta didn't deliver a message it had accepted (`statuses[].errors[0]`), the most telling words first, with
 * Meta's own code (131047: the 24 hours a business may answer in had passed). Empty when Meta gave no reason.
 */
function metaStatusError(status: Record<string, unknown>): string {
  const first = rec(Array.isArray(status.errors) ? status.errors[0] : null);
  const words = cleanStr(first.message) || cleanStr(first.title) || cleanStr(rec(first.error_data).details);
  const code = numOrStr(first.code);
  return [words, code === null ? "" : `(${code})`].filter(Boolean).join(" ").slice(0, STATUS_ERROR_MAX);
}

function parseMetaTimestamp(value: unknown): Date {
  const seconds = numOrStr(value);
  if (seconds !== null && seconds > 0) return new Date(seconds * 1000);
  return new Date();
}

function metaContextInfo(context: Record<string, unknown>, replyTo: string | null): Record<string, unknown> | null {
  const frequently = context.frequently_forwarded === true;
  const forwarded = frequently || context.forwarded === true;
  if (!forwarded) return null;
  return {
    isForwarded: true,
    forwardingScore: frequently ? 5 : 1,
    ...(replyTo ? { stanzaID: replyTo } : {}),
  };
}

function buildContactVcard(displayName: string, phones: string[]): string {
  const escapeVcard = (value: string) => value.replace(/[\r\n]/g, " ").replace(/([\\,;])/g, "\\$1");
  const lines = ["BEGIN:VCARD", "VERSION:3.0"];
  if (displayName) lines.push(`FN:${escapeVcard(displayName)}`);
  for (const phone of phones) {
    if (phone) lines.push(`TEL:${phone.replace(/[\r\n]/g, " ")}`);
  }
  lines.push("END:VCARD");
  return lines.join("\r\n");
}

function parseMetaMessage(msg: Record<string, unknown>, contactNames: Map<string, string>): WhatsAppMessage | null {
  const id = str(msg.id);
  const rawFrom = str(msg.from).trim();
  const digits = rawFrom.includes("@") ? (jidPhone(rawFrom) ?? rawFrom.replace(/\D/g, "")) : rawFrom.replace(/\D/g, "");
  const chat = rawFrom.includes("@") ? bareJid(rawFrom) : digits ? `${digits}@s.whatsapp.net` : "";
  if (!id || !chat) return null;

  const senderName = contactNames.get(rawFrom) ?? contactNames.get(digits) ?? "";
  const at = parseMetaTimestamp(msg.timestamp);
  const context = rec(msg.context);
  const replyTo = str(context.id) || null;
  const contextInfo = metaContextInfo(context, replyTo);
  const type = str(msg.type);

  const base = {
    id,
    chat,
    chatLid: null,
    sender: chat,
    senderName,
    fromMe: false,
    group: false,
    groupName: "",
    at,
  };

  if (type === "text") {
    const text = cleanStr(rec(msg.text).body);
    return {
      ...base,
      kind: "text",
      text,
      replyTo,
      media: null,
      raw: contextInfo ? { extendedTextMessage: { text, contextInfo } } : null,
    };
  }

  if (type === "button") {
    const button = rec(msg.button);
    const text = cleanStr(button.text) || cleanStr(button.payload);
    return {
      ...base,
      kind: "text",
      text,
      replyTo,
      media: null,
      raw: contextInfo ? { extendedTextMessage: { text, contextInfo } } : null,
    };
  }

  if (type === "interactive") {
    const interactive = rec(msg.interactive);
    const interactiveType = str(interactive.type);
    const buttonReply = rec(interactive.button_reply);
    const listReply = rec(interactive.list_reply);
    const nfmReply = rec(interactive.nfm_reply);
    let text = "";
    if (interactiveType === "button_reply" || Object.keys(buttonReply).length > 0) {
      text = cleanStr(buttonReply.title) || cleanStr(buttonReply.id);
    } else if (interactiveType === "list_reply" || Object.keys(listReply).length > 0) {
      text = cleanStr(listReply.title) || cleanStr(listReply.description) || cleanStr(listReply.id);
    } else if (interactiveType === "nfm_reply" || Object.keys(nfmReply).length > 0) {
      text = cleanStr(nfmReply.body) || cleanStr(nfmReply.name);
    }
    return {
      ...base,
      kind: "text",
      text,
      replyTo,
      media: null,
      raw: contextInfo ? { extendedTextMessage: { text, contextInfo } } : null,
    };
  }

  if (META_INBOUND_MEDIA_TYPES.has(type)) {
    const kind = type as Extract<WhatsAppMessageKind, "image" | "video" | "audio" | "document" | "sticker">;
    const part = rec(msg[kind]);
    const mediaId = cleanStr(part.id);
    const mimeType = cleanStr(part.mime_type) || "application/octet-stream";
    const fileName = cleanStr(part.filename) || null;
    const caption = cleanStr(part.caption);
    const sha256 = cleanStr(part.sha256);
    const rawPart: Record<string, unknown> = {
      ...(mediaId ? { id: mediaId } : {}),
      mimetype: mimeType,
      ...(caption ? { caption } : {}),
      ...(fileName ? { fileName } : {}),
      ...(sha256 ? { fileSha256: sha256 } : {}),
      ...(kind === "audio" && part.voice === true ? { ptt: true, PTT: true } : {}),
      ...(kind === "sticker" && part.animated === true ? { isAnimated: true } : {}),
      ...(contextInfo ? { contextInfo } : {}),
    };
    return {
      ...base,
      kind,
      text: caption,
      replyTo,
      media: { mimeType, fileName, seconds: null },
      raw: { [`${kind}Message`]: rawPart },
    };
  }

  if (type === "location") {
    const loc = rec(msg.location);
    const lat = numOrStr(loc.latitude);
    const lng = numOrStr(loc.longitude);
    const name = cleanStr(loc.name);
    const address = cleanStr(loc.address);
    const url = cleanStr(loc.url);
    const label = [name, address].filter(Boolean).join(" — ");
    const coords = lat !== null && lng !== null ? `${lat}, ${lng}` : "";
    return {
      ...base,
      kind: "location",
      text: label || coords,
      replyTo,
      media: null,
      raw: {
        locationMessage: {
          ...(lat !== null ? { degreesLatitude: lat } : {}),
          ...(lng !== null ? { degreesLongitude: lng } : {}),
          ...(name ? { name } : {}),
          ...(address ? { address } : {}),
          ...(url ? { url } : {}),
          ...(contextInfo ? { contextInfo } : {}),
        },
      },
    };
  }

  if (type === "contacts") {
    const rawContacts = Array.isArray(msg.contacts) ? msg.contacts.map(rec) : [];
    const entries = rawContacts.map((contact) => {
      const nameObj = rec(contact.name);
      const displayName =
        cleanStr(nameObj.formatted_name) ||
        [cleanStr(nameObj.first_name), cleanStr(nameObj.last_name)].filter(Boolean).join(" ");
      const phones = (Array.isArray(contact.phones) ? contact.phones : [])
        .map((p) => {
          const item = rec(p);
          return cleanStr(item.phone) || cleanStr(item.wa_id);
        })
        .filter(Boolean);
      return { displayName, vcard: buildContactVcard(displayName, phones) };
    });
    const text = entries
      .map((entry) => entry.displayName)
      .filter(Boolean)
      .join(", ");
    const raw =
      entries.length === 1
        ? { contactMessage: { ...entries[0], ...(contextInfo ? { contextInfo } : {}) } }
        : { contactsArrayMessage: { contacts: entries, ...(contextInfo ? { contextInfo } : {}) } };
    return {
      ...base,
      kind: "contact",
      text,
      replyTo,
      media: null,
      raw,
    };
  }

  if (type === "reaction") {
    const reaction = rec(msg.reaction);
    return {
      ...base,
      kind: "reaction",
      text: cleanStr(reaction.emoji),
      replyTo: str(reaction.message_id) || null,
      media: null,
      raw: null,
    };
  }

  return {
    ...base,
    kind: "other",
    text: "",
    replyTo,
    media: null,
    raw: contextInfo ? { contextInfo } : null,
  };
}
