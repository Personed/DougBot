import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { AuditExportQuery, AuditQuery, AuditRow } from "@talos/client";
import { AUDIT_SHOWS, auditDetailEntries, auditDlp, auditQueryOf, auditRangeFrom } from "@talos/client/lib/audit";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import type { TFunction } from "i18next";
import { AUDIT_SEARCH_WAIT_MS } from "@/components/Audit";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { ADA_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Auditoria's guardrails view, search, period and export (docs/adr/doug-0136-guardrails-and-governance.md): what each
 * asks the server, and a DLP detection's and a hidden-instructions page's details in the row's panel, masked.
 */

const NOON = new Date();
NOON.setHours(12, 0, 0, 0);
setSystemTime(NOON);
afterAll(() => setSystemTime());
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const realSave = fileSaver.save;
let saved: { url: string; name: string }[] = [];
beforeEach(() => {
  saved = [];
  fileSaver.save = (url, name) => {
    saved.push({ url, name });
  };
});
afterEach(() => {
  fileSaver.save = realSave;
  cleanup();
});

const click = (el: Element) => act(async () => fireEvent.click(el));
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

const row = (over: Partial<AuditRow> & Pick<AuditRow, "id">): AuditRow => ({
  at: at(5),
  actor: { type: "agent", id: ADA_ID, name: "Ada" },
  action: "tool.call",
  target: { type: "tool", id: "create_issue" },
  details: { kind: "internal", behind: "person", input: {} },
  runId: "run-1",
  channelId: GENERAL_ID,
  channel: { id: GENERAL_ID, name: "general", kind: "channel" },
  onBehalfOf: { id: "u-walter", name: "Walter" },
  outcome: "done",
  approval: null,
  secret: null,
  seq: null,
  hash: null,
  operationId: null,
  operation: null,
  cause: null,
  annotations: [],
  ...over,
});

const DLP_ROW = row({
  id: "g-dlp",
  action: "guardrails.dlp_detected",
  target: { type: "tool", id: "gmail_send" },
  details: {
    tool: "gmail_send",
    title: "Gmail: Send",
    personalOf: "u-walter",
    dlp: {
      action: "redact",
      findings: [
        { detector: "cpf", count: 2, samplesMasked: ["***.***.***-12", "123.456.789-09"] },
        { detector: "email", count: 1, samplesMasked: ["j***@acme.com"] },
      ],
    },
  },
  outcome: null,
});
const INJECTION_ROW = row({
  id: "g-inj",
  at: at(6),
  action: "guardrail.prompt_injection",
  target: { type: "tool", id: "web_fetch" },
  details: { tool: "web_fetch", hiddenInstructions: ["evil.example.com", { host: "Other.Example" }, "not a host!"] },
  outcome: null,
});
const BLOCKED_ROW = row({
  id: "g-block",
  at: at(7),
  target: { type: "tool", id: "web_fetch" },
  details: {
    kind: "read",
    behind: "person",
    reason: "Blocked by the workspace's website policy",
    refusal: "guardrail_domain",
    input: {},
  },
  outcome: "refused",
});
const PLAIN_ROW = row({ id: "plain", at: at(8) });
const CONFIG_ROW = row({
  id: "cfg-1",
  at: at(9),
  actor: { type: "person", id: "u-walter", name: "Walter" },
  action: "organization.approvals_level",
  target: { type: "organization", id: ORG_ID },
  details: {
    before: { level: "ask_sensitive", webhookSecret: "***" },
    after: { level: "always_ask", webhookSecret: "***" },
  },
  runId: null,
  channelId: null,
  channel: null,
  onBehalfOf: null,
  outcome: null,
});
const ROWS = [DLP_ROW, INJECTION_ROW, BLOCKED_ROW, PLAIN_ROW, CONFIG_ROW];
const GUARDED = new Set(["g-dlp", "g-inj", "g-block"]);
const CONFIG = new Set(["cfg-1"]);

/** The fake API with the audit's newer filters read here, and every query it was asked kept. */
const go = async () => {
  const api = createFakeApi(seedState({ audit: ROWS }));
  const asked: AuditQuery[] = [];
  const list = api.orgs.audit;
  api.orgs.audit = async (orgId, query = {}) => {
    asked.push(query);
    const page = await list(orgId, query);
    const from = query.from ? Date.parse(query.from) : null;
    const q = query.q?.toLowerCase();
    return {
      ...page,
      rows: page.rows.filter(
        (r) =>
          (!query.guardrailsOnly || GUARDED.has(r.id)) &&
          (!query.configOnly || CONFIG.has(r.id)) &&
          (from === null || Date.parse(r.at) >= from) &&
          (!q || `${r.action} ${r.target.id ?? ""}`.toLowerCase().includes(q)),
      ),
    };
  };
  Object.assign(api.orgs, {
    auditExportUrl: (orgId: string, query: AuditExportQuery = {}) => {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== false) qs.set(k, String(v));
      return `/api/app/organizations/${orgId}/audit/export?${qs}`;
    },
  });
  const r = await renderApp(`/org/${ORG_ID}/settings/audit`, { api });
  await settle(6);
  return { api, r, asked };
};
const section = () => screen().getByRole("region", { name: "Histórico" });
const ids = () => [...section().querySelectorAll(".audit-row")].length;
const lastAsked = (asked: AuditQuery[]) => asked.at(-1) ?? {};

const t = ((key: string, o?: Record<string, unknown>) =>
  o && Object.keys(o).length ? `${key}(${Object.values(o).join(",")})` : key) as unknown as TFunction;

describe("Auditoria's filters in words", () => {
  test("the guardrails shortcut, the search and the period, on both apps", () => {
    expect(AUDIT_SHOWS).toContain("guardrails");
    expect(auditQueryOf("guardrails", null)).toEqual({ guardrailsOnly: true });
    expect(auditQueryOf("guardrails", "ag")).toEqual({ via: "ag", guardrailsOnly: true });
    // Two arguments read as they always did.
    expect(auditQueryOf("all", null)).toEqual({});
    expect(auditQueryOf("people", "ag")).toEqual({ actorType: "person", kind: "change" });
    const now = new Date("2026-12-05T12:00:00Z");
    expect(auditRangeFrom("7d", now)).toBe("2026-11-28T12:00:00.000Z");
    expect(auditRangeFrom("90d", now)).toBe("2026-09-06T12:00:00.000Z");
    expect(auditRangeFrom("all", now)).toBeUndefined();
    expect(auditQueryOf("problems", null, { q: "  gmail ", range: "30d", now })).toEqual({
      outcome: ["refused", "failed"],
      q: "gmail",
      from: "2026-11-05T12:00:00.000Z",
    });
    expect(auditQueryOf("all", null, { q: "   ", range: "all", now })).toEqual({});
  });

  test("a DLP detection's details: the action in words, detectors and masked samples only", () => {
    const found = auditDlp(t, DLP_ROW);
    expect(found?.action).toBe("audit.dlpAction.redact");
    expect(found?.findings).toEqual([
      // A sample that reads as a raw value is never shown.
      { detector: "cpf", label: "governance.dlp.detector.cpf", count: 2, samples: ["***.***.***-12"] },
      { detector: "email", label: "governance.dlp.detector.email", count: 1, samples: ["j***@acme.com"] },
    ]);
    expect(auditDlp(t, PLAIN_ROW)).toBeNull();
    // They have their own place: never the generic list, nor whose personal connection it was.
    expect(auditDetailEntries(DLP_ROW.details).map(([k]) => k)).toEqual(["tool", "title"]);
  });
});

describe("Configurações → Auditoria: guardrails, search, period and export", () => {
  test("the guardrails shortcut asks for guardrail events only", async () => {
    const { asked } = await go();
    expect(ids()).toBe(5);
    await click(within(section()).getByRole("radio", { name: "Guardrails e segurança" }));
    await settle(4);
    expect(lastAsked(asked).guardrailsOnly).toBe(true);
    expect(ids()).toBe(3);
  });

  test("the settings shortcut filters config changes and the detail panel renders before -> after diffs with masking", async () => {
    const { asked } = await go();
    await click(within(section()).getByRole("radio", { name: "Alterações de configuração" }));
    await settle(4);
    expect(lastAsked(asked).configOnly).toBe(true);
    expect(ids()).toBe(1);
    // Agent picker is hidden for config changes.
    expect(within(section()).queryByRole("combobox", { name: "Agente" })).toBeNull();

    const configRow = section().querySelector(".audit-row") as HTMLElement;
    await click(configRow);
    const panel = screen().getByRole("complementary", { name: "Detalhe do histórico" });
    const diff = panel.querySelector(".audit-diff");
    expect(diff).toBeTruthy();
    expect(diff?.textContent).toContain("O que mudou");
    expect(diff?.textContent).toContain("ask_sensitive");
    expect(diff?.textContent).toContain("always_ask");
    expect(diff?.textContent).toContain("escondido");
    expect(diff?.textContent).not.toContain("***");
  });

  test("the search waits for typing to stop, then asks with its words", async () => {
    const { asked } = await go();
    const box = within(section()).getByRole("searchbox", { name: "Buscar no histórico" });
    await act(async () => fireEvent.change(box, { target: { value: "web" } }));
    await settle(2);
    expect(asked.some((q) => q.q)).toBe(false);
    await wait(AUDIT_SEARCH_WAIT_MS + 50);
    await settle(4);
    expect(lastAsked(asked).q).toBe("web");
    expect(ids()).toBe(2);
  });

  test("a period asks from its start", async () => {
    const { asked } = await go();
    const trigger = within(section()).getByRole("combobox", { name: "Período" });
    trigger.focus();
    await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
    await click(screen().getByRole("option", { name: "Últimos 7 dias" }));
    await settle(4);
    const from = lastAsked(asked).from;
    expect(from).toBeTruthy();
    const days = (Date.now() - Date.parse(from ?? "")) / 86_400_000;
    expect(Math.round(days)).toBe(7);
  });

  test("export downloads what is on screen, as CSV or JSON", async () => {
    await go();
    await click(within(section()).getByRole("radio", { name: "Guardrails e segurança" }));
    await settle(4);
    const exportMenu = async () => {
      const trigger = within(section()).getByRole("button", { name: "Exportar" });
      await act(async () => {
        fireEvent.keyDown(trigger, { key: "Enter" });
        fireEvent.keyUp(trigger, { key: "Enter" });
      });
      await settle(2);
      return screen().getByRole("menu");
    };
    await click(within(await exportMenu()).getByRole("menuitem", { name: "Exportar CSV" }));
    await settle(2);
    await click(within(await exportMenu()).getByRole("menuitem", { name: "Exportar JSON" }));
    await settle(2);
    expect(saved).toHaveLength(2);
    const [csv, json] = saved.map((s) => new URL(s.url, "http://x"));
    expect(csv?.pathname).toBe(`/api/app/organizations/${ORG_ID}/audit/export`);
    expect(csv?.searchParams.get("format")).toBe("csv");
    expect(csv?.searchParams.get("guardrailsOnly")).toBe("true");
    expect(json?.searchParams.get("format")).toBe("json");
    expect(saved[0]?.name).toMatch(/^audit-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(saved[1]?.name).toMatch(/\.json$/);
  });

  test("a guardrail's rows read in words, and the panel shows findings masked and the sites by host", async () => {
    await go();
    const rows = [...section().querySelectorAll<HTMLElement>(".audit-row")];
    const titles = rows.map((r) => r.querySelector(".audit-row__title")?.textContent ?? "");
    // Never the raw action.
    expect(titles.join(" ")).not.toMatch(/guardrails?\./);
    await click(rows[0] as HTMLElement);
    let panel = screen().getByRole("complementary", { name: "Detalhe do histórico" });
    const dlp = panel.querySelector(".audit-dlp")?.textContent ?? "";
    expect(dlp).toContain("***.***.***-12");
    expect(dlp).toContain("j***@acme.com");
    expect(panel.textContent).not.toContain("123.456.789-09");
    expect(panel.textContent).not.toContain("u-walter");
    expect(panel.querySelectorAll(".audit-dlp__finding")).toHaveLength(2);

    await click(rows[1] as HTMLElement);
    panel = screen().getByRole("complementary", { name: "Detalhe do histórico" });
    const hosts = [...panel.querySelectorAll(".audit-hidden__hosts .ac-chip")].map((c) => c.textContent);
    expect(hosts).toEqual(["evil.example.com", "other.example"]);

    await click(rows[2] as HTMLElement);
    panel = screen().getByRole("complementary", { name: "Detalhe do histórico" });
    const reason = panel.querySelector(".audit-panel__reason")?.textContent ?? "";
    expect(reason).not.toContain("guardrail_domain");
    expect(reason).not.toContain("website policy");
  });
});
