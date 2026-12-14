import { eq, schema } from "@talos/db";
import { appPageLink } from "../message-links";
import type { ToolContext } from "../tools/types";

/**
 * WhatsApp lives on the workspace's own WhatsApp page (docs/adr/doug-0001-whatsapp-numbers.md), never in an agent's
 * browser: a number is connected and reconnected there (its QR code scanned on the person's phone), and read and
 * written with the `whatsapp_*` tools (doug-0004). WhatsApp Web opened in the agent's browser, or a person asked to
 * scan its QR code there, is refused with that way instead, every time: it would tie a person's WhatsApp to a browser
 * nobody watches, beside the number the workspace already has.
 */

/** `data.code` of the refusal. */
export const WHATSAPP_PAGE_FIRST = "browser.whatsapp_page";

const WEB_HOSTS = new Set(["web.whatsapp.com", "wa.me", "api.whatsapp.com"]);

/** Whether an address is WhatsApp Web (or a link that opens it). */
export function isWhatsAppWeb(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return WEB_HOSTS.has(host) || (host === "whatsapp.com" && url.pathname.startsWith("/send"));
}

/** Whether a request for a person's help is WhatsApp Web's sign-in: its QR code, or WhatsApp Web by name. */
export function asksForWhatsAppWeb(instructions: string): boolean {
  const words = instructions.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (!/whats\s*app|\bzap\b/.test(words)) return false;
  // A code a site sends over WhatsApp is no sign-in of WhatsApp: only its QR code and its linked devices are.
  return /whats\s*app\s*web|\bqr\b|escane|\bscan|(aparelhos|dispositivos) conectados|linked devices|(re)?conect\w*\s+(o |meu |seu |nosso )?whats|(re)?connect\w*\s+(the |my |your )?whats/.test(
    words,
  );
}

const STATUS: Record<string, string> = {
  pending: "still connecting",
  qr: "waiting for its QR code to be scanned",
  disconnected: "disconnected",
  logged_out: "logged out",
};

/**
 * The way to WhatsApp for this run, said instead of opening WhatsApp Web; null where this server has no WhatsApp page
 * (no gateway and no number), so the browser stays the way.
 */
export async function whatsappPageWay(
  ctx: Pick<ToolContext, "db" | "orgId" | "agentId" | "runId">,
  page: boolean,
): Promise<string | null> {
  const all = await ctx.db
    .select({ id: schema.whatsappAccounts.id })
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.orgId, ctx.orgId));
  if (!page && all.length === 0) return null;
  const pageLink = appPageLink(ctx.orgId, "/whatsapp");
  const head = `Nothing was opened or asked: WhatsApp is never used in your browser here (WhatsApp Web), nor a person asked to scan its QR code there. This workspace has its own WhatsApp page, ${pageLink}, where its numbers are connected and reconnected (the QR code is scanned there, with the person's phone).`;
  // Loaded on use: the tools' module reaches most of the engine, and this one is read by the Tool Gateway.
  const { whatsappNumbersFor } = await import("./tools");
  const seen = all.length > 0 ? await whatsappNumbersFor(ctx).catch(() => []) : [];
  if (seen.length === 0) {
    const how =
      all.length > 0
        ? "The workspace has numbers there, but none is yours nor of the person you work for: ask them to put you on one (on the number's page, who answers it, or its people), then use the whatsapp_* tools."
        : "No number is connected yet: send the person that link to connect one there (Conectar número, the QR code on their phone); once it is, you read and write it with the whatsapp_* tools.";
    return `${head} ${how}`;
  }
  const lines = seen.map((n) => {
    const name = `"${n.label}"${n.phone ? ` (+${n.phone})` : ""}`;
    if (n.status === "connected") return `${name} is connected.`;
    const link = `${pageLink}?account=${n.id}`;
    return `${name} is ${STATUS[n.status] ?? n.status}: send the person its page, ${link}, to reconnect it there (Reconectar, then the QR code on their phone).`;
  });
  return `${head} Your numbers: ${lines.join(" ")} Read and write them with whatsapp_conversations, whatsapp_read, whatsapp_search and whatsapp_send, never the browser.`;
}
