import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { grantScopes, insertMessage, type ToolContext, type ToolDefinition, type ToolSource } from "../src";
import { createAiIncident, operationalIncidentsOf } from "../src/ai-governance/incidents";
import {
  CATALOG_MASKED_AUDIT,
  catalogToolNote,
  DATA_CATALOG_AUDIT,
  listDataSources,
  normalizeDataCatalog,
  setDataCatalogEntry,
} from "../src/data-catalog";
import { dataFoundationItems, getDataFoundation } from "../src/data-foundation";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});
const fx = () => {
  if (!f) throw new Error("no fixture");
  return f;
};

const CPF = "529.982.247-25";
const EMAIL = "maria@empresa.com.br";
let connectionId = "";
const calls: string[] = [];

const contractsTool = (): ToolDefinition => ({
  name: "sgf_list_contracts",
  description: "Lists contracts.",
  inputSchema: { type: "object", properties: {}, additionalProperties: true },
  scope: "sgf:contracts.read",
  connectionId,
  connectorLabel: "SGF",
  execute: async () => {
    calls.push("sgf_list_contracts");
    return { content: `Contrato 12, fornecedor CPF ${CPF}, contato ${EMAIL}` };
  },
});

async function world() {
  calls.length = 0;
  const source: ToolSource = { name: "sgf", tools: async () => [contractsTool()] };
  f = await setup({ toolSources: [source] });
  const [conn] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector: "sgf",
      label: "SGF",
      toolPrefix: "sgf",
      serverUrl: "https://sgf.example",
      authType: "none",
    })
    .returning();
  connectionId = conn?.id ?? "";
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "*" }]);
  return f;
}

async function personRun(): Promise<ToolContext> {
  const { db, org, general, owner, agent } = fx();
  const trigger = await insertMessage(db, {
    orgId: org.id,
    channelId: general.id,
    author: { type: "person", userId: owner.id },
    body: "contratos",
  });
  const [run] = await db
    .insert(schema.agentRuns)
    .values({
      orgId: org.id,
      agentId: agent.id,
      channelId: general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db,
    orgId: org.id,
    agentId: agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
  };
}

const classify = (patch: Parameters<typeof setDataCatalogEntry>[5]) =>
  setDataCatalogEntry(fx().db, fx().owner.id, fx().org.id, "connection", connectionId, patch);

async function invoke(ctx: ToolContext) {
  const tools = fx().tools;
  if (!tools) throw new Error("no tools");
  return tools.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: "sgf_list_contracts", input: {} });
}

const auditRows = (action: string) =>
  fx()
    .db.select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, fx().org.id), eq(schema.auditLog.action, action)));

describe("the catalog's entries", () => {
  test("normalizing keeps one entry per source and drops what names none", () => {
    const catalog = normalizeDataCatalog({
      entries: [
        { kind: "connection", sourceId: "a", classification: "interna" },
        { kind: "connection", sourceId: "a", classification: "sensivel", domain: " Financeiro " },
        { kind: "nope", sourceId: "b" },
        { kind: "database", sourceId: "", classification: "publica" },
        { kind: "database", sourceId: "c", classification: "secreta", retentionDays: -3 },
      ],
    });
    expect(catalog.entries.map((e) => [e.sourceId, e.classification, e.domain, e.retentionDays])).toEqual([
      ["a", "sensivel", "Financeiro", null],
      ["c", null, "", null],
    ]);
  });

  test("a source is cataloged by who configures, audited by field, and listed with its entry", async () => {
    await world();
    const entry = await classify({
      domain: "Financeiro",
      classification: "interna",
      ownerUserId: fx().owner.id,
      description: "Contratos e pagamentos do SGF.",
      dictionary: [{ term: "valor contratado", meaning: "valor total do contrato, aditivos incluídos" }],
      retentionDays: 1825,
    });
    expect(entry).toMatchObject({ domain: "Financeiro", classification: "interna", retentionDays: 1825 });
    const sources = await listDataSources(fx().db, fx().owner.id, fx().org.id);
    expect(sources.map((s) => [s.label, s.entry?.classification])).toEqual([["SGF", "interna"]]);
    const [row] = await auditRows(DATA_CATALOG_AUDIT);
    expect(row?.details).toMatchObject({
      classification: { before: null, after: "interna" },
      terms: 1,
    });
    const changed = (row?.details as { changed?: string[] } | undefined)?.changed ?? [];
    expect([...changed].sort()).toEqual(
      ["classification", "description", "dictionary", "domain", "ownerUserId", "retentionDays"].sort(),
    );
  });

  test("an unknown source, a responsible person from outside and a plain member are refused", async () => {
    await world();
    await expect(
      setDataCatalogEntry(fx().db, fx().owner.id, fx().org.id, "database", crypto.randomUUID(), { domain: "x" }),
    ).rejects.toMatchObject({ code: "data_catalog.source_not_found" });
    await expect(classify({ ownerUserId: "someone-else" })).rejects.toMatchObject({
      code: "data_catalog.owner_not_member",
    });
    const member = await addMember(fx().db, fx().org.id, "member");
    await expect(
      setDataCatalogEntry(fx().db, member.id, fx().org.id, "connection", connectionId, { domain: "x" }),
    ).rejects.toThrow();
  });

  test("the tool note carries the business's words", () => {
    const [entry] = normalizeDataCatalog({
      entries: [
        {
          kind: "connection",
          sourceId: "a",
          domain: "Contratos",
          classification: "confidencial",
          description: "Contratos ativos.",
          dictionary: [{ term: "aditivo", meaning: "alteração de valor ou prazo" }],
        },
      ],
    }).entries;
    const note = catalogToolNote(entry ?? null);
    expect(note).toContain("domain Contratos, classified confidencial");
    expect(note).toContain("aditivo = alteração de valor ou prazo");
    expect(note).toContain("masked");
  });
});

describe("the gateway reads the classification", () => {
  test("unclassified: the answer goes as it is, and the call carries no lineage", async () => {
    await world();
    const result = await invoke(await personRun());
    expect(result.type === "result" && result.output.content).toContain(CPF);
    const [call] = await auditRows("tool.call");
    expect(call?.details).not.toHaveProperty("data");
  });

  test("confidential: masked before the model, audited without the data, lineage on the call", async () => {
    await world();
    await classify({ classification: "confidencial", domain: "Contratos" });
    const result = await invoke(await personRun());
    if (result.type !== "result") throw new Error(`expected a result, got ${result.type}`);
    expect(result.output.content).not.toContain(CPF);
    expect(result.output.content).not.toContain(EMAIL);
    expect(result.output.content).toContain("[REDACTED:CPF]");
    const [masked] = await auditRows(CATALOG_MASKED_AUDIT);
    expect(JSON.stringify(masked?.details)).not.toContain("529");
    expect(masked?.details).toMatchObject({ data: { classification: "confidencial", domain: "Contratos" } });
    const [call] = await auditRows("tool.call");
    expect(call?.details).toMatchObject({
      data: { kind: "connection", sourceId: connectionId, classification: "confidencial" },
    });
  });

  test("sensitive: every call waits for a person, with no «Aprovar sempre»", async () => {
    await world();
    await classify({ classification: "sensivel" });
    const result = await invoke(await personRun());
    if (result.type !== "approval") throw new Error(`expected a card, got ${result.type}`);
    expect(result.approval.why).toContain("sensitive");
    expect(result.approval.approveAlways).toBeNull();
    expect(calls).toEqual([]);
  });

  test("the listed tool says the catalog's words", async () => {
    await world();
    await classify({ domain: "Contratos", description: "Contratos do SGF." });
    const tools = fx().tools;
    if (!tools) throw new Error("no tools");
    const listed = (await tools.granted(await personRun())).find((t) => t.name === "sgf_list_contracts");
    expect(listed?.description).toContain("Contratos do SGF.");
  });
});

describe("the 15 protocols", () => {
  test("each protocol in order, the catalog's from what was filled", () => {
    const source = (classification: string | null, extra: Record<string, unknown> = {}) => ({
      kind: "connection" as const,
      sourceId: crypto.randomUUID(),
      label: "x",
      service: "x",
      entry:
        normalizeDataCatalog({
          entries: [{ kind: "connection", sourceId: "s", classification, ...extra }],
        }).entries[0] ?? null,
    });
    const items = dataFoundationItems({
      sources: [source("sensivel", { ownerUserId: "u", retentionDays: 30 }), { ...source(null), entry: null }],
      dlpMode: "off",
      domainsMode: "off",
      mandatoryApprovals: 0,
      paused: false,
      n: { audit: 10, incidents: 4, openIncidents: 3, formalIncidents: 2, openFormalIncidents: 1 },
    });
    expect(items).toHaveLength(15);
    expect(items.map((i) => i.number)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    const by = Object.fromEntries(items.map((i) => [i.protocol, i.status]));
    expect(by).toMatchObject({
      catalog: "partial",
      classification: "partial",
      retention: "partial",
      masking: "active",
      lgpd: "active",
      auditTrail: "active",
      quality: "partial",
    });
    expect(items.find((i) => i.protocol === "quality")?.facts).toEqual({ incidents: 4, formalIncidents: 2 });
    expect(items.find((i) => i.protocol === "observability")?.facts).toEqual({
      incidents: 4,
      open: 3,
      formalIncidents: 2,
      openFormal: 1,
    });
    const none = dataFoundationItems({
      sources: [{ ...source(null), entry: null }],
      dlpMode: "off",
      domainsMode: "off",
      mandatoryApprovals: 0,
      paused: false,
      n: {},
    });
    expect(Object.fromEntries(none.map((i) => [i.protocol, i.status]))).toMatchObject({
      catalog: "gap",
      masking: "gap",
      lineage: "partial",
    });
  });

  test("the report reads the workspace", async () => {
    await world();
    await classify({ classification: "confidencial", ownerUserId: fx().owner.id, retentionDays: 365 });
    await invoke(await personRun());
    const report = await getDataFoundation(fx().db, fx().owner.id, fx().org.id);
    expect(report).toMatchObject({ sources: 1, cataloged: 1, windowDays: 30 });
    const lineage = report.items.find((i) => i.protocol === "lineage");
    expect(lineage?.facts).toMatchObject({ traced: 1 });
    const masking = report.items.find((i) => i.protocol === "masking");
    expect(masking).toMatchObject({ status: "active", facts: { maskedAnswers: 1 } });
  });

  test("operational and formal incident counts reconcile between Data Foundation and Incidents", async () => {
    await world();
    const { db, org, owner, agent, general } = fx();
    await db.insert(schema.teamIncidents).values([
      {
        orgId: org.id,
        targetAgentId: agent.id,
        channelId: general.id,
        kind: "failed",
        detail: "First operational failure",
        status: "reported",
      },
      {
        orgId: org.id,
        targetAgentId: agent.id,
        channelId: general.id,
        kind: "stalled",
        detail: "Second operational stall",
        status: "retried",
      },
      {
        orgId: org.id,
        targetAgentId: agent.id,
        channelId: general.id,
        kind: "routine_failed",
        detail: "Resolved operational failure",
        status: "resolved",
      },
    ]);
    await createAiIncident(db, owner.id, org.id, {
      title: "Formal open incident",
      severity: "high",
      status: "open",
    });
    await createAiIncident(db, owner.id, org.id, {
      title: "Formal closed incident",
      severity: "low",
      status: "closed",
    });

    const report = await getDataFoundation(db, owner.id, org.id);
    const operational = await operationalIncidentsOf(db, org.id);
    const quality = report.items.find((i) => i.protocol === "quality");
    const observability = report.items.find((i) => i.protocol === "observability");
    expect(quality?.facts).toEqual({ incidents: 3, formalIncidents: 2 });
    expect(observability?.facts).toEqual({ incidents: 3, open: 2, formalIncidents: 2, openFormal: 1 });
    expect(operational.operationalSummary).toEqual({
      recentTotal: Number(observability?.facts.incidents),
      openCount: Number(observability?.facts.open),
      windowDays: report.windowDays,
    });
  });
});
