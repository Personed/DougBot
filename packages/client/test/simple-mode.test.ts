import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { Agent, Model } from "../src/api/types";
import { SETTINGS_PARTS, settingsEntry, settingsNav, settingsTabs, teamSettings } from "../src/lib/settings-nav";
import {
  AGENT_SIMPLE_BLOCKS,
  brainAccount,
  DEV_SETTINGS,
  devModeOn,
  exactAi,
  exactAiLine,
  exactModelLine,
  LIST_ENTRIES,
  SIMPLE_SETTINGS,
  SIMPLE_SETTINGS_PARTS,
  shortEmail,
  showsAdvanced,
} from "../src/lib/simple-mode";

/* Simple mode (docs/adr/doug-0045-simple-mode.md): four settings entries and four blocks on an agent's page. */

// Words as keys with their values, so a line reads what it is made of.
const t = ((key: string, o?: Record<string, unknown>) =>
  o ? `${key}(${Object.values(o).join(",")})` : key) as unknown as TFunction;

const ALL = [
  "account",
  "notifications",
  "download",
  "approvals",
  "apps",
  "support",
  "general",
  "media",
  "voice",
  "members",
  "invites",
  "roles",
  "governance",
  "usage",
  "billing",
  "connectors",
  "skills",
  "vault",
  "access",
  "portal",
  "devices",
  "storage",
  "import",
  "audit",
  "about",
];
const sections = (ids: readonly string[]) => ids.map((id) => ({ id }));
const ids = (list: { id: string }[]) => list.map((s) => s.id);

describe("the person's choice", () => {
  test("off unless they chose it, on a server that keeps it", () => {
    expect(showsAdvanced({ chatPrefs: {} })).toBe(false);
    expect(showsAdvanced({ chatPrefs: { advanced: false } })).toBe(false);
    expect(showsAdvanced({ chatPrefs: { advanced: true } })).toBe(true);
  });

  test("a server from before the choice keeps the screens as they were", () => {
    expect(showsAdvanced({})).toBe(true);
    expect(showsAdvanced(null)).toBe(true);
  });
});

describe("the settings: five sections and Governança, and Desenvolvedor with Modo Dev (doug-0045 addendum 2026-11-21)", () => {
  const withLists = (dev: boolean) => [...(dev ? ["start", "developer"] : ["start"]), ...ALL];
  const short = (dev: boolean) => (dev ? [...SIMPLE_SETTINGS, DEV_SETTINGS] : SIMPLE_SETTINGS);

  test("Geral, Sua conta, Pessoas e agentes, Governança, Apps conectados, IA e plano; everything held by one of them", () => {
    const { main, advanced } = settingsNav(sections(withLists(true)), short(true), SIMPLE_SETTINGS_PARTS);
    expect(ids(main)).toEqual(["start", "account", "members", "governance", "connectors", "usage", "developer"]);
    expect(ids(advanced)).toEqual([]);
  });

  test("without Modo Dev the technical sections leave the list (they still open by their address)", () => {
    const { main, advanced } = settingsNav(sections(withLists(false)), short(false), SIMPLE_SETTINGS_PARTS);
    expect(ids(main)).toEqual(["start", "account", "members", "governance", "connectors", "usage"]);
    // Cofre, Armazenamento and Importar e exportar are tabs of Apps conectados, IA e plano and Pessoas e agentes.
    expect(ids(advanced)).toEqual(["skills", "access", "devices", "audit"]);
    expect(devModeOn({ chatPrefs: { advanced: true } })).toBe(true);
    expect(devModeOn({ chatPrefs: {} })).toBe(false);
  });

  test("People holds invitations, roles and what agents send; Apps the AI apps and the portal; Account the person's own; the voice is the AI's", () => {
    const open = withLists(true);
    const tabs = (entry: string) => settingsTabs(entry, open, short(true), SIMPLE_SETTINGS_PARTS);
    expect(tabs("members")).toEqual(["members", "media", "invites", "roles", "import"]);
    expect(tabs("connectors")).toEqual(["connectors", "apps", "vault", "portal"]);
    expect(tabs("account")).toEqual(["account", "notifications", "download", "support", "about"]);
    expect(tabs("usage")).toEqual(["usage", "voice", "storage"]);
    expect(LIST_ENTRIES).toEqual(["start", "developer"]);
    expect(settingsEntry("general", new Set(open), short(true), SIMPLE_SETTINGS_PARTS)).toBe("start");
    expect(settingsEntry("audit", new Set(open), short(true), SIMPLE_SETTINGS_PARTS)).toBe("developer");
    expect(settingsEntry("billing", new Set(open), short(true), SIMPLE_SETTINGS_PARTS)).toBe("usage");
  });

  test("Governança holds no other section: its tabs are its own, and the audit and access keep their places", () => {
    const open = withLists(true);
    expect(settingsTabs("governance", open, short(true), SIMPLE_SETTINGS_PARTS)).toEqual([]);
    expect(settingsEntry("governance", new Set(open), short(true), SIMPLE_SETTINGS_PARTS)).toBe("governance");
    expect(settingsEntry("access", new Set(open), short(true), SIMPLE_SETTINGS_PARTS)).toBe("developer");
    // Without Modo Dev, the history still opens by its address.
    const plain = withLists(false);
    expect(settingsEntry("audit", new Set(plain), short(false), SIMPLE_SETTINGS_PARTS)).toBe("audit");
  });

  test("only what the person may open: a member sees no roles tab and no Governança", () => {
    const open = ["start", "account", "notifications", "members", "usage", "connectors", "skills", "vault", "devices"];
    const { main } = settingsNav(sections(open), SIMPLE_SETTINGS, SIMPLE_SETTINGS_PARTS);
    expect(ids(main)).toEqual(["start", "account", "members", "connectors", "usage"]);
    expect(settingsTabs("members", open, SIMPLE_SETTINGS, SIMPLE_SETTINGS_PARTS)).toEqual([]);
  });

  test("with the choice on, the team's usual list", () => {
    const { main } = settingsNav(sections(ALL), teamSettings(false), SETTINGS_PARTS);
    expect(ids(main)).toEqual(["account", "general", "members", "roles", "governance", "usage", "connectors"]);
    expect(teamSettings(true)).toEqual([...teamSettings(false), "devices"]);
  });
});

describe("an agent's page in simple mode", () => {
  test("four blocks, in order", () => {
    expect(AGENT_SIMPLE_BLOCKS).toEqual(["does", "uses", "ai", "spend"]);
  });

  const models = [
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", provider: "anthropic", available: true },
  ] as Model[];
  const agent = (over: Partial<Agent>) => ({ id: "a1", model: "auto", brain: null, ...over }) as Agent;

  test("on a plan: the plan's AI, the chosen model and its effort", () => {
    const ai = exactAi(agent({ brain: { kind: "claude_code", model: "Opus 5.5" } }), { t, effort: "high" });
    expect(ai).toMatchObject({ model: "Opus 5.5", effort: "high" });
    expect(exactAiLine(t, ai)).toBe(
      `simpleMode.ai.ai(${ai.ai}) · simpleMode.ai.model(Opus 5.5) · simpleMode.ai.effort(agentPage.work.brain.effortsLower.high)`,
    );
  });

  test("Gemini on a computer: the model's name without its level, and the level in its slug as the effort", () => {
    // The CLI runs the slug's level and never the stored effort, so "medium" stored beside a `-high` slug reads high.
    const ai = exactAi(agent({ brain: { kind: "antigravity", model: "gemini-4-neon-high" } }), { t, effort: "medium" });
    expect(ai).toMatchObject({ model: "Gemini 4 Neon", effort: "high" });
    const listed = exactAi(agent({ brain: { kind: "antigravity", model: "gemini-3.8-flash-low" } }), {
      t,
      models: [{ id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" } as Model],
      effort: "high",
    });
    expect(listed).toMatchObject({ model: "Gemini 3.8 Flash", effort: "low" });
  });

  test("on a key, a name that is only a number without its AI stays whole", () => {
    const ai = exactAi(agent({ model: "gemini-4-neon", brain: { kind: "model", model: null } }), {
      t,
      models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", provider: "gemini" } as Model],
      effort: "high",
    });
    expect(ai.model).toBe("Gemini 4 Neon");
  });

  test("a line beside the AI's logo says only the model and its effort", () => {
    const ai = exactAi(agent({ brain: { kind: "antigravity", model: "gemini-4-neon-high" } }), { t });
    expect(ai.mark).toBe("antigravity");
    expect(exactModelLine(t, ai)).toBe("Gemini 4 Neon · simpleMode.ai.effort(agentPage.work.brain.effortsLower.high)");
    expect(exactModelLine(t, exactAi(agent({}), { t }))).toBe("brain.auto.label");
  });

  test("the account: its name with its plan and its email shortened; a computer's own sign-in; none on a key", () => {
    expect(shortEmail("edit@zimcontent.com")).toBe("edit@zim…");
    expect(shortEmail("ana@x.io")).toBe("ana@x.io");
    expect(shortEmail("a.very.long.name.indeed@gmail.com")).toBe("a.very.long.n…@gma…");
    const account = {
      id: "acc1",
      kind: "antigravity",
      provider: null,
      label: "Gemini",
      plan: "pro",
      email: "edit@zimcontent.com",
    };
    const view = (over: object) => ({ brain: "antigravity", account: "acc1", accounts: [account], ...over }) as never;
    expect(brainAccount(view({}), t)).toEqual({ mark: "antigravity", name: "Gemini Pro", email: "edit@zim…" });
    expect(brainAccount(view({ account: null }), t)).toEqual({
      mark: "antigravity",
      name: "brain.picker.ownSignIn",
      email: null,
    });
    expect(brainAccount(view({ brain: "model" }), t)).toBeNull();
    expect(brainAccount(null, t)).toBeNull();
  });

  test("on a plan or a key with no model chosen: no model named, and no effort (Automático picks both)", () => {
    // `answered` as an older server still sends it: what Automático picked is never read.
    const older = (brain: Record<string, unknown>) => agent({ brain } as unknown as Parameters<typeof agent>[0]);
    const plan = exactAi(older({ kind: "claude_code", model: "auto", answered: "Sonnet 5.5" }), { t, effort: "high" });
    expect(plan).toMatchObject({ model: null, effort: null });
    const key = exactAi(older({ kind: "model", model: null, maker: "gemini", answered: "Gemini 3.5 Flash-Lite" }), {
      t,
    });
    expect(key).toEqual({ ai: "Gemini", mark: "gemini", model: null, effort: null });
    expect(exactAiLine(t, key)).toBe("simpleMode.ai.ai(Gemini) · simpleMode.ai.model(brain.auto.label)");
  });

  test("on a key: the maker and the model's label without it; a stored xhigh reads as high", () => {
    const ai = exactAi(agent({ model: "claude-opus-5-5", brain: { kind: "model", model: null } }), {
      t,
      models,
      effort: "xhigh",
    });
    expect(ai).toEqual({ ai: "Claude", mark: "anthropic", model: "Opus 5.5", effort: "high" });
  });

  test("on Automático with nothing known: the AI and model say Automático, and no effort", () => {
    const ai = exactAi(agent({}), { t });
    expect(ai).toEqual({ ai: "brain.auto.label", mark: null, model: null, effort: null });
    expect(exactAiLine(t, ai)).toBe("simpleMode.ai.ai(brain.auto.label) · simpleMode.ai.model(brain.auto.label)");
  });

  test("a member reads no effort: none is sent", () => {
    const ai = exactAi(agent({ model: "claude-opus-5-5" }), { t, models });
    expect(ai.effort).toBeNull();
  });
});
