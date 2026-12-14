import { describe, expect, test } from "bun:test";
import type { TFunction } from "i18next";
import type { AiStatus, OrgStanding } from "../src/api/types";
import { teamThinks } from "../src/lib/no-ai";
import {
  companyContext,
  companyOf,
  firstJob,
  landingOf,
  ONBOARDING_STEPS,
  onboardingStepOf,
  type RailStep,
  railState,
  railStepAt,
  railSteps,
  stepIndex,
} from "../src/lib/onboarding";
import { aboutContext, aboutOf, templateFor } from "../src/lib/team-plan";

describe("the onboarding's rail (ADR 0162, four steps since docs/adr/doug-0042-onboarding-curto.md)", () => {
  test("the company, its team, the plan for a first plan, the AI on the web's rail, the people on a team's", () => {
    expect(railSteps({ plan: true, ai: false, personal: false })).toEqual(["name", "team", "plan"]);
    expect(railSteps({ plan: false, ai: false, personal: false })).toEqual(["name", "team"]);
    expect(railSteps({ plan: false, ai: true, personal: true })).toEqual(["name", "team", "ai"]);
    // A company on a server with no billing: the four steps the owner asked for.
    expect(railSteps({ plan: false, ai: true, personal: false, people: true })).toEqual([
      "name",
      "team",
      "ai",
      "people",
    ]);
    expect(railSteps({ plan: true, ai: true, personal: false, people: true })).toEqual([
      "name",
      "team",
      "plan",
      "ai",
      "people",
    ]);
  });

  test("the step comes from the workspace's own data, so a workspace left at any step resumes there", () => {
    const at = (f: Partial<Parameters<typeof railStepAt>[0]>) =>
      railStepAt({
        created: true,
        context: true,
        team: true,
        waitsForPlan: false,
        personal: false,
        ai: false,
        thinks: false,
        ...f,
      });
    expect(at({ created: false, context: false, team: false })).toBe("name");
    // Made, with nothing said about what it does: the company's step again, its name kept.
    expect(at({ context: false, team: false })).toBe("name");
    expect(at({ team: false })).toBe("team");
    expect(at({ waitsForPlan: true })).toBe("plan");
    expect(at({})).toBe("open");
    expect(at({ ai: true })).toBe("ai");
    expect(at({ ai: true, waitsForPlan: true })).toBe("plan");
    expect(at({ ai: true, thinks: true })).toBe("open");
    expect(at({ ai: true, thinks: true, people: true })).toBe("people");
    expect(at({ ai: true, thinks: true, people: true, invited: true })).toBe("open");
    // A personal workspace is never asked what it does.
    expect(at({ personal: true, context: false, team: false })).toBe("team");
  });

  test("the phone: the company, its team and the plan, no AI or people step", () => {
    const base = {
      orgId: "o1",
      standing: undefined,
      billing: false,
      context: "",
      team: 0,
      picked: null,
      funnel: null,
    };
    expect(railState({ ...base, orgId: null, billing: true })).toMatchObject({
      steps: ["name", "team", "plan"],
      step: "name",
      reached: 0,
    });
    const held = { ...base, standing: { state: "hold", reason: "payment" } as OrgStanding };
    expect(railState(held)).toMatchObject({ at: "name", step: "name", index: 0 });
    expect(railState({ ...held, context: "Loja online" })).toMatchObject({ at: "team", index: 1 });
    expect(railState({ ...held, context: "Loja online", team: 3 })).toMatchObject({ at: "plan", index: 2 });
    expect(railState({ ...held, context: "Loja online", team: 3, picked: "name" })).toMatchObject({
      step: "name",
      reached: 2,
    });
    // Only an answered step can be gone back to.
    expect(railState({ ...held, context: "Loja online", picked: "plan" }).step).toBe("team");
    expect(railState({ ...base, context: "Agência", team: 2 })).toMatchObject({ at: "open", reached: 2 });
    // The phone's personal workspace opens once made (ADR 0159).
    expect(railState({ ...base, personal: true }).at).toBe("open");
  });

  test("the web's funnel: the AI step after the team, the people last, each answered by the data or the saved step", () => {
    const funnel = { thinks: false, passed: "workspace" as const };
    const base = {
      orgId: "o1",
      standing: undefined,
      billing: false,
      context: "Loja online",
      team: 3,
      picked: null,
      funnel,
    };
    const four: RailStep[] = ["name", "team", "ai", "people"];
    expect(railState(base)).toMatchObject({ steps: four, at: "ai", step: "ai", index: 2 });
    expect(railState({ ...base, funnel: { thinks: true, passed: "workspace" } })).toMatchObject({
      at: "people",
      index: 3,
    });
    expect(railState({ ...base, funnel: { thinks: undefined, passed: "workspace" } }).at).toBe("ai");
    // "Connect later" ("ai"): on to the people; the invitations sent ("team"): it opens.
    expect(railState({ ...base, funnel: { thinks: false, passed: "ai" } }).at).toBe("people");
    expect(railState({ ...base, funnel: { thinks: false, passed: "team" } }).at).toBe("open");
    // The team step left with no agents ("agents") answers it.
    expect(railState({ ...base, team: 0, funnel: { thinks: false, passed: "agents" } }).at).toBe("ai");
    expect(railState({ ...base, team: 0 }).at).toBe("team");
    // Waiting for its first plan: the plan step, which stays on the rail once shown ("plan") and paid.
    const payment = { state: "hold", reason: "payment" } as OrgStanding;
    expect(railState({ ...base, standing: payment })).toMatchObject({
      steps: ["name", "team", "plan", "ai", "people"],
      at: "plan",
      hasPlanStep: true,
    });
    expect(railState({ ...base, funnel: { thinks: false, passed: "plan" } })).toMatchObject({
      steps: ["name", "team", "plan", "ai", "people"],
      at: "ai",
      reached: 3,
    });
    // A server with billing that never held the workspace: no plan step.
    expect(railState({ ...base, billing: true }).steps).toEqual(four);
    // A personal workspace ends on the AI step, with no people.
    expect(railState({ ...base, context: "", team: 0, personal: true, funnel })).toMatchObject({
      steps: ["name", "team", "ai"],
      at: "team",
    });
  });

  test("a workspace left on a step that no longer exists resumes on the one that took its place", () => {
    // The stored names the nine-step onboarding used.
    expect(onboardingStepOf("context")).toBe("workspace");
    expect(onboardingStepOf("import")).toBe("workspace");
    expect(onboardingStepOf("brand")).toBe("agents");
    expect(onboardingStepOf("computer")).toBe("plan");
    expect(onboardingStepOf("ai")).toBe("ai");
    expect(onboardingStepOf("nonsense")).toBe("done");
    expect(ONBOARDING_STEPS.map((s) => s.id)).toEqual(["workspace", "agents", "plan", "ai", "team", "done"]);
    expect(stepIndex("computer")).toBe(stepIndex("plan"));
    const base = { orgId: "o1", standing: undefined, billing: false, team: 0, picked: null };
    const at = (passed: string, context: string, team = 0) =>
      railState({ ...base, context, team, funnel: { thinks: false, passed } }).at;
    // Left on what it does ("context"): the company's step, never stuck on a screen that's gone.
    expect(at("context", "")).toBe("name");
    // Left on the old import ("import"), with what it does said: the team step.
    expect(at("import", "Loja online")).toBe("team");
    // Left on the brand ("brand"), its team made: the AI step; the brand is asked in the Doug's conversation.
    expect(at("brand", "Loja online", 15)).toBe("ai");
    // Left on the plan step once shown ("computer"), paid: still on the rail, answered, then the AI.
    expect(
      railState({ ...base, context: "Loja online", team: 3, funnel: { thinks: false, passed: "computer" } }),
    ).toMatchObject({
      steps: ["name", "team", "plan", "ai", "people"],
      at: "ai",
    });
  });

  test("the company step's answers are saved in the context and read back, its own lines last", () => {
    const words: Record<string, string> = {
      "teamPlan.business.store": "Loja online",
      "onboarding.company.siteLabel": "Site ou Instagram",
      "onboarding.company.filesLabel": "Arquivos da empresa no Drive",
    };
    const t = ((key: string) => words[key] ?? key) as TFunction;
    const answers = {
      business: "store" as const,
      line: "Pães de fermentação natural",
      site: " @aurora ",
      files: ["cardapio.pdf", "precos.xlsx"],
    };
    const context = companyContext(t, answers);
    expect(context).toBe(
      "Loja online · Pães de fermentação natural\nSite ou Instagram: @aurora\nArquivos da empresa no Drive: cardapio.pdf; precos.xlsx",
    );
    expect(companyOf(t, context)).toEqual({ ...answers, site: "@aurora" });
    // Only what was said: no site, no files.
    expect(companyContext(t, { business: "store", line: "", site: "", files: [] })).toBe("Loja online");
    expect(companyOf(t, "Loja online")).toEqual({ business: "store", line: "", site: "", files: [] });
    // A context written by hand in Configurações stays the sentence it is.
    expect(companyOf(t, "Fazemos pão\ncom amor")).toEqual({
      business: null,
      line: "Fazemos pão\ncom amor",
      site: "",
      files: [],
    });
  });

  test("the AI step's answer: every agent thinks, read only from a status that lists them all", () => {
    const status = (states: Record<string, AiStatus["agents"][number]["state"]>): AiStatus => ({
      any: Object.values(states).some((s) => s !== "no_ai"),
      agents: Object.entries(states).map(([agentId, state]) => ({ agentId, state })),
    });
    // Waiting for its computer still thinks.
    expect(teamThinks(["doug", "nina"], status({ doug: "ready", nina: "waiting" }))).toBe(true);
    expect(teamThinks(["doug", "nina"], status({ doug: "ready", nina: "no_ai" }))).toBe(false);
    // Not read yet, or read before an agent was made: no answer, so the page waits for a fresh read.
    expect(teamThinks(["doug"], undefined)).toBeUndefined();
    expect(teamThinks(["doug", "nina"], status({ doug: "ready" }))).toBeUndefined();
    expect(teamThinks([], status({}))).toBe(false);
  });

  test("the plan step says what each agent does first: its first routine, else its role", () => {
    const iara = { id: "a1", role: "Atendimento" };
    expect(firstJob(iara, [{ agentId: "a2", name: "Posts da semana" }])).toBe("Atendimento");
    expect(firstJob(iara, [{ agentId: "a1", name: "Resumir o que ficou sem resposta" }])).toBe(
      "Resumir o que ficou sem resposta",
    );
    expect(firstJob(iara)).toBe("Atendimento");
  });

  test("step 2's type and sentence are saved together and read back, on any device", () => {
    const words: Record<string, string> = {
      "teamPlan.business.store": "Loja online",
      "teamPlan.business.clinic": "Clínica ou consultório",
    };
    const t = ((key: string) => words[key] ?? key) as TFunction;
    expect(aboutContext(t, "clinic", " Atendemos com hora marcada ")).toBe(
      "Clínica ou consultório · Atendemos com hora marcada",
    );
    expect(aboutContext(t, "store", "")).toBe("Loja online");
    expect(aboutContext(t, "other", "Roupas sob medida")).toBe("Roupas sob medida");
    expect(aboutContext(t, null, "")).toBe("");
    expect(aboutOf(t, "Clínica ou consultório · Atendemos com hora marcada")).toEqual({
      business: "clinic",
      line: "Atendemos com hora marcada",
    });
    expect(aboutOf(t, "Loja online")).toEqual({ business: "store", line: "" });
    // A sentence alone (Outra coisa, or written in Configurações): no type, the whole sentence.
    expect(aboutOf(t, "Lojas online de roupas")).toEqual({ business: null, line: "Lojas online de roupas" });
  });

  test("the team step's template: the one picked, else the business's, else the first", () => {
    const list = [{ id: "agency" }, { id: "store" }];
    expect(templateFor(list, null, "store")?.id).toBe("store");
    expect(templateFor(list, "agency", "store")?.id).toBe("agency");
    expect(templateFor(list, null, "other")?.id).toBe("agency");
    expect(templateFor(list, null, null)?.id).toBe("agency");
    expect(templateFor([], null, "store")).toBeUndefined();
  });

  test("where it opens: #general once paid or done, its right hand's DM when the plan was left", () => {
    expect(landingOf("paid")).toBe("general");
    expect(landingOf("done")).toBe("general");
    expect(landingOf("skipped")).toBe("rightHand");
  });
});
