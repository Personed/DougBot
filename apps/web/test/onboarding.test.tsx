import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { DougTeamTemplate, DougTemplateMember, TeamTemplate } from "@talos/client";
import { ApiError } from "@talos/client";
import type { OnboardingStepId } from "@talos/client/lib/onboarding";
import { browserTimezone } from "@talos/client/lib/routines";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import { connectRequest } from "@/pages/onboarding/AiStep";
import { createFakeApi, type FakeState, GENERAL_ID, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { createFakeAuth } from "./fake-auth";
import { renderApp, screen, settle } from "./render";

/*
 * The first run (docs/adr/doug-0042-onboarding-curto.md, addendum 2026-11-26): TALOS's desktop first run on the web.
 * Pessoal or Profissional, the company (Profissional), a ready-made team or Pular, the plan where the workspace waits
 * for one, the AI, the people (Profissional), then the conversation with the Doug. Each screen read from the
 * workspace's data and its furthest stored step.
 */

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const TYPE = "Monte sua equipe de IA.";
const COMPANY = "Sua empresa.";
const TEMPLATES = "Escolha um time pronto.";
const PICK = "Monte seu time.";
const AI = "Conecte seu plano.";
const PEOPLE = "Quem trabalha com você?";

const button = (name: string | RegExp) => screen().getByRole("button", { name });
const heading = () => document.querySelector(".frun__title")?.textContent;
const click = async (el: Element, rounds = 12) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};
const type = async (label: string, value: string) => {
  await act(async () => fireEvent.change(screen().getByLabelText(label), { target: { value } }));
};
const calls = (state: FakeState, method: string) => state.calls.filter((c) => c.method === method);
/** The geometry capture, where CI runs one (`check:geometry`). */
const snapshot = () => (globalThis as { geometrySnapshot?: () => void }).geometrySnapshot?.();
const zones = () => {
  const zone = browserTimezone();
  return { timezone: zone ?? "UTC", memberTimezone: zone ?? undefined };
};

const member = (handle: string, name: string, role: string, extra: Partial<DougTemplateMember> = {}) =>
  ({
    handle,
    name,
    role,
    line: `${name} cuida de ${role.toLowerCase()}.`,
    qg: null,
    channel: handle,
    reportsTo: null,
    needsComputer: false,
    rightHand: false,
    routines: 1,
    skills: 2,
    ...extra,
  }) satisfies DougTemplateMember;
const DOUG: DougTeamTemplate = {
  id: "doug",
  name: "Time Doug",
  sub: "O time da casa",
  description: "O time inteiro da casa.",
  needsComputer: [],
  team: { lead: "O Time Doug.", agents: [], newChannels: [], skills: [], weekly: null, approvals: "", invite: [] },
  members: [
    member("doug", "DOUG", "Gerente da operação", { rightHand: true, channel: null }),
    member("rosa", "ROSA", "Design"),
    member("mark", "MARK", "Tráfego"),
    member("sony", "SONY", "Vídeo"),
    member("copywriter", "Copywriter", "Copy", { reportsTo: "mark" }),
  ],
  picks: { store: ["doug", "rosa", "mark"], clinic: ["doug", "rosa"] },
};
const draft = (name: string, handle: string, role: string) => ({
  name,
  handle,
  role,
  line: `${name} cuida de ${role.toLowerCase()}.`,
  instructions: role,
  appearance: null,
  channel: handle,
  routines: [],
  firstTask: null,
});
/** The gallery as the server sends it for a company: a business's choice of the Doug team. */
const GALLERY: TeamTemplate[] = [
  {
    id: "clinic",
    name: "Clínica ou consultório",
    sub: "Redes sociais e agenda",
    description: "Para uma clínica.",
    team: {
      lead: "",
      agents: [draft("ROSA", "rosa", "Design")],
      newChannels: [],
      skills: [],
      weekly: null,
      approvals: "",
      invite: [],
    },
  },
  {
    id: "store",
    name: "Loja online",
    sub: "Anúncios, artes e redes sociais",
    description: "Para uma loja.",
    team: {
      lead: "",
      agents: [draft("ROSA", "rosa", "Design"), draft("MARK", "mark", "Tráfego")],
      newChannels: [],
      skills: [],
      weekly: null,
      approvals: "",
      invite: [],
    },
  },
];

/** No agent thinks yet, whoever is made later: the AI screen asks for one. */
const noAiYet = (state: FakeState) => {
  Object.defineProperty(state, "aiStatus", {
    configurable: true,
    get: () => ({ any: false, agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const })) }),
  });
  return state;
};
/** Someone signed up with no workspace yet. */
const newcomer = (opts: { thinks?: boolean } = {}) => {
  const state = seedState({ agents: [] });
  if (state.me) state.me.organizations = [];
  state.teamTemplates = GALLERY;
  state.dougTemplate = DOUG;
  return opts.thinks ? state : noAiYet(state);
};
/** One being set up already; `step`: the furthest one the server keeps. */
const settingUp = (
  opts: { context?: string; step?: OnboardingStepId | string; held?: boolean; personal?: boolean } = {},
) => {
  const state = noAiYet(withRightHand(seedState({ agents: [] })));
  if (state.me)
    state.me.organizations = [
      {
        id: ORG_ID,
        name: "Ateliê Couto",
        role: "owner",
        onboarding: { step: (opts.step ?? "workspace") as OnboardingStepId, generalChannelId: GENERAL_ID },
        ...(opts.held ? { standing: { state: "hold" as const, reason: "payment" } } : {}),
        ...(opts.personal ? { mode: "personal" as const } : {}),
      },
    ];
  if (opts.context) state.context = opts.context;
  state.teamTemplates = GALLERY;
  state.dougTemplate = DOUG;
  if (opts.held) state.authConfig = { billingUrl: "https://billing.example.com" };
  return state;
};
type Router = Awaited<ReturnType<typeof renderApp>>["router"];
const landed = (router: Router) => router.state.location.pathname;

describe("Pessoal or Profissional", () => {
  test("the team over the title, two cards, nothing made until one is tapped", async () => {
    const state = newcomer();
    await renderApp("/onboarding", { api: createFakeApi(state) });
    await settle(10);
    expect(heading()).toBe(TYPE);
    expect(document.querySelectorAll(".frun__team .frun__member")).toHaveLength(7);
    expect([...document.querySelectorAll(".frun__card b")].map((b) => b.textContent)).toEqual([
      "Pessoal",
      "Profissional",
    ]);
    // The first screen has no dots: they count the steps after it.
    expect(document.querySelector(".frun__dots")).toBeNull();
    expect(calls(state, "orgs.create")).toEqual([]);
    snapshot();
  });

  test("Pessoal: one call makes it, no company; Pular and Conectar depois open the conversation with the Doug", async () => {
    const state = newcomer();
    const { router } = await renderApp("/onboarding", { api: createFakeApi(state) });
    await settle(10);
    await click(button(/Pessoal/), 20);
    expect(calls(state, "orgs.create").map((c) => c.args[0])).toEqual([
      { name: "Pessoal", mode: "personal", ...zones() },
    ]);
    expect(heading()).toBe(TEMPLATES);
    expect(document.querySelector(".frun__dots")?.getAttribute("aria-label")).toBe("Passo 2 de 3");
    snapshot();
    await click(button("Pular"), 20);
    expect(calls(state, "orgs.saveOnboarding").map((c) => c.args[1])).toEqual([{ step: "agents" }]);
    expect(heading()).toBe(AI);
    snapshot();
    await click(button("Conectar depois"), 30);
    // No people step for a personal workspace: it finishes and lands in the Doug's DM.
    expect(calls(state, "orgs.saveOnboarding").map((c) => c.args[1])).toEqual([{ step: "agents" }, { finished: true }]);
    expect(landed(router)).toMatch(new RegExp(`^/org/[^/]+/dm/agent/${LODI_ID}$`));
  });

  test("Profissional: the company makes it with its context; a ready-made team in one tap; then the AI and the people", async () => {
    const state = newcomer();
    const { router } = await renderApp("/onboarding", { api: createFakeApi(state) });
    await settle(10);
    await click(button(/Profissional/), 8);
    expect(heading()).toBe(COMPANY);
    // A name and what it does, before Avançar.
    expect(button("Avançar").hasAttribute("disabled")).toBe(true);
    await type("Nome da empresa", "Ateliê Couto");
    await click(button("Loja online"), 4);
    await type("Site ou Instagram", "@ateliecouto");
    snapshot();
    await click(button("Avançar"), 20);
    expect(calls(state, "orgs.create").map((c) => c.args[0])).toEqual([{ name: "Ateliê Couto", ...zones() }]);
    expect(state.context).toContain("Site ou Instagram: @ateliecouto");
    // The Doug team agent by agent (doug-0051 addendum 2026-12-06): the business's checked and first, the rest after.
    expect(heading()).toBe(PICK);
    const cards = [...document.querySelectorAll(".frun__pick")];
    expect(cards.map((c) => c.querySelector("b")?.textContent)).toEqual(["ROSA", "MARK", "SONY"]);
    expect(cards.map((c) => c.getAttribute("aria-pressed"))).toEqual(["true", "true", "false"]);
    // MARK's people are no cards: they come with his, and the button counts them.
    expect(cards[1]?.textContent).toContain("Vem com 1 especialista do time dele");
    expect(button("Criar com 3 agentes")).toBeTruthy();
    snapshot();
    // Sony checked too, Mark left for the Marketplace.
    await click(cards[2] as Element, 2);
    await click(cards[1] as Element, 2);
    await click(button("Criar com 2 agentes"), 30);
    expect(calls(state, "agents.applyTeamTemplate").map((c) => c.args.slice(1))).toEqual([
      ["doug", "pt-BR", ["doug", "rosa", "sony"], "add"],
    ]);
    expect(heading()).toBe(AI);
    expect(document.querySelector(".frun__dots")?.getAttribute("aria-label")).toBe("Passo 4 de 5");
    await click(button("Conectar depois"), 20);
    expect(heading()).toBe(PEOPLE);
    snapshot();
    // Invitations are optional: Pular finishes it.
    await click(button("Pular"), 30);
    expect(calls(state, "orgs.saveOnboarding").at(-1)?.args[1]).toEqual({ finished: true });
    expect(landed(router)).toMatch(new RegExp(`/dm/agent/${LODI_ID}$`));
  });

  test("the Doug team away: its card stands where the team would, and no team takes its place unsaid", async () => {
    const state = settingUp({ context: "Loja online.", step: "workspace" });
    state.dougTemplate = undefined;
    state.dougUnavailable = { cause: "relay_unreachable", retrying: true };
    await renderApp("/onboarding", { api: createFakeApi(state) });
    await settle(20);
    expect(heading()).toBe(TEMPLATES);
    const away = document.querySelector(".frun__grid > .doug-away");
    expect(away).toBe(document.querySelector(".frun__grid")?.firstElementChild ?? null);
    expect(away?.textContent).toContain("O Time Doug ainda não chegou");
    expect(away?.textContent).toContain("Este servidor não alcançou o talos.app. Ele continua tentando.");
    expect(button("Pular")).toBeTruthy();
    snapshot();
    // The relay is back: the team takes the notice's place.
    state.dougTemplate = DOUG;
    state.dougUnavailable = undefined;
    await click(button("Tentar de novo"), 20);
    expect(document.querySelector(".doug-away")).toBeNull();
    expect(heading()).toBe(PICK);
    expect(document.querySelectorAll(".frun__pick")).toHaveLength(3);
  });

  test("with the Doug team away, a business team is offered as the basic one and made only as that", async () => {
    const state = settingUp({ context: "Loja online.", step: "workspace" });
    state.dougTemplate = undefined;
    state.dougUnavailable = { cause: "relay_unreachable", retrying: true };
    state.teamTemplates = (state.teamTemplates ?? []).map((x) => ({ ...x, basic: true }));
    await renderApp("/onboarding", { api: createFakeApi(state) });
    await settle(20);
    const cards = [...document.querySelectorAll(".frun__tpl")];
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card.textContent).toContain("Versão básica, sem o Time Doug");
      expect(card.textContent).not.toContain("Recomendado");
    }
    await click(cards[0] as Element, 30);
    expect(calls(state, "agents.applyTeamTemplate")[0]?.args.at(-1)).toBe("basic");
  });

  test("a gallery answered just before the team opened is read again: no basic card beside the Doug team", async () => {
    const state = settingUp({ context: "Loja online.", step: "workspace" });
    const here = state.teamTemplates ?? [];
    state.dougTemplate = DOUG;
    state.teamTemplates = here.map((x) => ({ ...x, basic: true }));
    const api = createFakeApi(state);
    const read = api.agents.teamTemplates;
    api.agents.teamTemplates = async (...args) => {
      const answered = await read(...args);
      // The texts opened right after this answer left the server.
      state.teamTemplates = here;
      return answered;
    };
    await renderApp("/onboarding", { api });
    await settle(30);
    expect(heading()).toBe(PICK);
    expect(document.querySelectorAll(".frun__pick")).toHaveLength(3);
    expect(document.body.textContent).not.toContain("Versão básica, sem o Time Doug");
    expect(calls(state, "agents.teamTemplates")).toHaveLength(2);
  });

  test("a workspace that thinks already never asks for an AI", async () => {
    const state = newcomer({ thinks: true });
    const { router } = await renderApp("/onboarding", { api: createFakeApi(state) });
    await settle(10);
    await click(button(/Pessoal/), 20);
    await click(button("Pular"), 40);
    expect(landed(router)).toMatch(/\/dm\/agent\//);
  });
});

describe("a workspace being set up resumes from its data", () => {
  test("no context yet: the company; its context saved: the teams; its team left: the AI", async () => {
    for (const [opts, at] of [
      [{}, COMPANY],
      [{ context: "Loja online." }, PICK],
      [{ context: "Loja online.", step: "agents" }, AI],
      // An older page's step names: "brand" read as "agents".
      [{ context: "Loja online.", step: "brand" }, AI],
    ] as const) {
      await renderApp("/onboarding", { api: createFakeApi(settingUp(opts)) });
      await settle(14);
      expect({ opts, at: heading() }).toEqual({ opts, at });
      cleanup();
    }
  });

  test("waiting for its first plan (TALOS Cloud): the plan before the AI, kept as shown", async () => {
    const state = settingUp({ context: "Loja online.", step: "agents", held: true });
    // The billing service's plan list can't be read: the plan is named generically.
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    try {
      await renderApp("/onboarding", { api: createFakeApi(state) });
      await settle(14);
      expect(heading()).toBe("Ligue o time");
      expect(calls(state, "orgs.saveOnboarding").map((c) => c.args[1])).toEqual([{ step: "plan" }]);
      snapshot();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("the first screen's other cases", () => {
  test("where new workspaces take an invitation: said, and the cards stay off", async () => {
    const state = newcomer();
    if (!state.me) throw new Error("no me");
    state.me.user = { ...state.me.user, canCreateWorkspace: false, emailVerified: true };
    state.authConfig = { ...state.authConfig, supportEmail: "suporte@talos.app" };
    await renderApp("/onboarding", { api: createFakeApi(state) });
    await settle(8);
    expect([...document.querySelectorAll(".frun__note")].map((n) => n.textContent)).toEqual([
      "Novos workspaces precisam de convite por enquanto. Peça um em suporte@talos.app.",
    ]);
    expect(button(/Pessoal/).hasAttribute("disabled")).toBe(true);
    expect(button(/Profissional/).hasAttribute("disabled")).toBe(true);
  });

  test("owning a workspace that waits for its plan: another is refused, with the way to that one", async () => {
    const state = newcomer();
    const api = createFakeApi(state);
    api.orgs.create = async () => {
      throw new ApiError(402, "org.create_unpaid", "Pay first", { orgId: "org-unpaid" });
    };
    await renderApp("/onboarding", { api });
    await settle(8);
    await click(button(/Pessoal/), 10);
    expect(screen().getByRole("alert").textContent).toContain("plano");
  });

  test("Sair: the account signs out, to sign-in", async () => {
    const { auth, calls: authCalls } = createFakeAuth();
    const state = newcomer();
    const signOut = auth.signOut;
    auth.signOut = async () => {
      await signOut();
      state.me = null;
    };
    const { router } = await renderApp("/onboarding", { api: createFakeApi(state), auth });
    await settle(4);
    const me = button("Sua conta");
    me.focus();
    await act(async () => {
      fireEvent.keyDown(me, { key: "Enter" });
      fireEvent.keyUp(me, { key: "Enter" });
    });
    await settle(2);
    await click(screen().getByRole("menuitem", { name: "Sair" }), 6);
    expect(authCalls.map((c) => c.method)).toEqual(["signOut"]);
    expect(router.state.location.pathname).toBe("/login");
    storage.remove(STORAGE_KEYS.signedOut);
  });
});

test("Connect for the whole team, or for the Doug alone", () => {
  const team = [LODI_ID, "a2"];
  expect(connectRequest("claude", team)).toEqual({ agentIds: team, start: "claude" });
  expect(connectRequest("claude", [LODI_ID])).toEqual({ agentId: LODI_ID, start: "claude" });
});
