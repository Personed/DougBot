import type { WhatsAppMessage } from "../whatsapp/types";

/** What tells who a WhatsApp message is from. */
export type WhatsAppSenderFacts = Pick<
  WhatsAppMessage,
  "fromMe" | "senderName" | "senderPhone" | "autoRule" | "sentByUserId" | "sentByAgentId"
>;

/**
 * Who a bubble is from, to tell a run: one sender's messages in a row, whose first bubble says who speaks and the
 * ones after it don't say it again. Two messages are one sender's when this is the same for both.
 *
 * Theirs by who wrote it. In a group that is the member, by number and name: WhatsApp hides many members' numbers,
 * and two of them in a row are told apart by their names alone. A conversation with one person is all that
 * person's, under whichever of their addresses a message came.
 *
 * Ours by who or what sent it: an automatic reply, an agent, a person in the app, the phone itself.
 */
export function whatsappSender(message: WhatsAppSenderFacts, group: boolean): string {
  if (!message.fromMe) return group ? `them:${message.senderPhone ?? ""}:${message.senderName}` : "them";
  if (message.autoRule) return "me:auto";
  if (message.sentByAgentId) return `me:agent:${message.sentByAgentId}`;
  if (message.sentByUserId) return `me:user:${message.sentByUserId}`;
  return "me:phone";
}
