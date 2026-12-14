import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { grantScopes, type MachineCaller, type MachineStatus, type ToolContext, type ToolDefinition } from "../src";
import { createBrowserHandoffToolSource } from "../src/browser/handoff";
import { asksForWhatsAppWeb, isWhatsAppWeb, WHATSAPP_PAGE_FIRST, whatsappPageWay } from "../src/whatsapp/web-first";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const browserOpen: ToolDefinition = {
  name: "browser_open",
  description: "Open a page.",
  inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  scope: "",
  execute: async () => ({ content: "opened" }),
};

async function world() {
  f = await setup({ toolSources: [{ name: "browser", tools: async () => [browserOpen] }] });
  return runContext(f);
}

async function open(ctx: ToolContext, url: string) {
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name: "browser_open", input: { url } });
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

async function number(values: { label: string; status: "connected" | "logged_out"; mine: boolean }) {
  const [row] = await f.db
    .insert(schema.whatsappAccounts)
    .values({
      orgId: f.org.id,
      label: values.label,
      status: values.status,
      phone: "5511999990001",
      instanceId: `inst-${values.label}`,
      tokenCiphertext: "x",
      wrappedDataKey: "x",
      kekId: "x",
      hookHash: `hook-${values.label}`,
      agentId: values.mine ? f.agent.id : null,
    })
    .returning();
  return row?.id ?? "";
}

test("WhatsApp Web's addresses and its sign-in asked of a person", () => {
  expect(isWhatsAppWeb("https://web.whatsapp.com/")).toBe(true);
  expect(isWhatsAppWeb("https://wa.me/5511999990001")).toBe(true);
  expect(isWhatsAppWeb("https://api.whatsapp.com/send?phone=55")).toBe(true);
  expect(isWhatsAppWeb("https://www.whatsapp.com/business")).toBe(false);
  expect(isWhatsAppWeb("https://web.whatsapp.com.example.com/")).toBe(false);
  expect(isWhatsAppWeb("not a url")).toBe(false);
  expect(
    asksForWhatsAppWeb("Leia o QR code do WhatsApp Web no seu celular e escaneie para eu voltar a usar o WhatsApp."),
  ).toBe(true);
  expect(asksForWhatsAppWeb("Reconecte o WhatsApp lendo o código")).toBe(true);
  expect(asksForWhatsAppWeb("Scan the code in WhatsApp › Linked devices")).toBe(true);
  // A site's code that arrives over WhatsApp is that site's sign-in, not WhatsApp's.
  expect(asksForWhatsAppWeb("Digite o código que chegou no seu WhatsApp")).toBe(false);
  expect(asksForWhatsAppWeb("Escaneie o QR code do banco")).toBe(false);
});

test("a server with no WhatsApp page and no number leaves the browser as the way", async () => {
  const ctx = await world();
  expect((await open(ctx, "https://web.whatsapp.com/")).content).toBe("opened");
  // With the gateway on, the page is the way even before any number.
  const way = await whatsappPageWay(ctx, true);
  expect(way).toContain(`/org/${f.org.id}/whatsapp`);
  expect(way).toContain("No number is connected yet");
});

test("the agent's own number: WhatsApp Web is refused every time, with the number to reconnect on its page", async () => {
  const ctx = await world();
  const id = await number({ label: "Vendas", status: "logged_out", mine: true });
  const first = await open(ctx, "https://web.whatsapp.com/");
  expect(first.isError).toBe(true);
  expect(first.data).toMatchObject({ code: WHATSAPP_PAGE_FIRST });
  expect(first.content).toContain("never used in your browser here (WhatsApp Web)");
  expect(first.content).toContain(`"Vendas" (+5511999990001) is logged out`);
  expect(first.content).toContain(`/org/${f.org.id}/whatsapp?account=${id}`);
  expect(first.content).toContain("whatsapp_send");
  // Not a once-only suggestion: asked again, still the page.
  expect((await open(ctx, "https://web.whatsapp.com/")).data).toMatchObject({ code: WHATSAPP_PAGE_FIRST });
  expect((await open(ctx, "https://news.example.com/")).content).toBe("opened");
});

test("the person's own browser is theirs: WhatsApp Web open there goes past both checks", async () => {
  const personTask: ToolDefinition = {
    ...browserOpen,
    name: "person_browser_task",
    execute: async () => ({ content: "done" }),
  };
  const personDo: ToolDefinition = {
    ...browserOpen,
    name: "person_browser_do",
    execute: async () => ({ content: "done" }),
  };
  f = await setup({ toolSources: [{ name: "person", tools: async () => [personTask, personDo] }] });
  const ctx = await runContext(f);
  await number({ label: "Vendas", status: "logged_out", mine: true });
  const call = async (name: string, input: Record<string, unknown>) => {
    const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
    if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
    return r.output;
  };
  expect((await call("person_browser_task", { url: "https://web.whatsapp.com/" })).content).toBe("done");
  const steps = [{ do: "open", url: "https://web.whatsapp.com/" }];
  expect((await call("person_browser_do", { url: "x", steps })).content).toBe("done");
});

test("a connected number is read and written with the tools; one of somebody else's is asked for", async () => {
  const ctx = await world();
  await number({ label: "Comercial", status: "connected", mine: false });
  expect((await open(ctx, "https://web.whatsapp.com/")).content).toContain("none is yours nor of the person");
  await number({ label: "Suporte", status: "connected", mine: true });
  expect((await open(ctx, "https://wa.me/5511999990002")).content).toContain(
    `"Suporte" (+5511999990001) is connected.`,
  );
});

/** The agent's computer, online, its browser on `url`. */
async function computer(url: string): Promise<MachineCaller> {
  const paired = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "MacBook" });
  await f.db.update(schema.agents).set({ machineId: paired.machineId }).where(eq(schema.agents.id, f.agent.id));
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "browser:use" }]);
  return {
    async status(id): Promise<MachineStatus | null> {
      if (id !== paired.machineId) return null;
      return {
        id,
        orgId: f.org.id,
        name: "MacBook",
        online: true,
        execAllowed: true,
        os: "linux",
        protocol: 12,
        executors: { browser: { available: true, version: "0.39.1" } },
        paused: null,
        access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
      };
    },
    async call() {
      return { success: true, data: { url } } as never;
    },
  };
}

test("a person is never asked to scan WhatsApp's QR code on the agent's screen", async () => {
  const ctx = await world();
  await number({ label: "Vendas", status: "logged_out", mine: true });
  const hub = await computer("https://web.whatsapp.com/");
  const [ask] = await createBrowserHandoffToolSource({ machines: { hub } }).tools(ctx);
  expect(ask?.name).toBe("browser_ask_person");
  const asked = await ask?.execute(
    { instructions: "Leia o QR code do WhatsApp Web no seu celular e escaneie para eu voltar a usar o WhatsApp." },
    ctx,
  );
  expect(asked?.isError).toBe(true);
  expect(asked?.data).toMatchObject({ code: WHATSAPP_PAGE_FIRST });
  expect(asked?.content).toContain(`/org/${f.org.id}/whatsapp?account=`);
  // Whatever the words, the page the browser shows is WhatsApp Web.
  const onPage = await ask?.execute({ instructions: "Faça o que a tela pede, por favor" }, ctx);
  expect(onPage?.data).toMatchObject({ code: WHATSAPP_PAGE_FIRST });
});

test("any other help in the browser goes past the check", async () => {
  const ctx = await world();
  await number({ label: "Vendas", status: "logged_out", mine: true });
  const hub = await computer("https://bank.example.com/login");
  const [ask] = await createBrowserHandoffToolSource({ machines: { hub } }).tools(ctx);
  const other = await ask?.execute({ instructions: "Digite o código que chegou no seu WhatsApp" }, ctx);
  expect(other?.data?.code).not.toBe(WHATSAPP_PAGE_FIRST);
  expect(other?.content).not.toContain("WhatsApp page");
});
