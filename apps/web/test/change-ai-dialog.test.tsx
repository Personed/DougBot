import { afterEach, describe, expect, test } from "bun:test";
import type { AgentBrain, MachineAccount, Message, Model, PlanUsage } from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  fakeAgentBrain,
  LODI_ID,
  NOW,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * "Trocar a IA" (`ChangeAiDialog`, ADR doug-0003, ADR doug-0017): picks an intent on the current account while it has
 * room, and when that account hits its limit, shifts every intent to another account with room, naming it on each row
 * and offering to connect another account.
 */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

const plain = (text: string | null | undefined) => (text ?? "").replaceAll("\u200B", "");

const FULL: PlanUsage = {
  windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() }],
  limited: true,
  source: "turn",
  at: new Date().toISOString(),
};

const ROOMY: PlanUsage = {
  windows: [{ kind: "five_hour", usedPercent: 12, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() }],
  source: "probe",
  at: new Date().toISOString(),
};

const CODEX_MODELS: Model[] = [
  {
    id: "gpt-6.1-astra",
    label: "GPT-6.1 Astra",
    provider: "openai",
    tier: "large",
    inputUsdPerMTok: 10,
    outputUsdPerMTok: 30,
  },
  {
    id: "gpt-6.1-sol",
    label: "GPT-6.1 Sol",
    provider: "openai",
    tier: "medium",
    inputUsdPerMTok: 2,
    outputUsdPerMTok: 8,
  },
  {
    id: "gpt-6.1-luna",
    label: "GPT-6.1 Luna",
    provider: "openai",
    tier: "small",
    inputUsdPerMTok: 0.4,
    outputUsdPerMTok: 1.6,
  },
];

const BRAIN_OPTIONS: AgentBrain["options"] = [
  { kind: "model", available: true, models: [], defaultModel: null },
  {
    kind: "claude_code",
    available: true,
    models: [
      { value: "opus", label: "Opus 5.5", modelId: "claude-opus-5-5" },
      { value: "sonnet", label: "Sonnet 5.5", modelId: "claude-sonnet-5-5", recommended: true },
      { value: "haiku", label: "Haiku 5.5", modelId: "claude-haiku-5-5" },
    ],
    defaultModel: "sonnet",
  },
  {
    kind: "codex",
    available: true,
    models: [
      { value: "gpt-6.1-astra", label: "GPT-6.1 Astra", modelId: "gpt-6.1-astra" },
      { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", modelId: "gpt-6.1-sol", recommended: true },
      { value: "gpt-6.1-luna", label: "GPT-6.1 Luna", modelId: "gpt-6.1-luna" },
    ],
    defaultModel: "gpt-6.1-sol",
  },
];

const CLAUDE_ACCOUNT: MachineAccount = {
  id: "acct_claude",
  kind: "claude_code",
  label: "Claude",
  email: "walt@acme.com",
  plan: "Max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter Lima",
  mine: true,
  usedBy: ["Ada"],
  usage: ROOMY,
  provider: null,
  keyHint: null,
};

const CHATGPT_ACCOUNT: MachineAccount = {
  id: "acct_chatgpt",
  kind: "codex",
  label: "ChatGPT",
  email: "rosa@example.com",
  plan: "Plus",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter Lima",
  mine: true,
  usedBy: [],
  usage: ROOMY,
  provider: null,
  keyHint: null,
};

async function openDialog(brainPatch: Partial<AgentBrain>, opts: { credentials?: boolean } = {}) {
  const state = seedState();
  state.extraModels = CODEX_MODELS;
  if (opts.credentials === false) state.credentials = [];
  const api = createFakeApi(state);
  api.agents.brain = async () =>
    fakeAgentBrain(ADA_ID, {
      brain: "claude_code",
      effectiveModel: "sonnet",
      options: BRAIN_OPTIONS,
      ownSignIn: false,
      ...brainPatch,
    });
  await renderApp(`/org/${ORG_ID}/ai?agent=${ADA_ID}`, { api });
  await settle(8);
  const dialog = screen().getByRole("dialog", { name: "Trocar a IA da Ada" });
  return { state, api, dialog };
}

describe("ChangeAiDialog (ADR doug-0003, ADR doug-0017)", () => {
  test("exhausted Claude account with an available ChatGPT Plus account moves every intent there and saves", async () => {
    const { state, dialog } = await openDialog({
      account: "acct_claude",
      accounts: [{ ...CLAUDE_ACCOUNT, usage: FULL }, CHATGPT_ACCOUNT],
    });
    const note = dialog.querySelector(".ac-setnote--danger");
    expect(note).toBeTruthy();
    expect(plain(note?.textContent)).toBe(
      "A conta Claude · Max · walt@acme.com chegou ao limite. Escolha outra para Ada continuar.",
    );
    // Where Ada comes from: the account at its limit with its meter, then where she goes on.
    const from = dialog.querySelector(".change-ai__from") as HTMLElement;
    expect(plain(from.querySelector(".change-ai__from-name")?.textContent)).toBe("Claude · Max · walt@acme.com");
    expect(from.querySelector(".ac-planmeter")?.getAttribute("data-state")).toBe("limited");
    expect(dialog.querySelector(".change-ai__to")?.textContent).toBe("Ada continua em");

    const radios = within(dialog).getAllByRole("radio");
    expect(radios).toHaveLength(3);
    for (const r of radios) {
      expect(plain(r.querySelector(".ac-optrow__desc")?.textContent)).toContain(
        "na conta ChatGPT · Plus · rosa@example.com",
      );
      expect(r.querySelector(".ac-optrow__side")?.textContent).toBe("incluído no plano");
      // Each choice shows how full the account it would think on is.
      expect(r.querySelector(".ac-optrow__desc .ac-planmeter")).toBeTruthy();
    }

    const balanced = radios.find((r) => r.querySelector(".ac-optrow__title")?.textContent === "Equilíbrio");
    expect(balanced?.getAttribute("aria-checked")).toBe("true");
    expect(within(dialog).getByRole("button", { name: "Conectar outra conta" })).toBeTruthy();

    const primary = within(dialog).getByRole("button", { name: "Trocar para GPT-6.1 Sol · ChatGPT · Plus" });
    expect((primary as HTMLButtonElement).disabled).toBe(false);
    await click(primary);
    await settle(6);

    const saved = state.calls.filter((c) => c.method === "agents.setBrain").map((c) => c.args[2]);
    expect(saved.at(-1)).toEqual({ brain: "codex", account: "acct_chatgpt", model: "gpt-6.1-sol" });
    expect(document.body.textContent).toContain("Ada continua com GPT-6.1 Sol · ChatGPT · Plus");
  });

  test("exhausted computer own sign-in also names it in the danger note and switches to the available account", async () => {
    const { dialog } = await openDialog({
      account: null,
      ownSignIn: true,
      ownUsage: { claude_code: FULL },
      accounts: [CHATGPT_ACCOUNT],
    });
    const note = dialog.querySelector(".ac-setnote--danger");
    expect(note).toBeTruthy();
    expect(plain(note?.textContent)).toBe(
      "A conta Conta deste computador chegou ao limite. Escolha outra para Ada continuar.",
    );
    expect(within(dialog).getByRole("button", { name: "Trocar para GPT-6.1 Sol · ChatGPT · Plus" })).toBeTruthy();
  });

  test("current account not limited: current intent is tagged Atual, Manter is disabled, and picking another keeps same account", async () => {
    const { dialog } = await openDialog({
      account: "acct_claude",
      accounts: [CLAUDE_ACCOUNT, CHATGPT_ACCOUNT],
    });
    expect(dialog.querySelector(".ac-setnote--danger")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Conectar outra conta" })).toBeNull();

    const radios = within(dialog).getAllByRole("radio");
    const balanced = radios.find((r) => r.textContent?.includes("Equilíbrio")) as HTMLElement;
    expect(balanced.getAttribute("aria-checked")).toBe("true");
    expect(balanced.querySelector(".ac-optrow__tag")?.textContent).toBe("Atual");

    const keep = within(dialog).getByRole("button", { name: "Manter" }) as HTMLButtonElement;
    expect(keep.disabled).toBe(true);

    const smart = radios.find((r) => r.textContent?.includes("Mais inteligente")) as HTMLElement;
    expect(plain(smart.querySelector(".ac-optrow__desc")?.textContent)).not.toContain("na conta");
    await click(smart);

    const switchBtn = within(dialog).getByRole("button", { name: "Trocar para Claude Opus 5.5" }) as HTMLButtonElement;
    expect(switchBtn.disabled).toBe(false);
  });

  test("all accounts limited: shows danger note, noneLimited text, and Conectar outra conta", async () => {
    const { dialog } = await openDialog(
      {
        account: "acct_claude",
        accounts: [
          { ...CLAUDE_ACCOUNT, usage: FULL },
          { ...CHATGPT_ACCOUNT, usage: FULL },
        ],
      },
      { credentials: false },
    );
    const note = dialog.querySelector(".ac-setnote--danger");
    expect(note).toBeTruthy();
    expect(plain(note?.textContent)).toContain("chegou ao limite");
    expect(dialog.textContent).toContain(
      "Nenhuma outra conta tem espaço agora. Conecte outra conta ou espere o limite renovar.",
    );
    expect(within(dialog).queryAllByRole("radio")).toHaveLength(0);
    expect(within(dialog).getByRole("button", { name: "Conectar outra conta" })).toBeTruthy();
  });

  test("plan-limit wait note in a conversation shows Trocar a IA which opens ChangeAiDialog", async () => {
    const state = seedState();
    state.extraModels = CODEX_MODELS;
    const waitNote: Message = {
      id: "m-plan-wait",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "Plan limit reached: server text",
      mentionedAgentIds: [],
      agentRunId: "run_1",
      meta: {
        bodyCode: "plan_limit_wait",
        bodyParams: { plan: "Claude", when: "às 15:00" },
        usageWait: { runId: "run_1", code: "plan_limit", forUserId: "u-walter" },
      },
      createdAt: NOW.toISOString(),
    };
    state.messages.push(waitNote);
    const api = createFakeApi(state);
    api.agents.brain = async () =>
      fakeAgentBrain(ADA_ID, {
        brain: "claude_code",
        effectiveModel: "sonnet",
        options: BRAIN_OPTIONS,
        ownSignIn: false,
        account: "acct_claude",
        accounts: [{ ...CLAUDE_ACCOUNT, usage: FULL }, CHATGPT_ACCOUNT],
      });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(6);

    const row = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("Claude") && a.textContent?.includes("Trocar a IA")) as HTMLElement;
    expect(row).toBeTruthy();
    const changeBtn = within(row).getByRole("button", { name: "Trocar a IA" });
    await click(changeBtn);
    await settle(6);

    const dialog = screen().getByRole("dialog", { name: "Trocar a IA da Ada" });
    expect(dialog).toBeTruthy();
    expect(dialog.querySelector(".ac-setnote--danger")).toBeTruthy();
  });
});

describe("the right hand's AI is the workspace's, changed by whoever the server lets", () => {
  test("the owner changes it from the Painel de IA: the dialog reads and says the workspace's AI", async () => {
    const api = createFakeApi(withRightHand(seedState()));
    const asked: unknown[] = [];
    const brain = api.agents.brain;
    api.agents.brain = async (org, id, scope) => {
      if (id === LODI_ID) asked.push(scope);
      return brain(org, id, scope);
    };
    await renderApp(`/org/${ORG_ID}/ai`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Trocar a IA do Doug" }));
    const dialog = screen().getByRole("dialog", { name: "Trocar a IA do Doug" });
    expect(asked).toContain("workspace");
    expect(plain(dialog.textContent)).toContain("Quem não tem plano próprio conversa com o Doug por esta IA.");
    expect(plain(dialog.textContent)).not.toContain("Só admins");
  });
});

describe("a computer whose own Claude is signed out", () => {
  test("it is never offered as ready: the dialog offers to sign in instead", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const machineId = "m-server";
    api.agents.brain = async (_org, id) =>
      fakeAgentBrain(id, {
        brain: "model",
        options: BRAIN_OPTIONS,
        computer: { machineId, name: "Servidor", online: true },
        accounts: [],
        ownSignIn: true,
        ownUsage: {},
        canUsePlans: true,
        canEdit: true,
      });
    api.machines.aiAccounts = async () => ({ computers: [{ machineId, mine: true, own: {} }] }) as never;
    await renderApp(`/org/${ORG_ID}/ai?agent=${ADA_ID}`, { api });
    await settle(8);
    const dialog = screen().getByRole("dialog", { name: /Trocar a IA/ });
    expect(plain(dialog.textContent)).not.toContain("incluído no plano");
    expect(within(dialog).getByRole("button", { name: "Entrar no Claude" })).toBeTruthy();
  });
});
