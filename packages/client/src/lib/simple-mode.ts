import { geminiLevelOf, slugLabel } from "@talos/providers/plans";
import type { TFunction } from "i18next";
import type { Agent, AgentBrain, AiStatus, Model, OrgSummary } from "../api/types";
import { accountCardTitle } from "./ai-panel";
import { type EffortLevel, effortOf } from "./brain-advanced";
import { planLabel, planOfAccount } from "./no-ai";
import { apiProviderOf, autoMakerOf, isAuto, providerLabel } from "./providers";
import { showsActivity } from "./work";
import { labShape, showsAdvanced } from "./workspace-shape";

/**
 * Whether this person's screens stay simple: no code, no tool names, no raw values a tool got or gave, only what an
 * agent did and wants to do, in words. One choice for how agents talk and what the screens show (`agentStyle`):
 * simple unless the person picked "technical".
 */
export const simpleScreens = (org: Pick<OrgSummary, "agentStyle">) => org.agentStyle !== "technical";

/**
 * Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04): the conversation as a person
 * with no technical background reads it, the default for everyone who didn't turn on "Mostrar o que os agentes fizeram
 * em cada resposta" (`showActivity`). A reply is its words and what it delivered (files, pictures, pages): no step
 * counts, no clocks, no task numbers, no agents asking each other, no receipts. An agent at work is three quiet dots,
 * or one human line for background work; a connector is a card with its app and one button; a question is a card with
 * lettered choices. With the switch on, everything shows as before.
 */
export const calmChat = (org: Pick<OrgSummary, "showActivity"> | null | undefined) => !showsActivity(org);

/*
 * Simple mode (docs/adr/doug-0045-simple-mode.md): what an agent's page and the settings show by default, and
 * "Avançado" for the rest. Each person's choice ("Mostrar opções avançadas", off by default), kept with their other
 * choices in a workspace (`chatPrefs.advanced`), so it holds on every device. Pure, for the web and the phone app. Nothing
 * here changes what exists or who may do what: it only picks what shows first. Every address still opens what it names.
 */

export { labShape, showsAdvanced };

/**
 * Modo Dev (doug-0045's addendum of 2026-11-21, docs/adr/doug-0055-redesign-vidro.md): the same choice, "Mostrar opções
 * avançadas" renamed and moved to Ajustes › Geral. On, the settings add Desenvolvedor with the technical sections and
 * an agent's page shows everything; off, the five simple sections. Stored where it always was (`chatPrefs.advanced`).
 */
export const devModeOn = showsAdvanced;

/**
 * A team's settings, in this order (the redesign's five sections and Governança): Geral (`start`, a list of the
 * workspace's own pages), Sua conta, Pessoas e agentes, Governança (docs/adr/doug-0136-guardrails-and-governance.md: shown only to
 * who may open it, with tabs of its own), Apps conectados, IA e plano. Modo Dev adds Desenvolvedor
 * (`DEV_SETTINGS`). Ids are the settings sections'.
 */
export const SIMPLE_SETTINGS = ["start", "account", "members", "governance", "connectors", "usage"] as const;
/** The additional entry, with Modo Dev on: a list of the technical sections. */
export const DEV_SETTINGS = "developer";

/**
 * Which entry holds each section: its page shows it as a tab (Pessoas e agentes, Apps conectados, IA e plano, Sua conta)
 * or a row of its list (Geral, Desenvolvedor). The technical sections are Desenvolvedor's; without Modo Dev they stay
 * out of the list and still open by their address, under Geral.
 */
export const SIMPLE_SETTINGS_PARTS: Readonly<Record<string, string>> = {
  general: "start",
  // Geral is the mock's six rows (docs/adr/doug-0055-redesign-vidro.md): what agents send goes with the team, the voice
  // with the AI, the clients' portal with the connected apps.
  media: "members",
  voice: "usage",
  portal: "connectors",
  approvals: "start",
  invites: "members",
  roles: "members",
  apps: "connectors",
  integrations: "connectors",
  billing: "usage",
  notifications: "account",
  download: "account",
  support: "account",
  about: "account",
  // Desenvolvedor is the mock's seven rows: the agents' logins and keys go with the connected apps, where the files
  // live with the plan, bringing agents in or out with the team.
  vault: "connectors",
  // The MCP servers the computers' coding CLIs have (docs/adr/doug-0152-cli-mcps.md) sit with the workspace's own.
  mcps: "connectors",
  storage: "usage",
  import: "members",
  skills: DEV_SETTINGS,
  access: DEV_SETTINGS,
  devices: DEV_SETTINGS,
  audit: DEV_SETTINGS,
  companies: DEV_SETTINGS,
};

/** The entries whose page lists its sections as rows instead of tabs. */
export const LIST_ENTRIES: readonly string[] = ["start", DEV_SETTINGS];

/**
 * Desenvolvedor's rows, in the mock's order: each opens the section (or page) that holds that setting. `section` is a
 * settings section, `to` a page of the workspace.
 */
export const DEV_ROWS = [
  { id: "mcp", section: "connectors" },
  { id: "keys", section: "usage" },
  { id: "webhooks", to: "/routines" },
  { id: "computers", section: "devices" },
  { id: "cliMcps", section: "mcps" },
  { id: "tools", section: "access" },
  { id: "history", section: "audit" },
  { id: "skills", section: "skills" },
] as const;

/** The four blocks of an agent's page in simple mode, in order: what it does, what it may use, its AI, its spend. */
export const AGENT_SIMPLE_BLOCKS = ["does", "uses", "ai", "spend"] as const;

/** An agent's AI said exactly: the AI, the model and the effort, each null where it isn't known or chosen. */
export interface ExactAi {
  ai: string;
  /** The AI's mark for `ProviderLogo` (`gemini`, `claude_code`, a plan's maker); null: Automático with none known. */
  mark: string | null;
  /** Null: nobody chose it (Automático, a CLI's own default). */
  model: string | null;
  /** Null: an automatic model picks it, or the viewer doesn't read it (only its owner and admins load it). */
  effort: EffortLevel | null;
}

/**
 * What thinks for an agent, exactly (the choice of AI stays exact in simple mode): on a plan, the plan's AI and the
 * chosen model; on a key, the key's maker and its model. With no model chosen, none is named: Automático's pick is its
 * own (docs/adr/doug-0122, addendum 2026-12-04). `effort` is the stored one (`AgentBrain.effort`), shown only beside a
 * chosen model.
 */
export function exactAi(
  agent: Pick<Agent, "id" | "brain" | "model">,
  {
    t,
    models = [],
    status,
    effort,
  }: {
    t: TFunction;
    models?: readonly Model[];
    status?: Pick<AiStatus, "agents">;
    effort?: string | null;
  },
): ExactAi {
  const brain = agent.brain;
  if (brain && brain.kind !== "model") {
    const chosen = brain.model && !isAuto(brain.model) ? brain.model : null;
    // Gemini on a computer: the level is in the slug (`gemini-4-neon-high`) and is the one that runs, so the model is
    // named without it ("Gemini 4 Neon") and the effort is that level, not the stored one the CLI never reads.
    const gemini = chosen && brain.kind === "antigravity" ? geminiLevelOf(chosen) : null;
    const mark = brain.provider ?? brain.kind;
    if (gemini) {
      return {
        ai: planLabel(t, planOfAccount({ kind: brain.kind, provider: brain.provider ?? null })),
        mark,
        model: models.find((m) => m.id === gemini.base)?.label ?? slugLabel(gemini.base),
        effort: effortOf(brain.kind, gemini.level),
      };
    }
    return {
      ai: planLabel(t, planOfAccount({ kind: brain.kind, provider: brain.provider ?? null })),
      mark,
      model: chosen ? (models.find((m) => m.id === chosen)?.label ?? chosen) : null,
      effort: chosen ? effortOf(brain.kind, effort) : null,
    };
  }
  const auto = isAuto(agent.model);
  const maker = brain?.maker ?? autoMakerOf(status, agent.id) ?? apiProviderOf(agent.model, models);
  const ai = maker ? providerLabel(maker) : t("brain.auto.label");
  // "Claude Opus 5.5" beside "IA Claude" reads as "Modelo Opus 5.5": the AI is said once. A name that is only a
  // number without it ("Gemini 4 Neon" → "4 Neon") keeps it whole.
  const full = models.find((m) => m.id === agent.model)?.label ?? agent.model;
  const rest = full.startsWith(`${ai} `) ? full.slice(ai.length + 1) : null;
  const label = rest && !/^\d/.test(rest) ? rest : full;
  return {
    ai,
    mark: maker ?? null,
    model: auto ? null : label,
    effort: auto ? null : effortOf("model", effort),
  };
}

/** "Gemini 4 Neon · Esforço alto": the model and its effort, for a line whose logo already says the AI. */
export function exactModelLine(t: TFunction, ai: ExactAi): string {
  return [
    ai.model ?? t("brain.auto.label"),
    ai.effort ? t("simpleMode.ai.effort", { effort: t(`agentPage.work.brain.effortsLower.${ai.effort}`) }) : null,
  ]
    .filter((p): p is string => p !== null)
    .join(" · ");
}

/** An email shortened to fit a row: the name before the @ and the domain's first letters ("edit@zim…"). */
export function shortEmail(email: string): string {
  const at = email.indexOf("@");
  if (at < 0) return email.length > 16 ? `${email.slice(0, 15)}…` : email;
  const name = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${name.length > 14 ? `${name.slice(0, 13)}…` : name}@${domain.length > 4 ? `${domain.slice(0, 3)}…` : domain}`;
}

/**
 * The account an agent's AI runs on, as a row says it: its mark, its name with its plan ("Gemini Pro") and its email
 * shortened; on a computer's own sign-in, that; null on an API key (the AI's row names its maker) or before it loads.
 */
export function brainAccount(
  view: Pick<AgentBrain, "brain" | "account" | "accounts"> | null | undefined,
  t: TFunction,
): { mark: string; name: string; email: string | null } | null {
  if (!view || view.brain === "model") return null;
  const a = view.accounts.find((x) => x.id === view.account);
  if (!a) return { mark: view.brain, name: t("brain.picker.ownSignIn"), email: null };
  return { mark: a.provider ?? a.kind, name: accountCardTitle(a), email: a.email ? shortEmail(a.email) : null };
}

/** "IA Claude · Modelo Opus 5.5 · Esforço alto": the parts known, in that order. */
export function exactAiLine(t: TFunction, ai: ExactAi): string {
  return [
    t("simpleMode.ai.ai", { ai: ai.ai }),
    t("simpleMode.ai.model", { model: ai.model ?? t("brain.auto.label") }),
    ai.effort ? t("simpleMode.ai.effort", { effort: t(`agentPage.work.brain.effortsLower.${ai.effort}`) }) : null,
  ]
    .filter((p): p is string => p !== null)
    .join(" · ");
}
