import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApprovalRule } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, defaultGuardrails, meWithRole, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Settings › Governança (docs/adr/doug-0136-guardrails-and-governance.md): the entry for who may open it, its ten
 * tabs, the kill switch, the policies with the DLP tester, and every "Aprovar sempre" rule in one list.
 */

afterEach(() => cleanup());

type State = ReturnType<typeof seedState>;
const go = async (path: string, state: State = withChatPrefs(seedState(), {})) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};
const type = async (el: Element, value: string) => {
  await act(async () => fireEvent.change(el, { target: { value } }));
  await settle(2);
};
const nav = () => screen().getByRole("navigation", { name: "Seções das configurações" });
const rows = () => [...nav().querySelectorAll(".settings__link")].map((l) => l.lastChild?.textContent);
const strip = () => screen().getByRole("tablist", { name: "Guardrails e governança" });
const openTab = async (name: string) => {
  const tab = within(strip()).getByRole("tab", { name });
  await act(async () => {
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
  });
  await settle(6);
};

describe("the settings entry", () => {
  test("owners see Governança between the team and the connected apps, outside Modo Dev", async () => {
    await go("settings", withChatPrefs(seedState({ authConfig: { cloud: false } }), {}));
    expect(rows()).toEqual(["Geral", "Sua conta", "Pessoas e agentes", "Governança", "Apps conectados", "IA e plano"]);
  });

  test("a plain member, who neither configures, manages agents, reads the history nor approves, doesn't", async () => {
    const state = withChatPrefs(seedState(), {});
    meWithRole(state, ["post"]);
    await go("settings", state);
    expect(rows()).not.toContain("Governança");
  });

  test("its address opens the section with its title and ten tabs", async () => {
    await go("settings/governance");
    expect(nav().querySelector('[aria-current="page"]')?.lastChild?.textContent).toBe("Governança");
    expect(screen().getByRole("heading", { level: 2, name: "Guardrails e governança" })).toBeTruthy();
    expect(
      within(strip())
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual([
      "Visão geral",
      "Regras",
      "Aprovações",
      "Acesso e limites",
      "Dados",
      "Inventário",
      "Revisões",
      "Incidentes",
      "Atividade",
      "Auditoria",
    ]);
  });
});

describe("Data Foundation (docs/adr/doug-0152-data-foundation.md)", () => {
  test("the 15 protocols in order, each with its status, and the catalog with nothing to catalog yet", async () => {
    await go("settings/governance");
    await openTab("Dados");
    expect(screen().getByRole("heading", { name: "Data Foundation: os 15 protocolos" })).toBeTruthy();
    const names = [...document.querySelectorAll(".gov-protocols .gov-list__name")].map((n) => n.textContent);
    expect(names).toHaveLength(15);
    expect(names[0]).toBe("Catálogo de dados");
    expect(names[14]).toBe("Governança de agentes e modelos");
    expect(screen().getByRole("heading", { name: "Catálogo de dados" })).toBeTruthy();
    expect(
      screen().getByText("Ainda não há apps conectados nem bancos de dados. Conecte um e catalogue aqui."),
    ).toBeTruthy();
  });
});

describe("the tabs", () => {
  test("each opens its own cards", async () => {
    await go("settings/governance");
    expect(screen().getByRole("heading", { name: "Botão de parada" })).toBeTruthy();
    await openTab("Regras");
    expect(screen().getByRole("heading", { name: "Dados sensíveis" })).toBeTruthy();
    expect(screen().getByRole("heading", { name: "Sempre pedir aprovação" })).toBeTruthy();
    await openTab("Aprovações");
    expect(screen().getByRole("heading", { name: "Regras de “Aprovar sempre”" })).toBeTruthy();
    await openTab("Acesso e limites");
    expect(screen().getByRole("heading", { name: "Isolamento" })).toBeTruthy();
    await openTab("Atividade");
    expect(screen().queryByRole("heading", { name: "Botão de parada" })).toBeNull();
    await openTab("Visão geral");
    expect(screen().getByRole("heading", { name: "Botão de parada" })).toBeTruthy();
  });

  // docs/adr/doug-0152-auditable-ai-governance.md, part 3: the fake API's chain is whole over 42 rows.
  const VERIFIED = "Verificada: nenhuma mudança em 42 linhas.";
  test("Auditoria: the pack for a period, the trail verified, and the controls by support", async () => {
    await go("settings/governance?tab=evidence");
    expect(screen().getByRole("heading", { name: "Evidências para auditoria" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Gerar pacote" })).toBeTruthy();
    expect(screen().getByText(VERIFIED)).toBeTruthy();
    expect(screen().getByRole("region", { name: "O produto evidencia" })).toBeTruthy();
    expect(screen().getByRole("region", { name: "Da organização" })).toBeTruthy();
    expect(screen().getByText("Organização: Align the AI policy with the other policies.")).toBeTruthy();
  });

  test("a reader of governance who can't read the history doesn't see Auditoria", async () => {
    const state = withChatPrefs(seedState(), {});
    meWithRole(state, ["configure"]);
    await go("settings/governance", state);
    const tabs = within(strip())
      .getAllByRole("tab")
      .map((t) => t.textContent);
    expect(tabs).not.toContain("Auditoria");
  });

  test("?tab= opens the tab it names", async () => {
    await go("settings/governance?tab=policies");
    expect(within(strip()).getByRole("tab", { name: "Regras", selected: true })).toBeTruthy();
  });
});

describe("the kill switch", () => {
  test("pausing asks first, saves the reason and what runs now, and resuming needs no question", async () => {
    const state = withChatPrefs(seedState(), {});
    state.canceledRuns = 2;
    await go("settings/governance", state);
    const toggle = screen().getByRole("switch", { name: "Pausar o trabalho autônomo" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await click(toggle);

    const dialog = screen().getByRole("dialog", { name: "Pausar o trabalho autônomo?" });
    expect(state.guardrails?.pause.autonomy ?? false).toBe(false);
    await type(within(dialog).getByRole("textbox", { name: "Motivo" }), "Auditoria do cliente");
    await click(within(dialog).getByRole("checkbox", { name: /Parar também o que está rodando agora/ }));
    await click(within(dialog).getByRole("button", { name: "Pausar" }));

    expect(state.guardrails?.pause.autonomy).toBe(true);
    expect(state.guardrails?.pause.reason).toBe("Auditoria do cliente");
    const call = state.calls.find((c) => c.method === "orgs.setWorkspacePause");
    expect(call?.args[1]).toEqual({ autonomy: true, reason: "Auditoria do cliente", cancelRunning: true });
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(screen().getByRole("switch", { name: "Pausar o trabalho autônomo" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen().getByText("Trabalhos parados agora: 2")).toBeTruthy();
    expect(screen().getByText("A pausa do próprio workspace está ligada.")).toBeTruthy();

    await click(screen().getByRole("switch", { name: "Pausar o trabalho autônomo" }));
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(state.guardrails?.pause.autonomy).toBe(false);
    expect(screen().getByRole("switch", { name: "Pausar o trabalho autônomo" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  test("an agent paused alone shows with its Retomar", async () => {
    const state = withChatPrefs(seedState(), {});
    state.guardrails = defaultGuardrails();
    state.guardrails.pause.agentIds = [ADA_ID];
    await go("settings/governance", state);
    const list = screen().getByRole("list", { name: "Agentes pausados" });
    expect(list.textContent).toContain("Ada");
    await click(within(list).getByRole("button", { name: "Retomar" }));
    expect(state.guardrails.pause.agentIds).toEqual([]);
    expect(screen().queryByRole("list", { name: "Agentes pausados" })).toBeNull();
  });
});

describe("the policies", () => {
  test("the DLP tester reads the settings on screen, unsaved, and shows masked samples and the redacted text", async () => {
    const state = withChatPrefs(seedState(), {});
    state.guardrails = defaultGuardrails();
    state.guardrails.dlp.mode = "block";
    state.guardrails.dlp.detectors.email = true;
    await go("settings/governance?tab=policies", state);

    await type(screen().getByRole("textbox", { name: "Termos próprios" }), "Projeto Fênix");
    const box = screen().getByRole("textbox", { name: "Cole um texto aqui" });
    await type(box, "Mande para ana@acme.com sobre o Projeto Fênix");
    await click(screen().getByRole("button", { name: "Verificar" }));

    const call = state.calls.find((c) => c.method === "orgs.testDlp");
    expect((call?.args[1] as { dlp?: { customTerms?: string[] } } | undefined)?.dlp?.customTerms).toEqual([
      "Projeto Fênix",
    ]);
    // Tried, never saved.
    expect(state.guardrails.dlp.customTerms).toEqual([]);
    const result = document.querySelector(".gov-result") as HTMLElement;
    expect(result.textContent).toContain("Endereços de e-mail: 1");
    expect(result.textContent).toContain("an***");
    expect(result.querySelector(".gov-result__redacted")?.textContent).toBe("Mande para [EMAIL] sobre o [TERM]");

    await type(box, "nada aqui");
    await click(screen().getByRole("button", { name: "Verificar" }));
    expect(screen().getByText("Nada encontrado.")).toBeTruthy();
  });

  test("edits wait in the save bar, Salvar sends them and Descartar puts them back", async () => {
    const state = withChatPrefs(seedState(), {});
    await go("settings/governance?tab=policies", state);
    expect(screen().queryByRole("region", { name: "Mudanças não salvas" })).toBeNull();

    await click(screen().getByRole("checkbox", { name: /^Apagar/ }));
    await type(screen().getByRole("textbox", { name: "Ferramentas específicas" }), "deploy_prod\ndeploy_prod\nmerge");
    const bar = screen().getByRole("region", { name: "Mudanças não salvas" });
    await click(within(bar).getByRole("button", { name: "Salvar" }));

    expect(state.guardrails?.requireApproval.categories).toEqual(["delete"]);
    expect(state.guardrails?.requireApproval.tools).toEqual(["deploy_prod", "merge"]);
    expect(screen().queryByRole("region", { name: "Mudanças não salvas" })).toBeNull();

    await click(screen().getByRole("checkbox", { name: /^Apagar/ }));
    await click(
      within(screen().getByRole("region", { name: "Mudanças não salvas" })).getByRole("button", {
        name: "Descartar mudanças",
      }),
    );
    expect(
      screen()
        .getByRole("checkbox", { name: /^Apagar/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(state.guardrails?.requireApproval.categories).toEqual(["delete"]);
  });

  test("checking Rodar código reveals the granular codeExecScope selector and saves host_and_risky", async () => {
    const state = withChatPrefs(seedState(), {});
    await go("settings/governance?tab=policies", state);
    expect(screen().queryByLabelText("O que pede aprovação")).toBeNull();

    await click(screen().getByRole("checkbox", { name: /^Rodar código/ }));
    const scope = screen().getByLabelText("O que pede aprovação");
    expect(scope).toBeTruthy();
    await click(scope);
    await click(screen().getByRole("option", { name: /Apenas comandos no sistema, produção ou destrutivos/ }));

    const bar = screen().getByRole("region", { name: "Mudanças não salvas" });
    await click(within(bar).getByRole("button", { name: "Salvar" }));

    expect(state.guardrails?.requireApproval.categories).toEqual(["code_exec"]);
    expect(state.guardrails?.requireApproval.codeExecScope).toBe("host_and_risky");
  });
});

describe("the approvals", () => {
  const rule = (id: string, tool: string, toolLabel: string): ApprovalRule => ({
    id,
    connectionId: "conn-composio",
    server: "Composio",
    tool,
    toolLabel,
    action: "",
    createdByUserId: null,
    createdAt: new Date().toISOString(),
  });

  test("every rule of the workspace in one list, and Revogar asks before taking it back", async () => {
    const state = withChatPrefs(seedState(), {});
    state.approvalRules = { [ADA_ID]: [rule("rule-1", "close_ticket", "Fechar chamado")] };
    await go("settings/governance?tab=approvals", state);

    const list = screen().getByRole("list", { name: "Regras de “Aprovar sempre”" });
    expect(list.textContent).toContain("Ada");
    expect(list.textContent).toContain("Composio");
    expect(list.textContent).toContain("Fechar chamado");

    await click(within(list).getByRole("button", { name: "Revogar" }));
    const dialog = screen().getByRole("dialog", { name: "Revogar esta regra?" });
    expect(dialog.textContent).toContain("Ada volta a perguntar antes de Fechar chamado.");
    await click(within(dialog).getByRole("button", { name: "Revogar" }));

    expect(state.approvalRules[ADA_ID]).toEqual([]);
    expect(state.calls.some((c) => c.method === "orgs.removeOrgApprovalRule" && c.args[1] === "rule-1")).toBe(true);
    expect(screen().getByText("Nenhuma regra de “Aprovar sempre”.")).toBeTruthy();
  });

  test("each agent's level, whether it is its own, and its pause", async () => {
    await go("settings/governance?tab=approvals");
    const list = screen().getByRole("list", { name: "Agentes" });
    const ada = list.querySelector(`[data-agent="${ADA_ID}"]`) as HTMLElement;
    expect(ada.textContent).toContain("Só o arriscado");
    expect(within(ada).getByRole("button", { name: "Pausar" })).toBeTruthy();
  });
});
