import { and, desc, type Executor, eq, isNull, schema } from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { ValidationError } from "./errors";
import { requirePermission } from "./organizations";
import type { ToolContext, ToolDefinition, ToolSource } from "./tools/types";

/**
 * The owner's purchase rule (docs/adr/doug-0080-instinct-mode.md). An agent declares a purchase before paying with
 * `purchase_check` (the item, its page, the store, the unit price, how many). It is a sensitive tool: a card asks a
 * person, unless the owner's rule covers it (`purchaseRuleCovers`): a limit is set, a person already approved this same
 * item, the new unit price is no higher than the last approved one, and the whole purchase is under the limit. Either
 * way the approved purchase is kept (`instinct_purchases`), and one unused approved purchase of the run lets one payment
 * through the browser (`paymentStepOf`, `takePurchasePermit`, checked by the Tool Gateway on every brain): a click on
 * "Finalizar compra" without one is refused with the way to ask.
 */

const { instinctPurchases, organizationSettings } = schema;

export const PURCHASE_TOOL = "purchase_check";

/** The most a limit may be, in cents (R$ 100.000): anything above is a typing mistake. */
export const PURCHASE_LIMIT_MAX_CENTS = 10_000_000;

/** The workspace's limit for one purchase without a card, in cents; null: every purchase asks. */
export async function purchaseLimitOf(db: Executor, orgId: string): Promise<number | null> {
  const [row] = await db
    .select({ cents: organizationSettings.purchaseLimitCents })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return row?.cents ?? null;
}

/** Owners and administrators set it, as instinct mode itself; null turns the rule off. */
export async function setPurchaseLimit(db: Executor, actorId: string, orgId: string, cents: number | null) {
  await requirePermission(db as never, actorId, orgId, "administrator");
  if (cents !== null && (!Number.isInteger(cents) || cents < 0 || cents > PURCHASE_LIMIT_MAX_CENTS)) {
    throw new ValidationError("purchaseLimitCents must be whole cents between 0 and 10000000");
  }
  await db
    .insert(organizationSettings)
    .values({ orgId, purchaseLimitCents: cents })
    .onConflictDoUpdate({
      target: organizationSettings.orgId,
      set: { purchaseLimitCents: cents, updatedAt: new Date() },
    });
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "organization.purchase_limit",
    target: { type: "organization", id: orgId },
    details: { purchaseLimitCents: cents },
  });
  return cents;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const words = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** What the rule compares: the product's page without its query or fragment, else the item's words with the store. */
export function itemKeyOf(input: { url?: unknown; item?: unknown; store?: unknown }): string {
  const url = str(input.url);
  if (url) {
    try {
      const u = new URL(url);
      return `url:${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
    } catch {
      // Not an address: the words decide.
    }
  }
  return `item:${words(str(input.store))}|${words(str(input.item))}`;
}

const centsOf = (price: unknown) =>
  typeof price === "number" && Number.isFinite(price) && price > 0 ? Math.round(price * 100) : null;
const quantityOf = (q: unknown) => (typeof q === "number" && Number.isInteger(q) && q >= 1 ? q : 1);
const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: currency || "BRL" }).format(cents / 100);

/**
 * Whether the owner's rule lets this purchase through without a card, and why (the words the agent reads), or null:
 * a limit is set, a person approved this item before, the unit price is no higher than the last approved one, and the
 * whole purchase is within the limit.
 */
export async function purchaseRuleCovers(
  db: Executor,
  orgId: string,
  input: Record<string, unknown>,
): Promise<string | null> {
  const limit = await purchaseLimitOf(db, orgId);
  const unit = centsOf(input.price);
  if (limit === null || unit === null) return null;
  const total = unit * quantityOf(input.quantity);
  if (total > limit) return null;
  const key = itemKeyOf(input);
  const rows = await db
    .select({ unitCents: instinctPurchases.unitCents, decided: instinctPurchases.decided })
    .from(instinctPurchases)
    .where(and(eq(instinctPurchases.orgId, orgId), eq(instinctPurchases.itemKey, key)))
    .orderBy(desc(instinctPurchases.createdAt))
    .limit(50);
  const last = rows[0];
  if (!last || !rows.some((r) => r.decided === "person") || unit > last.unitCents) return null;
  const currency = str(input.currency) || "BRL";
  return `the owner's rule: the same item a person approved before, at ${money(unit, currency)} (last time ${money(last.unitCents, currency)}), ${money(total, currency)} in all, within the limit of ${money(limit, currency)}`;
}

/** Buttons and tasks that pay: a click on one needs an approved purchase of the run. */
const PAYS =
  /\b(finalizar (a )?compra|finalizar (o )?pedido|fechar (o )?pedido|concluir (a )?compra|confirmar (a )?compra|confirmar (o )?pagamento|confirmar (o )?pedido|comprar agora|pagar( agora| com)?|efetuar (o )?pagamento|place (your )?order|buy now|pay now|complete (the )?(purchase|order|payment)|confirm (the )?(purchase|payment|order)|submit (the )?order|finalizar pago|comprar ya|pagar ahora)\b/i;
/** The same, said as a task (`web_task`, `person_browser_task`): buying, ordering or paying something. */
const BUYS = /\b(compr[aeo]r?|compre|pag[aeo]r?|pague|fazer (o )?pedido|buy|purchase|order|pay for|checkout)\b/i;

/**
 * The step of a browser or desktop call that pays, in words, or null: a click's or a plan step's target that names a
 * paying button, or a `web_task` that buys. Typing, reading and opening pay nothing.
 */
export function paymentStepOf(tool: string, input: Record<string, unknown>): string | null {
  if (tool === "web_task" || tool === "person_browser_task") {
    const task = str(input.task);
    return BUYS.test(task) ? task.slice(0, 160) : null;
  }
  if (tool === "browser_click" || tool === "browser_press") {
    const target = str(input.target);
    return PAYS.test(target) ? target : null;
  }
  if (tool === "browser_do" || tool === "desktop_do") {
    const steps = Array.isArray(input.steps) ? input.steps : [];
    for (const s of steps) {
      if (!s || typeof s !== "object") continue;
      const step = s as Record<string, unknown>;
      const verb = str(step.do ?? step.action).toLowerCase();
      if (verb && !["click", "double_click", "press", "tap", "submit"].includes(verb)) continue;
      const target = str(step.target);
      if (PAYS.test(target)) return target;
    }
  }
  return null;
}

/**
 * Takes the run's oldest approved purchase not used yet, for one payment; null when it has none. Used once: a second
 * payment needs a second purchase.
 */
export async function takePurchasePermit(db: Executor, orgId: string, runId: string | undefined) {
  if (!runId) return null;
  const [row] = await db
    .select()
    .from(instinctPurchases)
    .where(
      and(eq(instinctPurchases.orgId, orgId), eq(instinctPurchases.runId, runId), isNull(instinctPurchases.usedAt)),
    )
    .orderBy(instinctPurchases.createdAt)
    .limit(1);
  if (!row) return null;
  const [taken] = await db
    .update(instinctPurchases)
    .set({ usedAt: new Date() })
    .where(and(eq(instinctPurchases.id, row.id), isNull(instinctPurchases.usedAt)))
    .returning();
  return taken ?? null;
}

/** What a payment without an approved purchase reads. */
export const PAYMENT_REFUSED = (step: string) =>
  `Not paid: "${step}" pays, and this run has no approved purchase. Call ${PURCHASE_TOOL} first with the item, its page, the store, the unit price and the quantity you see on the screen now: the owner's rule approves it at once when it covers it, otherwise a card asks a person. Then do this step again.`;

function purchaseTool(): ToolDefinition {
  return {
    name: PURCHASE_TOOL,
    description:
      "Before paying for anything (a purchase, an order, a booking, a subscription), declare it here with what the checkout shows now. When the owner's rule covers it (the same item a person approved before, at a price no higher, within the limit) it is approved at once; otherwise a person approves it on a card. Only then click the button that pays. One call per purchase.",
    inputSchema: {
      type: "object",
      properties: {
        item: { type: "string", maxLength: 300, description: "What is bought, as the store names it." },
        url: { type: "string", maxLength: 2000, description: "The product's page, when there is one." },
        store: { type: "string", maxLength: 120, description: "Where (Mercado Livre, iFood, a supplier)." },
        price: {
          type: "number",
          description: "One unit's price as the checkout shows it now, with shipping split in.",
        },
        quantity: { type: "integer", minimum: 1, maximum: 10_000 },
        currency: { type: "string", maxLength: 3, description: "ISO code, BRL by default." },
      },
      required: ["item", "store", "price"],
      additionalProperties: false,
    },
    scope: "",
    sensitive: true,
    describe(input) {
      const unit = centsOf(input.price) ?? 0;
      const qty = quantityOf(input.quantity);
      const currency = str(input.currency) || "BRL";
      return {
        title: `Comprar ${qty > 1 ? `${qty}× ` : ""}${str(input.item)} (${str(input.store)})`,
        detail: `${money(unit, currency)}${qty > 1 ? ` cada, ${money(unit * qty, currency)} no total` : ""}${str(input.url) ? `\n${str(input.url)}` : ""}`,
      };
    },
    standingRule: (input, ctx) => purchaseRuleCovers(ctx.db, ctx.orgId, input),
    async execute(input, ctx: ToolContext) {
      const unit = centsOf(input.price);
      if (unit === null) return { content: "Give the unit price as a number above zero.", isError: true };
      const currency = (str(input.currency) || "BRL").toUpperCase();
      const byRule = ctx.approved ? null : await purchaseRuleCovers(ctx.db, ctx.orgId, input);
      const [row] = await ctx.db
        .insert(instinctPurchases)
        .values({
          orgId: ctx.orgId,
          agentId: ctx.agentId,
          runId: ctx.runId ?? null,
          itemKey: itemKeyOf(input),
          item: str(input.item).slice(0, 300),
          store: str(input.store).slice(0, 120),
          url: str(input.url) || null,
          unitCents: unit,
          quantity: quantityOf(input.quantity),
          currency,
          decided: ctx.approved ? "person" : "rule",
          decidedByUserId: ctx.approvedBy ?? null,
        })
        .returning({ id: instinctPurchases.id });
      const why = ctx.approved ? "a person approved it" : (byRule ?? "nothing here asks for this purchase");
      return {
        content: `Approved (${why}). Pay now, once, for exactly this; if the checkout shows another price or quantity, stop and declare it again. Then tell them what you bought and for how much.`,
        data: { purchaseId: row?.id ?? null },
      };
    },
  };
}

/** `purchase_check`, every agent's: buying itself goes through the browser or a connected app's tool. */
export function createPurchaseToolSource(): ToolSource {
  return { name: "purchases", tools: async () => [purchaseTool()] };
}
