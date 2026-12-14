import type { WhatsAppChat, WhatsAppQuickReply } from "@talos/client";

/* What the composer reads of what is typed, kept apart from React so each rule is tested on its own. */

/**
 * `{nome}` and `{cliente}` filled in with the contact, each standing in for the other; with neither they leave no gap
 * behind, as the server does (`interpolateQuickReply`). The contact's name is outside text: it goes in as it is.
 */
export function fillQuickReply(body: string, chat: Pick<WhatsAppChat, "name" | "client"> | undefined): string {
  const name = chat?.name?.trim() || chat?.client?.trim() || "";
  const client = chat?.client?.trim() || name;
  return body.replace(/(,? ?)\{(nome|cliente)\}/gi, (_all, before: string, which: string) => {
    const value = which.toLowerCase() === "nome" ? name : client;
    return value ? before + value : "";
  });
}

/** The reply whose shortcut is all that was typed ("/preco"), the number's own before the workspace's; else null. */
export function quickReplyFor(
  text: string,
  replies: readonly WhatsAppQuickReply[],
  accountId: string,
): WhatsAppQuickReply | null {
  const typed = /^\/(\S+)$/.exec(text.trim())?.[1]?.toLowerCase();
  if (!typed) return null;
  const found = replies.filter((reply) => reply.shortcut.toLowerCase() === typed);
  return found.find((reply) => reply.accountId === accountId) ?? found[0] ?? null;
}

/**
 * An amount in reais as typed: "1.500" and "1.234,56" as Brazil writes them, "1234.5" and "1,234.56" as English does.
 * Blank is 0 (whoever pays types it). Null for anything that could be read two ways or isn't money: a charge must
 * never go out with another amount than the one meant.
 */
export function parsePixAmount(raw: string): number | null {
  const text = raw.replace(/r\$/i, "").replace(/\s/g, "");
  if (!text) return 0;
  if (/^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(text)) return Number(text.replace(/\./g, "").replace(",", "."));
  if (/^(\d{1,3}(,\d{3})+|\d+)\.\d{1,2}$/.test(text)) return Number(text.replace(/,/g, ""));
  return null;
}
