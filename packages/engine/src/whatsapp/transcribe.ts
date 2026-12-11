import { firstWords, type SpeechEngine, speechEnginesFor, whatsappFileMessage } from "@talos/adapters";
import { and, desc, eq, gt, schema } from "@talos/db";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import {
  accountToken,
  gatewayForAccount,
  gatewayOrNull,
  publishWhatsAppChanged,
  requireWhatsAppUse,
  type WhatsAppAccountRow,
  type WhatsAppDeps,
} from "./accounts";
import { notByRule } from "./auto-reply";

/**
 * Voice messages heard before the number's agent reads a conversation (docs/adr/doug-0004-whatsapp-bridge.md, addendum
 * 2026-11-15): each one the contact sent since the number last wrote is fetched from WhatsApp through the gateway and
 * put into words by the server's speech engines (the same that hear the app's voice messages, ADR 0100). The words
 * become the message's body, so the agent reads "[audio] …" instead of a file it can't open, a member's conversation
 * with the agent gets what they said, and the app shows it under the recording. One heard is never heard again.
 */

/** The longest recording heard: past it, the agent reads "[audio]" and hands over, as before. */
export const WHATSAPP_HEAR_MAX_SECONDS = 10 * 60;
/** At most this many recordings per answer: a long run of them is someone's monologue, the latest matter. */
const HEAR_AT_MOST = 5;
/** An engine works alone this long before the next starts beside it. */
const ALONE_MS = 8000;

/** One recording put into words by whichever engine answers first; empty: none heard anything. */
async function wordsOf(
  engines: SpeechEngine[],
  orgId: string,
  file: { bytes: Uint8Array; mimeType: string },
  media: { mimeType: string; seconds: number | null } | null,
  terms: string[],
) {
  const seconds = media?.seconds ?? null;
  const words = await firstWords(
    engines,
    {
      audio: file.bytes,
      contentType: media?.mimeType || file.mimeType,
      // Detected from the audio by the engines that would take this as an order.
      language: null,
      terms,
      orgId,
      ...(seconds !== null ? { durationMs: seconds * 1000 } : {}),
    },
    ALONE_MS,
  );
  return words?.text.replace(/\s+/g, " ").trim() ?? "";
}

export interface WhatsAppHearDeps extends WhatsAppDeps {
  /** The server's speech engines, in order; absent or empty: recordings stay "[audio]". */
  speech?: () => SpeechEngine[];
}

/** Hears the contact's unheard recordings in a conversation; returns how many got words. Never throws. */
export async function hearWhatsAppAudio(
  deps: WhatsAppHearDeps,
  account: WhatsAppAccountRow,
  chat: Pick<typeof schema.whatsappChats.$inferSelect, "id">,
  terms: string[] = [],
): Promise<number> {
  const engines = await speechEnginesFor(deps.speech?.() ?? [], account.orgId);
  const gateway = gatewayOrNull(deps, account);
  if (engines.length === 0 || !gateway || account.status !== "connected") return 0;
  try {
    const messages = schema.whatsappMessages;
    const [lastOut] = await deps.db
      .select({ at: messages.at })
      .from(messages)
      .where(and(eq(messages.chatId, chat.id), eq(messages.fromMe, true), notByRule))
      .orderBy(desc(messages.at))
      .limit(1);
    const rows = await deps.db
      .select({ id: messages.id, at: messages.at, raw: messages.raw, media: messages.media })
      .from(messages)
      .where(
        and(
          eq(messages.chatId, chat.id),
          eq(messages.fromMe, false),
          eq(messages.kind, "audio"),
          eq(messages.body, ""),
          lastOut ? gt(messages.at, lastOut.at) : undefined,
        ),
      )
      .orderBy(desc(messages.at))
      .limit(HEAR_AT_MOST);
    if (rows.length === 0) return 0;
    const token = await accountToken(deps, account);
    let heard = 0;
    for (const row of rows.reverse()) {
      const message = whatsappFileMessage(row.raw);
      const seconds = row.media?.seconds ?? null;
      if (!message || (seconds !== null && seconds > WHATSAPP_HEAR_MAX_SECONDS)) continue;
      const text = await gateway
        .downloadMedia(token, { message })
        .then((file) => wordsOf(engines, account.orgId, file, row.media, terms))
        .catch(() => "");
      if (!text) continue;
      const body = text.slice(0, 20_000);
      await deps.db
        .update(messages)
        .set({ body })
        .where(and(eq(messages.id, row.id), eq(messages.body, "")));
      await deps.db
        .update(schema.whatsappChats)
        .set({ lastText: body.slice(0, 200) })
        .where(and(eq(schema.whatsappChats.id, chat.id), eq(schema.whatsappChats.lastAt, row.at)));
      heard++;
    }
    return heard;
  } catch {
    // Hearing is a help: a gateway or a database that fails leaves the recordings as they were.
    return 0;
  }
}

/**
 * One voice message put into words because a person asked, either way it went: kept as its body, so it is heard once.
 * Refused where this server hears nothing (`whatsapp.voice_off`) or nothing could be heard (`whatsapp.unheard`).
 */
export async function transcribeWhatsAppMessage(
  deps: WhatsAppHearDeps,
  userId: string,
  orgId: string,
  accountId: string,
  messageId: string,
): Promise<{ text: string }> {
  const account = await requireWhatsAppUse(deps.db, userId, orgId, accountId);
  const messages = schema.whatsappMessages;
  const [row] = await deps.db
    .select()
    .from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.id, messageId)));
  if (!row) throw new NotFoundError("Message not found");
  if (row.kind !== "audio") throw new ValidationError("Only a voice message can be put into words");
  if (row.body.trim()) return { text: row.body };
  const message = whatsappFileMessage(row.raw);
  if (!message) throw new ValidationError("This message has no recording to hear");
  if ((row.media?.seconds ?? 0) > WHATSAPP_HEAR_MAX_SECONDS) {
    throw new ValidationError("The recording is too long", "whatsapp.recording_long");
  }
  const engines = await speechEnginesFor(deps.speech?.() ?? [], orgId);
  if (engines.length === 0) throw new ConflictError("This server doesn't hear recordings", "whatsapp.voice_off");
  if (account.status !== "connected") throw new ValidationError("This number isn't connected");
  const file = await gatewayForAccount(deps, account).downloadMedia(await accountToken(deps, account), { message });
  const heard = await wordsOf(engines, orgId, file, row.media, []).catch(() => "");
  if (!heard) throw new ValidationError("Nothing could be heard in the recording", "whatsapp.unheard");
  const text = heard.slice(0, 20_000);
  await deps.db.update(messages).set({ body: text }).where(eq(messages.id, row.id));
  await deps.db
    .update(schema.whatsappChats)
    .set({ lastText: text.slice(0, 200) })
    .where(and(eq(schema.whatsappChats.id, row.chatId), eq(schema.whatsappChats.lastAt, row.at)));
  await publishWhatsAppChanged(deps, account, { chatId: row.chatId });
  return { text };
}
