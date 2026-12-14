import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ApiError, type DougTeamTemplate, type DougTemplateMember, type TeamTemplate } from "@talos/client";
import {
  computerMembers,
  countText,
  dougOf,
  hasAgents,
  keptHandles,
  memberTree,
  newMembers,
  otherTemplates,
  rightHandMember,
  roleLine,
  stepFailedText,
  toggled,
} from "../../src/features/onboarding/logic";
import { translator } from "./fixtures";

/** The Doug team's onboarding screens on the phone (docs/adr/doug-0030-time-doug.md): their pure rules. */

const member = (handle: string, over: Partial<DougTemplateMember> = {}): DougTemplateMember => ({
  handle,
  name: handle.toUpperCase(),
  role: "Papel",
  line: "Linha",
  qg: null,
  channel: null,
  reportsTo: null,
  needsComputer: false,
  rightHand: false,
  routines: 0,
  skills: 0,
  ...over,
});

const MEMBERS = [
  member("doug", { rightHand: true }),
  member("rosa"),
  member("sony", { needsComputer: true }),
  member("mark", { qg: "trafego", channel: "qg-trafego" }),
  member("copywriter", { reportsTo: "mark" }),
  member("criativo", { reportsTo: "mark", needsComputer: true }),
  member("estrategista", { reportsTo: "mark" }),
  member("solto", { reportsTo: "ninguem" }),
];

const template = (id: string, members?: DougTemplateMember[]): TeamTemplate =>
  ({ id, name: id, sub: "", description: "", team: { agents: [] }, ...(members ? { members } : {}) }) as never;

test("the Doug template comes from the call with Doug; the other models are the gallery as it comes", () => {
  // The card apart (`?with=doug`), never in the gallery: its `members` are the agents to check.
  const doug = template("doug", MEMBERS) as DougTeamTemplate;
  expect(dougOf(doug)?.members).toHaveLength(MEMBERS.length);
  const gallery = [template("padaria"), template("loja")];
  expect(otherTemplates(gallery).map((x) => x.id)).toEqual(["padaria", "loja"]);
  // A server older than `?with=doug` may still list it: the old models leave it out either way.
  expect(otherTemplates([template("doug", MEMBERS), ...gallery]).map((x) => x.id)).toEqual(["padaria", "loja"]);
  // An older server (no Doug card, or one with no members) keeps the old step.
  expect(dougOf(null)).toBeNull();
  expect(dougOf(undefined)).toBeNull();
  expect(dougOf(template("doug", []) as DougTeamTemplate)).toBeNull();
});

test("who reports to whom: the HQ hangs from its manager, an unknown manager stays on the list", () => {
  const { top, under } = memberTree(MEMBERS);
  expect(top.map((m) => m.handle)).toEqual(["doug", "rosa", "sony", "mark", "solto"]);
  expect(under.get("mark")?.map((m) => m.handle)).toEqual(["copywriter", "criativo", "estrategista"]);
});

test("everyone starts checked, the right hand always stays, and the handles sent are the kept ones", () => {
  expect(keptHandles(MEMBERS, new Set())).toHaveLength(MEMBERS.length);
  // Unchecking the right hand does nothing: its check is fixed.
  expect(keptHandles(MEMBERS, new Set(["doug", "rosa", "criativo"]))).toEqual([
    "doug",
    "sony",
    "mark",
    "copywriter",
    "estrategista",
    "solto",
  ]);
  const unchecked = toggled(toggled(new Set(), "rosa"), "sony");
  expect([...unchecked]).toEqual(["rosa", "sony"]);
  expect([...toggled(unchecked, "rosa")]).toEqual(["sony"]);
});

test("a team of only the right hand isn't made: an agent besides it is needed", () => {
  expect(hasAgents(MEMBERS, ["doug"])).toBe(false);
  expect(hasAgents(MEMBERS, ["doug", "rosa"])).toBe(true);
});

test("the computer notice names only the kept agents that work on one", () => {
  expect(computerMembers(MEMBERS, keptHandles(MEMBERS, new Set())).map((m) => m.handle)).toEqual(["sony", "criativo"]);
  expect(computerMembers(MEMBERS, keptHandles(MEMBERS, new Set(["sony", "criativo"])))).toEqual([]);
});

test("a lost answer after the team is made reads `me` and the agents again, so a retry sees the team", () => {
  // The hook's own refusals (`onError`) read the same two the `onSuccess` reads after the team: each is counted in the
  // hook's body, so a retry sees the team instead of pressing again into a 409.
  const flow = readFileSync(new URL("../../src/features/onboarding/doug.tsx", import.meta.url), "utf8");
  const hook = flow.slice(flow.indexOf("export function useDougTeam"), flow.indexOf("/** A square check"));
  const meReads = [...hook.matchAll(/queryKey: keys\.me\b/g)].length;
  const agentReads = [...hook.matchAll(/queryKey: keys\.agents\(orgId\)/g)].length;
  // Once in `onSuccess`, once in `onError`.
  expect({ meReads, agentReads }).toEqual({ meReads: 2, agentReads: 2 });
  // No brand step any more (docs/adr/doug-0042-onboarding-curto.md): the flow finishes without asking to be held.
  const parent = readFileSync(new URL("../../src/features/onboarding/OnboardingFlow.tsx", import.meta.url), "utf8");
  expect(parent).not.toContain("brandStillWaits");
});

test("the API's refusals read in the person's language", async () => {
  const pt = await translator("pt-BR");
  const en = await translator("en");
  const refuse = (code: string) => new ApiError(400, code, "x");
  expect(stepFailedText(pt, refuse("brand.company_required"), "pt-BR")).toBe("Diga o nome da empresa.");
  expect(stepFailedText(en, refuse("brand.tone_required"), "en")).toBe(
    "Pick a tone of voice or write it in your own words.",
  );
  expect(stepFailedText(pt, new ApiError(409, "doug_team.made", "x"), "pt-BR")).toContain("Time Doug");
  expect(stepFailedText(pt, new ApiError(409, "onboarding.brand_pending", "x"), "pt-BR")).toContain("marca");
  // What isn't listed says only that it didn't save.
  expect(stepFailedText(pt, new Error("boom"), "pt-BR")).toBe(pt("mobile.onb.failed"));
});

test("the screens' words exist, with their plurals, in both languages", async () => {
  const pt = await translator("pt-BR");
  const en = await translator("en");
  expect(pt("mobile.dougOnb.membersTitle")).toBe("Quem entra no seu time?");
  expect(pt("mobile.dougOnb.count", { count: 1 })).toBe("1 agente");
  expect(pt("mobile.dougOnb.count", { count: 17 })).toBe("17 agentes");
  expect(en("mobile.dougOnb.count", { count: 1 })).toBe("1 agent");
  expect(en("mobile.dougOnb.more", { n: 6 })).toBe("+6 more in the HQ");
});

test("the count says the new agents and the Doug apart: it already exists and is never counted as new", async () => {
  const pt = await translator("pt-BR");
  const en = await translator("en");
  const adding = newMembers(MEMBERS, keptHandles(MEMBERS, new Set()));
  // Eight members, the DOUG among them: seven agents join, the right hand is named, not counted.
  expect(adding.map((m) => m.handle)).toEqual([
    "rosa",
    "sony",
    "mark",
    "copywriter",
    "criativo",
    "estrategista",
    "solto",
  ]);
  expect(rightHandMember(MEMBERS)?.name).toBe("DOUG");
  const count = countText(pt, adding.length, "DOUG");
  expect(count).toBe("7 agentes novos + o DOUG");
  expect(en("mobile.dougOnb.countNew", { count: 1, name: "DOUG" })).toBe("1 new agent + DOUG");
  // One: the singular form, not "1 agentes".
  expect(pt("mobile.dougOnb.countNew", { count: 1, name: "DOUG" })).toBe("1 agente novo + o DOUG");
  // A template that names no right hand counts alone, as before.
  expect(countText(pt, 3, null)).toBe("3 agentes");
  expect(rightHandMember([member("a"), member("b")])).toBeNull();
});

test("a role shows only when it says more than the name: a Copywriter named for its role says it once", () => {
  expect(roleLine({ name: "ROSA", role: "Diretora de arte" })).toBe("Diretora de arte");
  expect(roleLine({ name: "Copywriter", role: "Copywriter" })).toBeNull();
  // Case and the outside spaces don't make a difference two: the same words twice are still the same words.
  expect(roleLine({ name: "Estrategista", role: " estrategista " })).toBeNull();
  // The right hand's fixed check is its own tag row now, not a third "·" on the role's (a dense chain).
  const source = readFileSync(new URL("../../src/features/onboarding/doug.tsx", import.meta.url), "utf8");
  expect(source).toContain("{m.rightHand && !small ? (");
  expect(source).toContain('t("mobile.dougOnb.fixed")');
  // No three-part "·" chain in a row's line: the role then the fixed mark, in one string.
  expect(source).not.toMatch(/m\.role\} · /);
  expect(source).not.toMatch(/· \$\{t\(/);
});

test("on the phone, announcing a count and a failure is a function of iOS only: nothing fires on Android", () => {
  // The screen reads `Platform.OS` and calls `AccessibilityInfo.announceForAccessibility` where it is "ios"; the rule
  // the test can hold without a renderer is that the source asks the platform before it speaks.
  const source = readFileSync(new URL("../../src/features/onboarding/doug.tsx", import.meta.url), "utf8");
  expect(source).toContain('if (Platform.OS !== "ios") return;');
  expect(source).toContain("AccessibilityInfo.announceForAccessibility(count)");
  expect(source).toContain("AccessibilityInfo.announceForAccessibility(failed)");
});

test("small lines reach a finger's 44: the HQ's more, a company file's remove", () => {
  // What the screens draw without the kit (`more`, a file's remove) carries its own slop.
  const source = readFileSync(new URL("../../src/features/onboarding/doug.tsx", import.meta.url), "utf8");
  expect(source).toContain("hitSlop={8}"); // "Ver mais/menos", a 32-point line
  const company = readFileSync(new URL("../../src/features/onboarding/steps.tsx", import.meta.url), "utf8");
  expect(company).toContain("hitSlop={12}"); // a file's remove, a 16-point icon
});

test("these two screens' own style sheets hold to the review's rules: no boxShadow, no absolute, no unguarded global", () => {
  // Only the two files of this change are read: what a row draws through the kit (`AgentAvatar`, `AuthField`,
  // `OptionTile`, `Button`) is the kit's, with its own plate and shadow, and this test says nothing about it.
  const files = ["doug.tsx", "logic.ts"];
  for (const name of files) {
    const source = readFileSync(new URL(`../../src/features/onboarding/${name}`, import.meta.url), "utf8");
    expect({ name, boxShadow: /boxShadow/.test(source) }).toEqual({ name, boxShadow: false });
    // Hermes has no `crypto`, `TextEncoder`, `TextDecoder`, `Buffer` or `structuredClone` of its own.
    expect({ name, globals: /\b(crypto|TextEncoder|TextDecoder|Buffer|structuredClone)\b/.test(source) }).toEqual({
      name,
      globals: false,
    });
    // One column draws the rows and their spacing: nothing is placed absolutely over another piece.
    expect({ name, absolute: /position:\s*"absolute"/.test(source) }).toEqual({ name, absolute: false });
  }
});
