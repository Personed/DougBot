import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Agent, DougTeamTemplate, DougTemplateMember, MarketplaceOperationView } from "@talos/client";
import { ApiError } from "@talos/client";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { tagsOf } from "@/components/marketplace/PublishMarketplaceDialog";
import { marketplaceWords } from "@/components/marketplace/words";
import {
  ADA_ID,
  ATLAS_ID,
  createFakeApi,
  type FakeState,
  fakeMarketplaceOf,
  ORG_ID,
  seedState,
  withChatPrefs,
} from "./fake-api";
import type { FakeMarketplace } from "./fakes/marketplace";
import { renderApp, screen, settle } from "./render";

/** The Marketplace of bots and skills (docs/adr/doug-0114-marketplace-bots-skills.md). */

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

async function open({
  path = "",
  state = seedState(),
  set,
}: {
  path?: string;
  state?: FakeState;
  set?: (fake: FakeMarketplace) => void;
} = {}) {
  const api = createFakeApi(state);
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  set?.(fake);
  const app = await renderApp(`/org/${ORG_ID}/marketplace${path}`, { api });
  await settle(8);
  return { ...app, api, state, fake };
}

const card = (name: string) => screen().getByRole("article", { name });
const noCard = (name: string) => expect(screen().queryByRole("article", { name })).toBeNull();
const dialog = () => screen().getByRole("dialog");
const press = async (root: ReturnType<typeof within>, name: string | RegExp, role = "button") => {
  fireEvent.click(root.getByRole(role, { name }));
  await settle(8);
};
const inCard = (name: string) => within(card(name));
const inDialog = () => within(dialog());
const type = async (root: ReturnType<typeof within>, label: string, value: string) => {
  fireEvent.change(root.getByLabelText(label), { target: { value } });
  await settle(4);
};
const calls = (state: FakeState, method: string) => state.calls.filter((c) => c.method === method).map((c) => c.args);
const openTab = async (name: RegExp) => {
  const tab = inDialog().getByRole("tab", { name });
  fireEvent.mouseDown(tab, { button: 0 });
  await settle(4);
};
/** Picks an option of the publish dialog's searchable list. */
const choose = async (label: string, option: string | RegExp) => {
  fireEvent.click(inDialog().getByLabelText(label));
  await settle(4);
  const found = screen().getByRole("option", { name: option });
  fireEvent.mouseDown(found);
  fireEvent.click(found);
  await settle(4);
};
/** Every plain string of the words, what a function says included. */
const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : typeof value === "function"
      ? [value("X", 2, 3) as string]
      : value && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];

describe("words", () => {
  test("Portuguese for pt, English for any other, with no semicolon or em dash", () => {
    expect(marketplaceWords("pt-BR").importBot).toBe("Importar bot");
    expect(marketplaceWords("de").importBot).toBe("Import bot");
    for (const lang of ["pt-BR", "en"])
      for (const text of strings(marketplaceWords(lang))) expect(text).not.toMatch(/[;—]/);
  });

  test("tags come trimmed, once each and at most ten", () => {
    expect(tagsOf(" vendas, e-mails,, vendas ")).toEqual(["vendas", "e-mails"]);
    expect(tagsOf(Array.from({ length: 14 }, (_, i) => `t${i}`).join(","))).toHaveLength(10);
    expect(tagsOf("x".repeat(50))[0]).toHaveLength(32);
  });
});

const PILOT: MarketplaceOperationView = {
  id: "builtin-operation-piloto-automatico",
  slug: "piloto-automatico",
  name: "Piloto Automático",
  summary: "Um time que toca o projeto sozinho.",
  description: "Planeja, publica, mede e cuida do caixa.",
  category: "operations",
  tags: ["operação"],
  authorName: "TALOS",
  connectors: ["instagram"],
  members: [
    {
      key: "gerente",
      title: "Gerente",
      lead: true,
      role: "Gerente de operação",
      summary: "Coordena o time.",
      appearance: null,
      skills: [{ slug: "coordenacao-de-time", name: "Coordenação de time" }],
      routines: [{ name: "Resumo do dia", cron: "0 8 * * 1-5", rule: null }],
    },
    {
      key: "social",
      title: "Social",
      lead: false,
      role: "Social media",
      summary: "Publica nas redes.",
      appearance: null,
      skills: [],
      routines: [],
    },
  ],
};

describe("operations", () => {
  test("an operation is installed for a named project, its handles shown before", async () => {
    const { state } = await open({
      path: "?tab=operations",
      set: (f) => {
        f.operations = [PILOT];
      },
    });
    noCard("Maia");
    await press(inCard("Piloto Automático"), "Instalar Piloto Automático");
    const install = inDialog().getByRole("button", { name: "Instalar" }) as HTMLButtonElement;
    expect(install.disabled).toBe(true);
    await type(inDialog(), "Nome do projeto", "Pokémon Survivors");
    expect(inDialog().getByText("@pokemon-survivors-gerente")).toBeTruthy();
    await press(inDialog(), "Instalar");
    expect(calls(state, "marketplace.installOperation")[0]?.[2]).toMatchObject({
      project: "Pokémon Survivors",
      startNow: false,
    });
    expect(screen().queryByRole("dialog")).toBeNull();
  });
});

describe("the page", () => {
  test("shows bots and skills, and the tabs show one of the two, in the address", async () => {
    const { router } = await open();
    expect(screen().getByRole("heading", { name: "Marketplace" })).toBeTruthy();
    card("Maia");
    card("Calendário editorial");
    await press(screen(), "Bots", "radio");
    card("Maia");
    noCard("Calendário editorial");
    expect(router.state.location.search).toEqual({ tab: "bots" });
    await press(screen(), "Skills", "radio");
    noCard("Maia");
    card("Calendário editorial");
    await press(screen(), "Todos", "radio");
    card("Maia");
    expect(router.state.location.search).toEqual({});
  });

  test("search ignores accents and case, and an empty search offers to clear", async () => {
    await open();
    await type(screen(), "Buscar times, bots e skills", "CALENDARIO");
    card("Calendário editorial");
    // The bot that brings the skill is found by it.
    card("Maia");
    noCard("Vitor");
    await type(screen(), "Buscar times, bots e skills", "zzzz");
    expect(screen().getByText("Nada encontrado")).toBeTruthy();
    await press(screen(), "Limpar filtros");
    card("Vitor");
  });

  test("a category narrows both lists, only the ones that hold something are offered", async () => {
    const { router } = await open();
    expect(screen().queryByRole("button", { name: "Jurídico" })).toBeNull();
    await press(screen(), "Vendas");
    card("Vitor");
    card("Prospecção outbound");
    noCard("Maia");
    expect(router.state.location.search).toEqual({ category: "sales" });
    await press(screen(), "Vendas");
    card("Maia");
  });

  test("the address opens on its tab and category, and one it doesn't know opens everything", async () => {
    await open({ path: "?tab=skills&category=support" });
    card("Atendimento com empatia");
    noCard("Bia");
    noCard("Calendário editorial");
    cleanup();
    await open({ path: "?tab=nope" });
    card("Maia");
  });

  test("a failed read says so and tries again", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const { catalog } = api.marketplace;
    api.marketplace.catalog = async () => {
      throw new ApiError(500, "internal", "boom");
    };
    await renderApp(`/org/${ORG_ID}/marketplace`, { api });
    await settle(8);
    api.marketplace.catalog = catalog;
    await press(screen(), "Tentar de novo");
    card("Maia");
  });

  test("the sidebar leads here, unless the workspace hid it", async () => {
    const pinned = withChatPrefs(seedState(), {});
    pinned.sidebarView = { agentSort: "recent", showAllAgents: false, pins: null, rail: ["marketplace"] };
    await open({ state: pinned });
    expect(document.querySelector(`.lab-rail a[href="/org/${ORG_ID}/marketplace"]`)).toBeTruthy();
    cleanup();
    const state = withChatPrefs(seedState(), {});
    const org = state.me?.organizations[0];
    if (org) org.hiddenTools = ["marketplace"];
    state.sidebarView = pinned.sidebarView;
    await open({ state });
    expect(document.querySelector(`.lab-rail a[href="/org/${ORG_ID}/marketplace"]`)).toBeNull();
  });
});

describe("importing a bot", () => {
  test("one click imports it, says what came and turns the card into the bot's link", async () => {
    const { state, router } = await open();
    await press(inCard("Maia"), "Importar bot Maia");
    expect(calls(state, "marketplace.importBot")).toEqual([[ORG_ID, "builtin-bot-maia", { locale: "pt-BR" }]]);
    const toast = document.querySelector(".ac-toast--success") as HTMLElement;
    expect(toast.textContent).toContain("importado com 2 skills e 2 conhecimentos");
    const made = state.agents.find((a) => a.handle === "maia") as Agent;
    expect(made.name).toBe("Maia");
    expect(inCard("Maia").getByText("Importado")).toBeTruthy();
    const link = inCard("Maia").getByRole("link", { name: "Abrir bot Maia" });
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/dm/agent/${made.id}`);
    await press(within(toast), "Abrir conversa");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${made.id}`);
  });

  test("while one comes, no second click makes a second bot", async () => {
    let go = () => {};
    const { state, fake } = await open();
    fake.hold = new Promise<void>((r) => {
      go = r;
    });
    fireEvent.click(inCard("Maia").getByRole("button", { name: "Importar bot Maia" }));
    await settle(2);
    expect(inCard("Maia").getByRole("button", { name: "Importar bot Maia" }).getAttribute("aria-busy")).toBe("true");
    fireEvent.click(inCard("Maia").getByRole("button", { name: "Importar bot Maia" }));
    fireEvent.click(inCard("Vitor").getByRole("button", { name: "Importar bot Vitor" }));
    go();
    await settle(10);
    expect(calls(state, "marketplace.importBot")).toHaveLength(1);
  });

  test("a taken handle comes back with another, and the toast says it", async () => {
    const state = seedState();
    state.agents.push({ ...(state.agents[0] as Agent), id: crypto.randomUUID(), name: "Outra", handle: "maia" });
    await open({ state });
    await press(inCard("Maia"), "Importar bot Maia");
    expect(document.querySelector(".ac-toast--success")?.textContent).toContain("@maia-2");
  });

  test("a refusal is said once, in the person's words", async () => {
    const { fake } = await open();
    fake.failNext = new ApiError(400, "marketplace.contains_secret", "secret");
    await press(inCard("Maia"), "Importar bot Maia");
    const errors = document.querySelectorAll(".ac-toast--error");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.textContent).toContain("senha ou chave");
    expect(inCard("Maia").getByRole("button", { name: "Importar bot Maia" })).toBeTruthy();
  });

  test("the details show instructions, knowledge and skills, and import what the person chose", async () => {
    const { state } = await open();
    await press(inCard("Maia"), "Ver detalhes de Maia");
    expect(inDialog().getByText(/Confirme o público/)).toBeTruthy();
    await openTab(/Conhecimento/);
    expect(inDialog().getByText("Regra")).toBeTruthy();
    expect(inDialog().getByText("Fixado")).toBeTruthy();
    expect(inDialog().getByText("Cada peça leva a uma ação só.")).toBeTruthy();
    await openTab(/Skills/);
    await press(inDialog(), /Calendário editorial/);
    expect(inDialog().getAllByText("Entregue com exemplos.").length).toBeGreaterThan(0);
    await type(inDialog(), "Nome", "Maia Dois");
    await type(inDialog(), "Identificador", "@maia-dois");
    await press(inDialog(), "Importar conhecimento", "checkbox");
    await press(inDialog(), "Importar bot completo");
    expect(calls(state, "marketplace.importBot")).toEqual([
      [
        ORG_ID,
        "builtin-bot-maia",
        { name: "Maia Dois", handle: "maia-dois", includeSkills: true, includeKnowledge: false, locale: "pt-BR" },
      ],
    ]);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(state.agents.some((a) => a.handle === "maia-dois")).toBe(true);
  });

  test("a failed full import keeps the dialog and says why", async () => {
    const { fake } = await open();
    await press(inCard("Maia"), "Ver detalhes de Maia");
    fake.failNext = new ApiError(400, "marketplace.contains_secret", "secret");
    await press(inDialog(), "Importar bot completo");
    expect(inDialog().getByRole("alert").textContent).toContain("senha ou chave");
  });
});

describe("sending a skill", () => {
  const start = async (options: Parameters<typeof open>[0] = {}) => {
    const app = await open({ path: "?tab=skills", ...options });
    await press(inCard("Calendário editorial"), /Enviar para/);
    return app;
  };

  test("goes to the bots picked, found by search", async () => {
    const { state } = await start();
    await type(inDialog(), "Buscar bots", "ops");
    expect(inDialog().queryByRole("checkbox", { name: "Ada" })).toBeNull();
    await press(inDialog(), "Atlas", "checkbox");
    await press(inDialog(), "Enviar para 1 bot");
    expect(calls(state, "marketplace.importSkill")).toEqual([
      [ORG_ID, "builtin-skill-calendario-editorial", { agentIds: [ATLAS_ID], locale: "pt-BR" }],
    ]);
    expect(screen().queryByRole("dialog")).toBeNull();
    expect(inCard("Calendário editorial").getByText("Em 1 bot")).toBeTruthy();
    // Opened again, Atlas has it: checked, off limits and out of the count.
    await press(inCard("Calendário editorial"), /Enviar para mais/);
    expect(inDialog().getByText("Já possui")).toBeTruthy();
    expect((inDialog().getByRole("checkbox", { name: "Atlas" }) as HTMLButtonElement).disabled).toBe(true);
    expect((inDialog().getByRole("button", { name: "Salvar" }) as HTMLButtonElement).disabled).toBe(true);
    await press(inDialog(), "Selecionar todos");
    await press(inDialog(), "Enviar para 1 bot");
    expect(calls(state, "marketplace.importSkill")[1]?.[2]).toEqual({ agentIds: [ADA_ID], locale: "pt-BR" });
  });

  test("the row's words pick the bot too, once", async () => {
    await start();
    fireEvent.click(inDialog().getByText("Ada"));
    await settle(2);
    expect(inDialog().getByRole("checkbox", { name: "Ada" }).getAttribute("aria-checked")).toBe("true");
    expect(inDialog().getByText("1 selecionado")).toBeTruthy();
  });

  test("all at once, none at once, and with none only the library gets it", async () => {
    const { state } = await start();
    await press(inDialog(), "Selecionar todos");
    expect(inDialog().getByRole("button", { name: "Enviar para 2 bots" })).toBeTruthy();
    await press(inDialog(), "Limpar seleção");
    await press(inDialog(), "Importar na biblioteca");
    expect(calls(state, "marketplace.importSkill")).toEqual([
      [ORG_ID, "builtin-skill-calendario-editorial", { agentIds: [], locale: "pt-BR" }],
    ]);
    expect(inCard("Calendário editorial").getByText("Na biblioteca")).toBeTruthy();
  });

  test("with a search, selecting takes the ones found and keeps the ones picked before", async () => {
    const { state } = await start();
    await press(inDialog(), "Atlas", "checkbox");
    await type(inDialog(), "Buscar bots", "ada");
    await press(inDialog(), "Selecionar encontrados");
    await press(inDialog(), "Enviar para 2 bots");
    const sent = calls(state, "marketplace.importSkill")[0]?.[2] as { agentIds: string[] } | undefined;
    expect(sent?.agentIds.toSorted()).toEqual([ADA_ID, ATLAS_ID].toSorted());
  });

  test("an admin turns it on for new agents, and leaving the switch untouched keeps an existing default", async () => {
    const { state } = await start();
    await press(inDialog(), "Ativar para novos agentes", "switch");
    await press(inDialog(), "Importar na biblioteca");
    expect(calls(state, "marketplace.importSkill")[0]?.[2]).toEqual({
      agentIds: [],
      defaultForNewAgents: true,
      locale: "pt-BR",
    });

    // Re-open: switch reflects `defaultForNewAgents: true`, and sending to a bot without touching it omits `defaultForNewAgents`.
    await press(inCard("Calendário editorial"), /Enviar para/);
    expect(inDialog().getByRole("switch", { name: "Ativar para novos agentes" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await press(inDialog(), "Atlas", "checkbox");
    await press(inDialog(), "Enviar para 1 bot");
    expect(calls(state, "marketplace.importSkill")[1]?.[2]).toEqual({
      agentIds: [ATLAS_ID],
      locale: "pt-BR",
    });
  });

  test("with no bots it still goes to the library", async () => {
    await start({ state: seedState({ agents: [] }) });
    expect(inDialog().getByText("Você ainda não tem bots para receber.")).toBeTruthy();
    expect(inDialog().getByRole("button", { name: "Importar na biblioteca" })).toBeTruthy();
  });

  test("the details show its text, lead to a bot that brings it and to the bots to pick", async () => {
    await open();
    await press(inCard("Calendário editorial"), "Ver detalhes de Calendário editorial");
    expect(inDialog().getByText("Entregue com exemplos.")).toBeTruthy();
    await press(inDialog(), "Escolher bots e enviar");
    expect(screen().getByRole("dialog", { name: "Enviar Calendário editorial" })).toBeTruthy();
    await press(inDialog(), "Cancelar");
    await press(inCard("Calendário editorial"), "Ver detalhes de Calendário editorial");
    await press(inDialog(), "Maia");
    expect(inDialog().getByRole("button", { name: "Importar bot completo" })).toBeTruthy();
  });
});

describe("publishing", () => {
  test("a bot becomes a listing, and deleting it asks first and sends the bare uuid", async () => {
    const { state, fake } = await open();
    await press(screen(), "Publicar");
    await choose("Bot", /Ada/);
    expect((inDialog().getByLabelText("Nome") as HTMLInputElement).value).toBe("Ada");
    await type(inDialog(), "Nome", "Ada Pública");
    await type(inDialog(), "Tags", "código, revisão");
    await press(inDialog(), "Este servidor", "radio");
    await press(inDialog(), "Publicar");
    expect(calls(state, "marketplace.publishBot")).toEqual([
      [
        ORG_ID,
        {
          agentId: ADA_ID,
          name: "Ada Pública",
          summary: "Dev",
          description: "",
          category: "productivity",
          tags: ["código", "revisão"],
          visibility: "public",
          authorName: "Walter",
        },
      ],
    ]);
    expect(inCard("Ada Pública").getByText("Comunidade")).toBeTruthy();
    await press(screen(), "Publicados");
    noCard("Maia");
    await press(inCard("Ada Pública"), "Ver detalhes de Ada Pública");
    await press(inDialog(), "Excluir publicação");
    expect(calls(state, "marketplace.deleteListing")).toEqual([]);
    const uuid = fake.bots.find((b) => b.name === "Ada Pública")?.id.replace("listing-", "");
    const ask = screen().getByRole("dialog", { name: "Excluir esta publicação?" });
    await press(within(ask), "Excluir");
    expect(calls(state, "marketplace.deleteListing")).toEqual([[ORG_ID, uuid]]);
    expect(screen().queryByRole("dialog")).toBeNull();
    noCard("Ada Pública");
    // The last listing took its filter with it.
    card("Maia");
  });

  test("to every TALOS server in one step, signed with the name the person chose", async () => {
    const state = seedState();
    state.instance = { ...state.instance, marketplaceFeed: true };
    const { fake } = await open({ state });
    await press(screen(), "Publicar");
    await choose("Bot", /Ada/);
    expect((inDialog().getByLabelText("Assinado por") as HTMLInputElement).value).toBe("Walter");
    await type(inDialog(), "Assinado por", "Walter B.");
    await press(inDialog(), "Todos os servidores", "radio");
    expect(inDialog().getByText(/aparece para todo mundo, em todos os servidores, assinado "Walter B\."/)).toBeTruthy();
    await press(inDialog(), "Publicar");
    const [[, input]] = calls(state, "marketplace.publishBot") as [
      [string, { visibility: string; authorName: string }],
    ];
    expect(input).toMatchObject({ visibility: "public", authorName: "Walter B." });
    const uuid = fake.bots.find((b) => b.name === "Ada")?.id.replace("listing-", "");
    expect(calls(state, "marketplace.sendToFeed")).toEqual([[ORG_ID, uuid]]);
  });

  test("a server that reads no shared Marketplace doesn't offer every server", async () => {
    const state = seedState();
    state.instance = { ...state.instance, marketplaceFeed: false };
    await open({ state });
    await press(screen(), "Publicar");
    await choose("Bot", /Ada/);
    expect(inDialog().queryByRole("radio", { name: "Todos os servidores" })).toBeNull();
  });

  test("a team skill becomes a listing, and can be deleted", async () => {
    const { state } = await open();
    await press(screen(), "Publicar");
    await openTab(/Publicar skill/);
    await choose("Skill", "Atendimento");
    await press(inDialog(), "Publicar");
    const [args] = calls(state, "marketplace.publishSkill");
    expect(args?.[1]).toMatchObject({ name: "Atendimento", visibility: "org", category: "productivity" });
    expect(inCard("Atendimento").getByText("Workspace")).toBeTruthy();
    await press(inCard("Atendimento"), "Ver detalhes de Atendimento");
    await press(inDialog(), "Excluir publicação");
    await press(within(screen().getByRole("dialog", { name: "Excluir esta publicação?" })), "Excluir");
    expect(calls(state, "marketplace.deleteListing")).toHaveLength(1);
    noCard("Atendimento");
  });

  test("the Doug, the Doug team's bots and hidden-detail bots aren't offered, while shared bots without manage_agents are, and the preview shows what goes out", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    state.agents.push(
      { ...(state.agents[0] as Agent), id: crypto.randomUUID(), name: "Doug", handle: "doug", builtin: "right_hand" },
      { ...(state.agents[0] as Agent), id: crypto.randomUUID(), name: "Casa", handle: "casa", houseInstructions: true },
      {
        ...(state.agents[0] as Agent),
        id: crypto.randomUUID(),
        name: "Privado",
        handle: "privado",
        ownerUserId: "u-other-owner",
        audience: { mode: "owner", userIds: [] },
        seesDetails: false,
      },
      {
        ...(state.agents[0] as Agent),
        id: crypto.randomUUID(),
        name: "Compartilhado",
        handle: "compartilhado",
        canManage: false,
        seesDetails: true,
      },
    );
    const { api } = await open({
      state,
      set: (fake) => {
        fake.botPreviews = {
          [ADA_ID]: {
            knowledge: [{ kind: "lesson", title: "Checklist", content: "Sempre rodar os testes." }],
            skills: [
              {
                slug: "revisao-de-pr",
                name: "revisao-de-pr",
                description: "Revisa PRs",
                body: "# PR checklist body",
              },
            ],
            skippedPrivateMemories: 2,
            skippedSecretItems: 0,
            skippedSkills: 1,
          },
        };
      },
    });
    await press(screen(), "Publicar");
    fireEvent.click(inDialog().getByLabelText("Bot"));
    await settle(4);
    expect(screen().getByRole("option", { name: /Ada/ })).toBeTruthy();
    expect(screen().getByRole("option", { name: /Compartilhado/ })).toBeTruthy();
    expect(screen().queryByRole("option", { name: /Doug|Casa|Privado/ })).toBeNull();
    const adaOpt = screen().getByRole("option", { name: /Ada/ });
    fireEvent.mouseDown(adaOpt);
    fireEvent.click(adaOpt);
    await settle(6);
    expect(inDialog().getByText("O que vai ser publicado")).toBeTruthy();
    expect(inDialog().getByText("Checklist: Sempre rodar os testes.")).toBeTruthy();
    expect(inDialog().getByText("revisao-de-pr")).toBeTruthy();
    expect(inDialog().getByText("PR checklist body")).toBeTruthy();
    expect(inDialog().getByText(/Ficaram de fora automaticamente/)).toBeTruthy();
    expect((inDialog().getByRole("button", { name: "Publicar" }) as HTMLButtonElement).disabled).toBe(false);

    // When preview fails to load, the error shows and Publish stays blocked.
    api.marketplace.previewBotPublish = async () => {
      throw new ApiError(500, "internal", "boom");
    };
    await choose("Bot", /Atlas/);
    await settle(6);
    expect(inDialog().getByRole("alert")).toBeTruthy();
    expect((inDialog().getByRole("button", { name: "Publicar" }) as HTMLButtonElement).disabled).toBe(true);
  });

  test("a secret in the text is said in the dialog, nothing is published", async () => {
    const { fake } = await open();
    await press(screen(), "Publicar");
    await choose("Bot", /Ada/);
    fake.failNext = new ApiError(400, "marketplace.contains_secret", "secret");
    await press(inDialog(), "Publicar");
    expect(inDialog().getByRole("alert").textContent).toContain("senha ou chave");
    expect(document.querySelectorAll(".ac-toast--error")).toHaveLength(0);
  });

  test("from Bot Settings as any member, publishes a bot as a public template and hides protected/hidden workspaces", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) Object.assign(ada, { canManage: false, canEdit: false, seesDetails: true });
    const api = createFakeApi(state);
    const { router } = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, { api });
    await settle(8);
    expect(screen().getByText("Template do Marketplace")).toBeTruthy();
    await press(screen(), "Publicar no Marketplace");
    await settle(4);
    // Locked source: neither kind tabs nor Bot search selector appear, while live preview is ready.
    expect(inDialog().queryByRole("tab", { name: /Publicar skill/ })).toBeNull();
    expect(inDialog().getByText("O que vai ser publicado")).toBeTruthy();
    await press(inDialog(), "Este servidor", "radio");
    await press(inDialog(), "Publicar");
    expect(calls(state, "marketplace.publishBot")).toEqual([
      [
        ORG_ID,
        {
          agentId: ADA_ID,
          name: "Ada",
          summary: "Dev",
          description: "",
          category: "productivity",
          tags: [],
          visibility: "public",
          authorName: "Walter",
        },
      ],
    ]);
    const toast = document.querySelector(".ac-toast--success") as HTMLElement;
    await press(within(toast), "Abrir Marketplace");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/marketplace`);

    // Hidden when Marketplace is turned off in workspace settings or on house/right-hand agents.
    cleanup();
    const hiddenState = seedState();
    if (hiddenState.me?.organizations[0]) hiddenState.me.organizations[0].hiddenTools = ["marketplace"];
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, { api: createFakeApi(hiddenState) });
    await settle(8);
    expect(screen().queryByText("Template do Marketplace")).toBeNull();
  });

  test("from the profile's actions, a member who sees details can open the agent-only publish dialog", async () => {
    const state = withChatPrefs(seedState(), {});
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) Object.assign(ada, { canManage: false, seesDetails: true });
    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(8);
    expect(screen().queryByRole("button", { name: /Publicar no Marketplace/ })).toBeNull();
    const more = screen().getByRole("button", { name: "Mais ações" });
    fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
    await settle(4);
    await press(within(screen().getByRole("menu")), "Publicar no Marketplace", "menuitem");
    expect(inDialog().getByText("O que vai ser publicado")).toBeTruthy();
    expect(inDialog().queryByRole("tab", { name: /Publicar skill/ })).toBeNull();
  });

  test("from Agent Front menu and Skill details, any member can publish a team or personal skill as public template", async () => {
    const state = seedState();
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) Object.assign(ada, { canManage: false, seesDetails: true });
    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(8);
    const moreTrigger = screen().getAllByRole("button", { name: "Mais ações" })[0] as HTMLElement;
    fireEvent.pointerDown(moreTrigger, { button: 0, ctrlKey: false });
    await settle(4);
    await press(within(screen().getByRole("menu")), "Publicar no Marketplace", "menuitem");
    await press(inDialog(), "Este servidor", "radio");
    await press(inDialog(), "Publicar");
    expect(calls(state, "marketplace.publishBot")).toHaveLength(1);

    cleanup();
    const skillState = seedState();
    if (skillState.me?.organizations[0]) skillState.me.organizations[0].role = "member";
    const skillApi = createFakeApi(skillState);
    await renderApp(`/org/${ORG_ID}/settings/skills`, { api: skillApi });
    await settle(8);
    fireEvent.click(screen().getByRole("radio", { name: /Equipe/ }));
    await settle(4);
    await press(screen(), "Atendimento");
    const sheet = screen().getByRole("dialog", { name: "Atendimento" });
    await press(within(sheet), "Publicar no Marketplace");
    const publishDialog = () => within(screen().getByRole("dialog", { name: "Publicar no Marketplace" }));
    await press(publishDialog(), "Este servidor", "radio");
    await press(publishDialog(), "Publicar");
    expect(calls(skillState, "marketplace.publishSkill")).toHaveLength(1);
    expect(calls(skillState, "marketplace.publishSkill")[0]?.[1]).toMatchObject({
      name: "Atendimento",
      visibility: "public",
    });
  });
});

describe("permissions", () => {
  test("who may not create agents nor manage them reads, and sends a skill as their own", async () => {
    await open({
      set: (fake) => {
        fake.permissions = { canImportBots: false, canInstallTeamSkills: false, canPublish: false };
      },
    });
    expect(screen().queryByRole("button", { name: "Publicar" })).toBeNull();
    expect(screen().queryByRole("button", { name: /Importar bot/ })).toBeNull();
    await press(inCard("Maia"), "Ver detalhes de Maia");
    expect((inDialog().getByRole("button", { name: "Importar bot completo" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(inDialog().queryByLabelText("Nome")).toBeNull();
    fireEvent.click(inDialog().getAllByRole("button", { name: "Fechar" })[0] as HTMLElement);
    await settle(4);
    await press(inCard("Calendário editorial"), /Enviar para/);
    expect(inDialog().getByText(/skill pessoal/)).toBeTruthy();
    expect(inDialog().queryByRole("switch")).toBeNull();
  });
});

describe("worst-case data", () => {
  test("very long names, many tags and many bots still show whole and stay searchable", async () => {
    const long =
      "Assistente especializadíssima em relacionamento, atendimento e acompanhamento de clientes internacionais";
    const state = seedState();
    for (let i = 0; i < 60; i++)
      state.agents.push({
        ...(state.agents[0] as Agent),
        id: crypto.randomUUID(),
        name: `${i} ${long}`,
        handle: `bot-muito-longo-${i}`,
        role: long,
      });
    await open({
      state,
      set: (fake) => {
        const [bot] = fake.bots;
        const [skill] = fake.skills;
        if (bot) Object.assign(bot, { name: long, role: long, summary: `${long} `.repeat(6), source: "listing" });
        if (bot) bot.tags = Array.from({ length: 10 }, (_, i) => `etiqueta-comprida-${i}`);
        if (skill) Object.assign(skill, { name: long, description: `${long} `.repeat(6) });
      },
    });
    expect(screen().getAllByText(long).length).toBeGreaterThan(1);
    await press(within(screen().getAllByRole("article", { name: long })[1] as HTMLElement), /Enviar/);
    expect(inDialog().getAllByRole("checkbox")).toHaveLength(62);
    await type(inDialog(), "Buscar bots", "bot-muito-longo-59");
    expect(inDialog().getAllByRole("checkbox")).toHaveLength(1);
    await type(inDialog(), "Buscar bots", "zzzz");
    expect(inDialog().getByText("Nenhum bot encontrado.")).toBeTruthy();
    expect((inDialog().getByRole("button", { name: "Selecionar encontrados" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test("a bot with nothing inside says so", async () => {
    await open({
      set: (fake) => {
        const [bot] = fake.bots;
        if (bot) Object.assign(bot, { instructions: "", knowledge: [], skills: [], tags: [] });
      },
    });
    await press(inCard("Maia"), "Ver detalhes de Maia");
    expect(inDialog().getByText("Sem instruções.")).toBeTruthy();
    await openTab(/Conhecimento/);
    expect(inDialog().getByText("Este bot não traz conhecimento.")).toBeTruthy();
    await openTab(/Skills/);
    expect(inDialog().getByText("Este bot não traz skills.")).toBeTruthy();
  });
});

describe("provenance and safe 3-way updates", () => {
  test("agent settings and hero/profile show Marketplace origin, customized parts, auto-update toggle, and safe sync", async () => {
    const state = seedState();
    const ada = stAgentsFind(state, ADA_ID);
    ada.canEdit = true;
    ada.marketplace = {
      itemKey: "builtin-bot-maia",
      listingId: null,
      source: "builtin",
      sourceName: "Ops Mentor",
      authorName: "TALOS",
      visibility: "curated",
      installedVersion: 1,
      latestVersion: 2,
      status: "update_available",
      customizedParts: ["instructions"],
      pendingUpdateParts: ["description"],
      conflictingParts: ["instructions"],
      autoUpdate: true,
      installedAt: "2026-12-01T00:00:00.000Z",
      syncedAt: "2026-12-01T00:00:00.000Z",
      lastSync: null,
    };

    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, { api });
    await settle(8);

    expect(screen().getByText("Do Marketplace: Ops Mentor · v1")).toBeTruthy();
    expect(screen().getByText("v2 disponível")).toBeTruthy();
    expect(screen().getByText("Personalizações locais preservadas: instruções")).toBeTruthy();
    expect(screen().getByText("Pronto para atualizar sem sobrescrever edições: descrição")).toBeTruthy();
    expect(screen().getByText("Editado localmente (será mantido): instruções")).toBeTruthy();

    await press(screen(), "Atualizar partes não editadas automaticamente", "switch");
    expect(calls(state, "marketplace.setAgentAutoUpdate")).toEqual([[ORG_ID, ADA_ID, false]]);
    expect(ada.marketplace?.autoUpdate).toBe(false);

    await press(screen(), "Atualizar para v2");
    expect(calls(state, "marketplace.syncAgent")).toEqual([[ORG_ID, ADA_ID]]);
    expect(screen().getByText("Atualizado")).toBeTruthy();
    expect(screen().getByText("Do Marketplace: Ops Mentor · v2")).toBeTruthy();

    // Opening the agent profile shows the compact origin chip in the hero/header.
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(8);
    expect(screen().getByText("Ops Mentor · v2")).toBeTruthy();
  });

  test("skills list and sheet display Marketplace provenance and trigger safe sync and auto-update", async () => {
    const skillState = seedState();
    const skillApi = createFakeApi(skillState);
    const seedSkill = (await skillApi.skills.list(ORG_ID))[0];
    if (!seedSkill) throw new Error("Expected at least one seeded skill");
    const listing = await skillApi.marketplace.publishSkill(ORG_ID, {
      skillId: seedSkill.id,
      name: "Skill Versionada",
      summary: "Resumo v1",
      category: "engineering",
      visibility: "org",
    });
    const imported = await skillApi.marketplace.importSkill(ORG_ID, listing.itemId, { agentIds: [] });
    const importedSkillId = imported.skill.id;
    await skillApi.marketplace.publishVersion(ORG_ID, listing.id, { name: "Skill Versionada v2" });
    skillState.calls.length = 0;

    let originState = {
      itemKey: listing.itemId,
      listingId: listing.id,
      source: "listing" as const,
      sourceName: "Skill Versionada v2",
      authorName: "Walter",
      visibility: "org" as const,
      installedVersion: 1,
      latestVersion: 2,
      status: "update_available" as const,
      customizedParts: ["instructions"],
      pendingUpdateParts: ["description"],
      conflictingParts: ["instructions"],
      autoUpdate: true,
      installedAt: "2026-12-01T00:00:00.000Z",
      syncedAt: "2026-12-01T00:00:00.000Z",
      lastSync: null,
    };
    const origList = skillApi.skills.list;
    const origGet = skillApi.skills.get;
    const origSync = skillApi.marketplace.syncSkill;
    const origAuto = skillApi.marketplace.setSkillAutoUpdate;
    skillApi.skills.list = async (orgId) =>
      (await origList(orgId)).map((s) => (s.id === importedSkillId ? { ...s, marketplace: originState } : s));
    skillApi.skills.get = async (orgId, id) => {
      const detail = await origGet(orgId, id);
      return id === importedSkillId ? { ...detail, marketplace: originState } : detail;
    };
    skillApi.marketplace.setSkillAutoUpdate = async (orgId, skillId, autoUpdate) => {
      const res = await origAuto(orgId, skillId, autoUpdate);
      if (skillId === importedSkillId && res.marketplace) originState = res.marketplace as typeof originState;
      return res;
    };
    skillApi.marketplace.syncSkill = async (orgId, skillId) => {
      const res = await origSync(orgId, skillId);
      if (skillId === importedSkillId) originState = res.origin as typeof originState;
      return res;
    };

    await renderApp(`/org/${ORG_ID}/settings/skills`, { api: skillApi });
    await settle(8);
    fireEvent.click(screen().getByRole("radio", { name: /Equipe/ }));
    await settle(4);
    expect(screen().getByText("Skill Versionada v2 · v1 → v2")).toBeTruthy();

    await press(screen(), imported.skill.name);
    const sheet = () => within(screen().getByRole("dialog", { name: imported.skill.name }));
    expect(sheet().getByText("Do Marketplace: Skill Versionada v2 · v1")).toBeTruthy();

    await press(sheet(), "Atualizar partes não editadas automaticamente", "switch");
    expect(calls(skillState, "marketplace.setSkillAutoUpdate")).toEqual([[ORG_ID, importedSkillId, false]]);

    await press(sheet(), "Atualizar para v2");
    expect(calls(skillState, "marketplace.syncSkill")).toEqual([[ORG_ID, importedSkillId]]);
    expect(sheet().getByText("Atualizado")).toBeTruthy();
  });

  test("marketplace cards and dialogs show version badges, publish new version, and batch sync", async () => {
    const state = seedState();
    const ada = stAgentsFind(state, ADA_ID);
    const listingId = "11111111-1111-4111-8111-111111111111";
    ada.marketplace = {
      itemKey: `listing-${listingId}`,
      listingId,
      source: "listing",
      sourceName: "Ada Pública",
      authorName: "Walter",
      visibility: "org",
      installedVersion: 1,
      latestVersion: 2,
      status: "update_available",
      customizedParts: [],
      pendingUpdateParts: ["instructions"],
      conflictingParts: [],
      autoUpdate: true,
      installedAt: "2026-12-01T00:00:00.000Z",
      syncedAt: "2026-12-01T00:00:00.000Z",
      lastSync: null,
    };
    const { fake, state: st } = await open({
      state,
      set: (f) => {
        f.bots.push({
          id: `listing-${listingId}`,
          slug: "ada-publica",
          name: "Ada Pública",
          handle: "ada",
          role: "Dev",
          summary: "Assistente de código",
          description: "Assistente de código completo",
          category: "engineering",
          tags: ["code"],
          appearance: null,
          instructions: "Ajude em PRs",
          knowledge: [],
          skills: [],
          authorName: "Walter",
          source: "listing",
          visibility: "org",
          version: 2,
          canPublishVersion: true,
          sourceAgentId: ADA_ID,
          installCount: 4,
          canDelete: true,
          createdAt: "2026-12-01T00:00:00.000Z",
        });
      },
    });
    expect(fake).toBeTruthy();
    expect(inCard("Ada Pública").getByText("v2")).toBeTruthy();
    expect(inCard("Ada Pública").getByText("Atualização disponível")).toBeTruthy();
    expect(screen().getByRole("button", { name: "Atualizar todos (1)" })).toBeTruthy();

    await press(inCard("Ada Pública"), "Ver detalhes de Ada Pública");
    expect(inDialog().getByRole("button", { name: "Atualizar para v2" })).toBeTruthy();
    await press(inDialog(), "Publicar nova versão");
    expect(calls(st, "marketplace.publishVersion")).toEqual([[ORG_ID, "11111111-1111-4111-8111-111111111111", {}]]);

    await press(screen(), "Atualizar todos (1)");
    expect(calls(st, "marketplace.syncAll")).toEqual([[ORG_ID]]);
  });
});

function stAgentsFind(state: FakeState, id: string): Agent {
  const found = state.agents.find((a) => a.id === id);
  if (!found) throw new Error(`Agent ${id} not seeded`);
  return found;
}

describe("the Doug team's highlight (docs/adr/doug-0051-team-by-business.md, addendum 2026-12-06)", () => {
  const member = (handle: string, name: string, rightHand = false) => ({
    handle,
    name,
    role: `${name} role`,
    line: `${name} does the work.`,
    qg: null,
    channel: rightHand ? null : handle,
    reportsTo: null,
    needsComputer: false,
    rightHand,
    routines: 1,
    skills: 1,
  });
  const doug = (present: string[]) => ({
    id: "doug" as const,
    name: "Time Doug",
    sub: "",
    description: "",
    needsComputer: [],
    team: { lead: "", agents: [], newChannels: [], skills: [], weekly: null, approvals: "", invite: [] },
    members: [member("doug", "DOUG", true), member("rosa", "ROSA"), member("sony", "SONY")],
    made: present.length > 0,
    present,
  });

  test("who the onboarding left out comes first, and one click adds them to the team here", async () => {
    const state = seedState();
    state.dougTemplate = doug(["doug", "rosa"]);
    await open({ state });
    expect(screen().getByRole("heading", { name: /Time Doug/ })).toBeTruthy();
    card("SONY");
    noCard("ROSA");
    noCard("DOUG");
    await press(inCard("SONY"), "Adicionar SONY ao time");
    expect(calls(state, "agents.applyTeamTemplate").map((args) => args.slice(1))).toEqual([
      ["doug", "pt-BR", ["sony"], "add"],
    ]);
  });

  test("with every one on the team, there is no highlight", async () => {
    const state = seedState();
    state.dougTemplate = doug(["doug", "rosa", "sony"]);
    await open({ state });
    expect(screen().queryByRole("heading", { name: /Time Doug/ })).toBeNull();
  });
});

/** The Doug team in the Marketplace (docs/adr/doug-0051-team-by-business.md, addendum 2026-12-09). */
describe("the Doug team's highlight", () => {
  const member = (handle: string, name: string, extra: Partial<DougTemplateMember> = {}) =>
    ({
      handle,
      name,
      role: `${name} role`,
      line: `${name} line`,
      qg: null,
      channel: null,
      reportsTo: null,
      needsComputer: false,
      rightHand: false,
      routines: 0,
      skills: 0,
      ...extra,
    }) satisfies DougTemplateMember;
  const DOUG: DougTeamTemplate = {
    id: "doug",
    name: "Time Doug",
    sub: "",
    description: "",
    needsComputer: [],
    team: { lead: "", agents: [], newChannels: [], skills: [], weekly: null, approvals: "", invite: [] },
    members: [
      member("doug", "DOUG", { rightHand: true }),
      member("mark", "MARK"),
      member("operador", "Operador", { reportsTo: "mark" }),
    ],
    present: [],
  };
  const personal = () => {
    const state = seedState();
    for (const o of state.me?.organizations ?? []) if (o.id === ORG_ID) o.mode = "personal";
    return state;
  };

  test("a personal workspace sees MARK too, with the people he brings", async () => {
    const state = personal();
    state.dougTemplate = DOUG;
    await open({ state });
    expect(inCard("MARK").getByText(/1 especialista|1 specialist/)).toBeTruthy();
  });

  test("a server whose team is away says why and tries again, never a page without it", async () => {
    const state = personal();
    state.dougUnavailable = { cause: "relay_unreachable", retrying: false };
    await open({ state });
    noCard("MARK");
    const region = within(screen().getByRole("region", { name: /Time Doug|Doug team/ }));
    expect(region.getByRole("status")).toBeTruthy();
    const before = calls(state, "agents.dougTemplate").length;
    await press(region, /Tentar de novo|Try again/);
    expect(calls(state, "agents.dougTemplate").length).toBeGreaterThan(before);
  });
});
