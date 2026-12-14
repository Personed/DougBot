import type { TFunction } from "i18next";
import type { Agent, OrgStanding, Routine } from "../api/types";
import { billingHoldOf } from "./billing";
import { aboutContext, aboutOf, type BusinessType } from "./team-plan";

/** The ready-made agents a new workspace is offered (in its right hand's DM, ADR 0137), in this order. */
export const PRESETS = ["theo", "ada", "lia", "atlas"] as const;
export type Preset = (typeof PRESETS)[number];

/**
 * The onboarding's steps, in order (the server's `ONBOARDING_STEPS`, `packages/db/src/schema/tenancy.ts`, keeps the
 * furthest one reached). Four for the person since docs/adr/doug-0042-onboarding-curto.md (the company, its team, the
 * AI, the invitations), read mostly from the workspace's own data. The rail reads the stored step back as answers with
 * no data of their own (`RailFunnel`, ADR 0162): "agents" for a team step left with no agents, "plan" for a plan step
 * that was shown, "ai" for a team's AI step left for later and "team" for its invitations sent. An older server's or
 * app's names (`context`, `import`, `brand`, `computer`) are read as the step that took their place
 * (`onboardingStepOf`).
 */
export const ONBOARDING_STEPS = [
  { id: "workspace", optional: false },
  { id: "agents", optional: false },
  { id: "plan", optional: true },
  { id: "ai", optional: false },
  { id: "team", optional: true },
  { id: "done", optional: false },
] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number]["id"];

/** Where each step the nine-step onboarding had resumes now (the server's `LEGACY_ONBOARDING_STEPS`). */
const LEGACY_STEPS: Record<string, OnboardingStepId> = {
  context: "workspace",
  import: "workspace",
  brand: "agents",
  computer: "plan",
};

/** A step as the current list names it: an older server's name moves to its new step, anything unknown is "done". */
export function onboardingStepOf(raw: string | null | undefined): OnboardingStepId {
  const known = ONBOARDING_STEPS.find((s) => s.id === raw);
  return known ? known.id : (LEGACY_STEPS[raw ?? ""] ?? "done");
}

export const stepIndex = (id: OnboardingStepId | string) =>
  ONBOARDING_STEPS.findIndex((s) => s.id === onboardingStepOf(id));

/**
 * The onboarding's steps on the rail (ADR 0162, made four by docs/adr/doug-0042-onboarding-curto.md), web and phone:
 * the company (`name`: its name, what it does, its site or Instagram and, optionally, its files, on one screen), its
 * team (the Doug team, confirmed or trimmed), the plan (agentes.chat Cloud, only where the workspace waits for one),
 * connecting an AI and, last, inviting people (`people`: the web's team rail only). A personal workspace (ADR 0159)
 * has no company to describe: its name step is the purpose question. The phone lists neither the AI step, the people
 * step nor a personal path (`railState`'s `funnel`).
 */
export type RailStep = "name" | "team" | "plan" | "ai" | "people";
export const railSteps = (f: { plan: boolean; ai: boolean; personal: boolean; people?: boolean }): RailStep[] => [
  "name",
  "team",
  ...(f.plan ? (["plan"] as const) : []),
  ...(f.ai ? (["ai"] as const) : []),
  ...(f.people ? (["people"] as const) : []),
];

/**
 * The step to show, read from the workspace's data (it exists, says what it does, has a team, waits for its plan, its
 * team thinks, its people were invited), so a workspace left at any step resumes there, one left on a step that no
 * longer exists included; "open" once it is ready to open. `ai` and `people` say whether the rail has those steps.
 */
export function railStepAt(f: {
  created: boolean;
  context: boolean;
  team: boolean;
  waitsForPlan: boolean;
  personal: boolean;
  ai: boolean;
  thinks: boolean;
  people?: boolean;
  invited?: boolean;
}): RailStep | "open" {
  if (!f.created) return "name";
  // A company's step is answered by what it does (`context`), saved with its name on the same screen.
  if (!f.personal && !f.context) return "name";
  if (!f.team) return "team";
  if (f.waitsForPlan) return "plan";
  if (f.ai && !f.thinks) return "ai";
  return f.people && !f.invited ? "people" : "open";
}

/**
 * What the web's rail reads besides the workspace's data (ADR 0162, amended 2026-11-10 and 2026-11-11): whether every
 * agent thinks (`teamThinks`; undefined while that isn't known, read as not yet) and the furthest step the server
 * stored (`onboarding.step`), which answers what has no data of its own: a team step left with no agents ("agents"),
 * a plan step once shown ("plan", so the step stays on the rail, answered, after paying), a team's AI step left for
 * later ("ai") and its people invited ("team").
 */
export interface RailFunnel {
  thinks: boolean | undefined;
  passed: OnboardingStepId | string | undefined;
}

/**
 * Where an onboarding stands, web and phone: its steps, the one its data reaches, how many are answered, and the step
 * to show, which is one the person went back to (`picked`) while it stays answered, else the one reached. Before the
 * workspace exists only the server's billing says whether a plan step will come.
 *
 * `funnel` null (the phone) keeps the rail it has always had: no AI step, and a personal workspace (ADR 0159) has no
 * steps once it exists (it opens, its right hand's card holds the rest). With a funnel (the web, ADR 0162 amended
 * 2026-11-10) the rail ends on connecting an AI, answered once every agent thinks, and a personal workspace walks it
 * too. The team step is answered by agents made, or by leaving it with no agents (amended 2026-11-11). A team's rail
 * then ends on inviting people, after the AI step, which every agent thinking or "Connect later" answers; the
 * invitations sent answer it, and "Skip" finishes the onboarding.
 */
export function railState(f: {
  orgId: string | null;
  standing: OrgStanding | undefined;
  billingUrl: string | null | undefined;
  context: string;
  team: number;
  picked: RailStep | null;
  personal?: boolean;
  funnel: RailFunnel | null;
}) {
  const waitsForPlan = f.orgId ? billingHoldOf(f.standing) === "payment" : Boolean(f.billingUrl);
  const funnel = f.funnel;
  const personal = Boolean(f.personal);
  const passed = stepIndex(funnel?.passed ?? "workspace");
  const plan = stepIndex("plan");
  // A plan step shown once stays on the rail, answered, after paying; a server that never held the workspace has none.
  // Past it ("ai", "team"), only a server with billing showed it: a self-hosted one keeps none.
  const hasPlanStep =
    waitsForPlan || (funnel !== null && (passed === plan || (passed > plan && Boolean(f.billingUrl))));
  // Inviting people ends a team's rail on the web, never a personal workspace's nor the phone's.
  const people = funnel !== null && !personal;
  const steps = funnel
    ? railSteps({ plan: hasPlanStep, ai: true, personal, people })
    : railSteps({ plan: waitsForPlan, ai: false, personal: false });
  const at =
    !funnel && personal && f.orgId !== null
      ? "open"
      : railStepAt({
          created: f.orgId !== null,
          context: f.context.trim() !== "",
          // The step left with no agents ("agents") answers it.
          team: f.team > 0 || (funnel !== null && passed >= stepIndex("agents")),
          waitsForPlan,
          personal: funnel !== null && personal,
          ai: funnel !== null,
          // Every agent thinks, or a team left its AI step for later ("ai").
          thinks: funnel?.thinks === true || (people && passed >= stepIndex("ai")),
          people,
          invited: passed >= stepIndex("team"),
        });
  const reached = at === "open" ? steps.length : steps.indexOf(at);
  const back = f.picked ? steps.indexOf(f.picked) : -1;
  const step = back >= 0 && back < reached ? steps[back] : steps[Math.min(reached, steps.length - 1)];
  return {
    steps,
    at,
    reached,
    step: step ?? "name",
    index: steps.indexOf(step ?? "name"),
    waitsForPlan,
    hasPlanStep,
    /** Every agent thinks (the AI step answered by its data, not left for later). */
    thinks: funnel?.thinks === true,
  };
}

/**
 * The company step's answers (docs/adr/doug-0042-onboarding-curto.md): what it does (the business type tapped and its
 * sentence, `aboutContext`), its site or Instagram, and the names of the files attached to the Drive.
 */
export interface CompanyAnswers {
  business: BusinessType | null;
  line: string;
  site: string;
  files: readonly string[];
}

const FILES_JOINER = "; ";

/**
 * The company step's answers as the workspace's context, which every agent reads: what it does first, then a line for
 * the site or Instagram and one naming the files in the Drive, each under its own label so the step reads them back.
 */
export function companyContext(t: TFunction, a: CompanyAnswers) {
  const site = a.site.trim();
  const files = a.files.map((f) => f.trim()).filter(Boolean);
  return [
    aboutContext(t, a.business, a.line),
    site ? `${t("onboarding.company.siteLabel")}: ${site}` : "",
    files.length > 0 ? `${t("onboarding.company.filesLabel")}: ${files.join(FILES_JOINER)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The company step's answers read back from the workspace's context (`companyContext`). */
export function companyOf(t: TFunction, context: string): CompanyAnswers {
  const lines = context.trim().split("\n");
  const siteLabel = `${t("onboarding.company.siteLabel")}: `;
  const filesLabel = `${t("onboarding.company.filesLabel")}: `;
  let site = "";
  let files: string[] = [];
  // Its own lines come last, in either order; anything above them is what the company does.
  for (let last = lines.at(-1); last !== undefined && lines.length > 1; last = lines.at(-1)) {
    if (!site && last.startsWith(siteLabel)) site = last.slice(siteLabel.length).trim();
    else if (files.length === 0 && last.startsWith(filesLabel))
      files = last
        .slice(filesLabel.length)
        .split(FILES_JOINER)
        .map((f) => f.trim())
        .filter(Boolean);
    else break;
    lines.pop();
  }
  const about = aboutOf(t, lines.join("\n"));
  return { business: about.business, line: about.line, site, files };
}

/** What an agent does first, as the plan step lists it: its first routine, else its role. */
export const firstJob = (
  agent: Pick<Agent, "id" | "role">,
  routines: readonly Pick<Routine, "agentId" | "name">[] = [],
) => routines.find((r) => r.agentId === agent.id)?.name ?? agent.role;

/**
 * Where the workspace opens when the onboarding ends: #general, or its right hand's DM when the plan was left. A
 * personal workspace always opens in its right hand's DM, its card there (ADR 0159): its #general is out of sight.
 */
export const landingOf = (how: "paid" | "done" | "skipped", personal = false) =>
  personal || how === "skipped" ? "rightHand" : "general";
