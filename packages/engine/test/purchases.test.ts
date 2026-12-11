import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { insertMessage } from "../src";
import { createPurchaseToolSource, itemKeyOf, paymentStepOf, setPurchaseLimit } from "../src/purchases";
import type { ToolContext, ToolSource } from "../src/tools/types";
import { type Fixture, setup } from "./fixtures";

/** The owner's purchase rule (docs/adr/doug-0080-instinct-mode.md). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** A browser that only clicks: what pays is the Tool Gateway's to hold. */
const browser: ToolSource = {
  name: "fake-browser",
  tools: async () => [
    {
      name: "browser_click",
      description: "Clicks.",
      inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
      scope: "",
      execute: async (input) => ({ content: `clicked ${String(input.target)}` }),
    },
  ],
};

async function runCtx(): Promise<ToolContext> {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "@dev compra mais 2 caixas",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
}

/** The tool's answer when it ran or was refused; `{}` when it became a card. */
const invoke = async (ctx: ToolContext, name: string, input: Record<string, unknown>) => {
  if (!f.tools) throw new Error("no tools");
  const r = await f.tools.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  return r.type === "result" ? r.output : { content: "", isError: undefined };
};

const BOX = "https://produto.mercadolivre.com.br/MLB-123-caixa-kraft?ref=abc";
const purchases = () => f.db.select().from(schema.instinctPurchases);
const approvalsNow = () => f.db.select().from(schema.approvals).where(eq(schema.approvals.orgId, f.org.id));

async function approvedBefore(unitCents: number) {
  await f.db.insert(schema.instinctPurchases).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    itemKey: itemKeyOf({ url: BOX }),
    item: "Caixa kraft 20x20",
    store: "Mercado Livre",
    url: BOX,
    unitCents,
    quantity: 2,
    decided: "person",
    decidedByUserId: f.owner.id,
    usedAt: new Date(),
  });
}

describe("what pays", () => {
  test("a click on a button that pays, a plan step that does, a task that buys; nothing else", () => {
    expect(paymentStepOf("browser_click", { target: "Finalizar compra" })).toBe("Finalizar compra");
    expect(paymentStepOf("browser_click", { target: "Place your order" })).toBe("Place your order");
    expect(paymentStepOf("browser_click", { target: "Adicionar ao carrinho" })).toBeNull();
    expect(
      paymentStepOf("browser_do", {
        steps: [
          { do: "open", target: "https://loja.example/pagar" },
          { do: "type", target: "Pagar com Pix", text: "x" },
          { do: "click", target: "Confirmar pagamento" },
        ],
      }),
    ).toBe("Confirmar pagamento");
    expect(paymentStepOf("web_task", { task: "compra 2 caixas kraft no Mercado Livre" })).not.toBeNull();
    expect(paymentStepOf("web_task", { task: "veja o preço da caixa kraft" })).toBeNull();
    expect(paymentStepOf("read_artifact", { target: "Finalizar compra" })).toBeNull();
  });

  test("the same product's page is one item, whatever its query", () => {
    expect(itemKeyOf({ url: BOX })).toBe(
      itemKeyOf({ url: "https://www.produto.mercadolivre.com.br/MLB-123-caixa-kraft/" }),
    );
    expect(itemKeyOf({ item: "Caixa Kraft 20x20", store: "Mercado Livre" })).toBe(
      itemKeyOf({ item: " caixa  kraft 20x20", store: "mercado livre" }),
    );
  });
});

describe("paying in the browser", () => {
  test("refused without an approved purchase, with the way to ask; adding to the cart is free", async () => {
    f = await setup({ toolSources: [createPurchaseToolSource(), browser] });
    const ctx = await runCtx();
    const pay = await invoke(ctx, "browser_click", { target: "Finalizar compra" });
    expect(pay.isError).toBe(true);
    expect(pay.content).toContain("purchase_check");
    expect((await invoke(ctx, "browser_click", { target: "Adicionar ao carrinho" })).content).toBe(
      "clicked Adicionar ao carrinho",
    );
  });
});

describe("the owner's rule", () => {
  test("no limit: a purchase asks on a card, and nothing is approved", async () => {
    f = await setup({ toolSources: [createPurchaseToolSource(), browser] });
    await approvedBefore(8900);
    const ctx = await runCtx();
    await invoke(ctx, "purchase_check", {
      item: "Caixa kraft 20x20",
      url: BOX,
      store: "Mercado Livre",
      price: 89,
      quantity: 2,
      why: "Reposição de embalagem: o estoque de caixas acabou e é o mesmo item da última compra.",
    });
    expect((await approvalsNow()).filter((a) => a.tool === "purchase_check")).toHaveLength(1);
    expect(await purchases()).toHaveLength(1);
  });

  test("the same item a person approved, at the same price, within the limit: bought once with no card", async () => {
    f = await setup({ toolSources: [createPurchaseToolSource(), browser] });
    await setPurchaseLimit(f.db, f.owner.id, f.org.id, 20_000);
    await approvedBefore(8900);
    const ctx = await runCtx();
    const ok = await invoke(ctx, "purchase_check", {
      item: "Caixa kraft 20x20",
      url: BOX,
      store: "Mercado Livre",
      price: 89,
      quantity: 2,
    });
    expect(ok.isError).toBeFalsy();
    expect(ok.content).toContain("the owner's rule");
    expect(await approvalsNow()).toHaveLength(0);
    expect((await purchases()).map((p) => p.decided).sort()).toEqual(["person", "rule"]);
    expect((await invoke(ctx, "browser_click", { target: "Finalizar compra" })).content).toBe(
      "clicked Finalizar compra",
    );
    // Used once: a second payment needs a second purchase.
    expect((await invoke(ctx, "browser_click", { target: "Finalizar compra" })).isError).toBe(true);
  });

  test("a higher price, a total over the limit, an item never approved: a card asks", async () => {
    f = await setup({ toolSources: [createPurchaseToolSource(), browser] });
    await setPurchaseLimit(f.db, f.owner.id, f.org.id, 20_000);
    await approvedBefore(8900);
    const ctx = await runCtx();
    const why = "Reposição de embalagem: o estoque de caixas acabou, e preciso comprar de novo hoje.";
    const base = { item: "Caixa kraft 20x20", url: BOX, store: "Mercado Livre", why };
    await invoke(ctx, "purchase_check", { ...base, price: 95, quantity: 2 });
    await invoke(ctx, "purchase_check", { ...base, price: 89, quantity: 3 });
    await invoke(ctx, "purchase_check", { ...base, url: "https://loja.example/outra-caixa", price: 10, quantity: 1 });
    expect((await approvalsNow()).filter((a) => a.tool === "purchase_check")).toHaveLength(3);
    expect(await purchases()).toHaveLength(1);
  });
});
