import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  createProductHelpToolSource,
  insertMessage,
  productHelp,
  productHelpGuidance,
  setAgentAccess,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const links = (answer: string) => [...answer.matchAll(/^Link: (\S+)$/gm)].map((m) => m[1]);

describe("product_help: the help pages for agents", () => {
  test("finds the sections a question is about, with their public TALOS links, at most three", () => {
    const vps = productHelp("connect a VPS server", "en", "cloud");
    expect(links(vps)[0]).toBe("https://talos.app/docs/computers#web");
    expect(vps).toContain("**A server or VPS**");
    expect(links(vps).length).toBeLessThanOrEqual(3);
    // The person's language first, English beside it for a query in English.
    expect(links(productHelp("como trocar a conta de IA de um agente", "pt-BR", "cloud"))[0]).toBe(
      "https://talos.app/docs/ai-plans#switch",
    );
    expect(productHelp("como trocar a conta de IA de um agente", "pt-BR", "cloud")).toContain("**Todos nesta conta**");
    expect(links(productHelp("Devin one sign-in per agent", "pt-BR", "cloud"))).toContain(
      "https://talos.app/docs/ai-plans#per-agent",
    );
  });

  test("a page keeps the search to it, and links between pages become public TALOS addresses", () => {
    const answer = productHelp("Devin sign-in per agent", "en", "cloud", "ai-plans");
    expect(links(answer).every((l) => l?.startsWith("https://talos.app/docs/ai-plans#"))).toBe(true);
    expect(answer).toContain("(https://talos.app/docs/workspace-computer)");
    expect(answer).not.toContain("](/help/");
    expect(answer).not.toContain("agentes.chat");

    const who = productHelp("keep responding channel", "en", "cloud", "run-on-your-computer");
    expect(who).not.toContain("agentes.chat");

    const download = productHelp("download mac pc", "en", "selfhost", "run-on-your-computer");
    expect(download).toContain("https://talos.app/download");
    expect(download).toContain("TALOS");
    expect(download).not.toContain("agentes.chat");

    const keepOn = productHelp("Mac mini spare PC laptop", "en", "selfhost", "run-on-your-computer");
    expect(keepOn).toContain("https://talos.app/docs/run-on-your-computer#keep-on");
    expect(keepOn).not.toContain("](#keep-on)");
  });

  test("only the pages of the server's edition, with TALOS branding and no upstream-only install blocks", () => {
    const cloud = links(productHelp("install the server with Docker", "en", "cloud"));
    expect(cloud.some((l) => l?.includes("/install-on-a-server"))).toBe(false);
    const selfhost = productHelp("install the server with Docker", "en", "selfhost");
    expect(links(selfhost)[0]).toContain("https://talos.app/docs/install-on-a-server");
    expect(selfhost).toContain("https://talos.app/install");
    expect(selfhost).not.toContain("@talos/");
    // The command that runs the setup from the image keeps the words that say what it is.
    expect(selfhost).toContain("Without the installer, the same setup runs from the app's image");
    expect(selfhost).not.toContain("ghcr.io/agentes-chat/");
    expect(selfhost).not.toContain("agentes.chat");
    expect(links(productHelp("workspace computer", "en", "selfhost", "workspace-computer"))).not.toContain(
      "https://talos.app/docs/workspace-computer",
    );
  });

  test("nothing found: it lists the pages and says not to guess", () => {
    const answer = productHelp("zzzz qqqq", "en", "cloud");
    expect(links(answer)).toEqual([]);
    expect(answer).toContain("ai-plans (AI plans and accounts)");
    expect(answer).not.toContain("install-on-a-server");
    expect(answer).not.toContain("agentes.chat");
    expect(answer).toContain("say you're not sure rather than guess");
  });

  test("the tool answers in the language of the person behind the run and respects context:read", async () => {
    const fx = await setup({ toolSources: [createProductHelpToolSource("selfhost")] });
    f = fx;
    await fx.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, fx.owner.id));
    // Read-only context:read tool never asks approval, even at approvals_level = "always".
    await fx.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, fx.agent.id));
    const msg = await insertMessage(fx.db, {
      orgId: fx.org.id,
      channelId: fx.general.id,
      author: { type: "person", userId: fx.owner.id },
      body: "@dev onde conecto um servidor?",
    });
    const [run] = await fx.db
      .insert(schema.agentRuns)
      .values({
        orgId: fx.org.id,
        agentId: fx.agent.id,
        channelId: fx.general.id,
        threadRootId: msg.id,
        triggerMessageId: msg.id,
        trigger: "mention",
        hop: 1,
        status: "running",
      })
      .returning();
    if (!run) throw new Error("no run");
    const ctx: ToolContext = {
      db: fx.db,
      orgId: fx.org.id,
      agentId: fx.agent.id,
      runId: run.id,
      channelId: fx.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
    };
    const r = await fx.tools?.invoke(ctx, {
      toolUseId: "tu_help",
      name: "product_help",
      input: { query: "conectar servidor VPS" },
    });
    if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
    expect(links(r.output.content)[0]).toBe("https://talos.app/docs/computers#web");
    expect(r.output.content).toContain("**Um servidor ou VPS**");
    expect(r.output.content).not.toContain("agentes.chat");

    // Revoking context:read removes and blocks product_help.
    await setAgentAccess(fx.db, fx.owner.id, fx.org.id, fx.agent.id, {
      all: false,
      connectors: {},
      scopes: [],
      tools: { allow: [], deny: [] },
    });
    expect((await fx.tools?.list(ctx))?.some((t) => t.name === "product_help")).toBe(false);
    const denied = await fx.tools?.invoke(ctx, {
      toolUseId: "tu_help_denied",
      name: "product_help",
      input: { query: "conectar servidor VPS" },
    });
    expect(denied).toMatchObject({ type: "result", output: { isError: true } });
  });

  test("the prompt's line uses TALOS, offers the screen only with its tool, and names where a VPS goes", () => {
    expect(productHelpGuidance(true)).toContain("TALOS");
    expect(productHelpGuidance(true)).not.toContain("agentes.chat");
    expect(productHelpGuidance(true)).toContain("`offer_open_page`");
    expect(productHelpGuidance(false)).not.toContain("offer_open_page");
    expect(productHelpGuidance(false)).toContain("a server or a VPS is connected under Settings › Devices");
  });
});
