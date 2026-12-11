import { and, type Database, eq, schema } from "@talos/db";

/**
 * What an agent that answers WhatsApp numbers reads in its own block (docs/adr/doug-0004-whatsapp-bridge.md, addendum
 * 2026-12-09): how a person tells it, in any chat of the app, how to act there. That is a direction for the number,
 * saved at once into its instructions (`whatsapp_number_rules` `direction`), the same text the WhatsApp page's
 * instructions show and the agent follows on the number. Null for an agent that answers none.
 */
export async function whatsappDirectionLine(db: Database, orgId: string, agentId: string): Promise<string | null> {
  const numbers = await db
    .select({ label: schema.whatsappAccounts.label, phone: schema.whatsappAccounts.phone })
    .from(schema.whatsappAccounts)
    .where(and(eq(schema.whatsappAccounts.orgId, orgId), eq(schema.whatsappAccounts.agentId, agentId)))
    .orderBy(schema.whatsappAccounts.label);
  if (numbers.length === 0) return null;
  const named = numbers.map((n) => `"${n.label}"${n.phone ? ` (+${n.phone})` : ""}`).join(", ");
  return [
    "# Your WhatsApp",
    `You answer the workspace's WhatsApp number${numbers.length > 1 ? "s" : ""} ${named}, following each number's own instructions (its direcionamento, on the app's WhatsApp page).`,
    "- When a person here tells you how to act on WhatsApp (what to answer the people who write, tone, prices, what never to say, when to hand a conversation to a person), that is a direction for the number: save it at once with `whatsapp_number_rules` `direction`, summarized in their language, without asking first (`find_tools` finds it when it isn't listed). Then say in one short line that it is in the number's direcionamento.",
    "- A task for now (send this message, read that conversation) is no direction: do it with the other `whatsapp_*` tools.",
  ].join("\n");
}
