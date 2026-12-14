import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, isNull, schema } from "@talos/db";
import { dougAgents, dougTemplateView, useDougTeam } from "../src";
import { agentInstructions, skillBodyOf } from "../src/doug-team/protected";
import { dougTeamTextsLoaded, setDougTeamTexts } from "../src/doug-team/texts";
import { giveRightHandSkills } from "../src/right-hand-defaults";
import { agentSkillByName, enabledSkills } from "../src/skills";
import { TEST_DOUG_TEAM_TEXTS } from "./doug-team-texts";
import { type Fixture, setup } from "./fixtures";

/*
 * A server whose texts lack some of the roster (the public image leaves skills out,
 * docs/adr/doug-0063-protected-house-material.md, addendum 2026-12-03): the rest of the team is made and works, nothing
 * points an agent at what isn't there.
 */

const GONE = "estudar-referencia";
const SCENE = "direcao-de-cena-ia";

function without(drop: { agents?: string[]; skills?: string[] }) {
  const agents: Record<string, string> = { ...TEST_DOUG_TEAM_TEXTS.agents };
  const skills: Record<string, string> = { ...TEST_DOUG_TEAM_TEXTS.skills };
  agents.sony = `${agents.sony}\n\nPara estudar um vídeo: \`${GONE}\`.`;
  skills["direcao-de-video"] = `${skills["direcao-de-video"]}\n\nCena que não existe: \`${SCENE}\`.`;
  for (const a of drop.agents ?? []) delete agents[a];
  for (const s of drop.skills ?? []) delete skills[s];
  return { agents, skills };
}

let f: Fixture;
afterEach(async () => {
  setDougTeamTexts(TEST_DOUG_TEAM_TEXTS);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const agentOf = async (handle: string) => {
  const [row] = await f.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.handle, handle), isNull(schema.agents.archivedAt)));
  if (!row) throw new Error(`no ${handle}`);
  return row;
};
const skillSlugs = async () =>
  (await f.db.select().from(schema.skills).where(eq(schema.skills.orgId, f.org.id))).map((s) => s.slug);
const listed = async (agentId: string) => (await enabledSkills(f.db, f.org.id, agentId)).map((s) => s.name);

describe("a server without some of the texts", () => {
  test("the gallery and the team hold what has a text: no skill made or given for the rest", async () => {
    setDougTeamTexts(without({ agents: ["joao"], skills: [GONE, SCENE] }));
    f = await setup({ rightHand: true });
    const view = await dougTemplateView({ db: f.db }, f.owner.id, f.org.id, "pt-BR");
    const roster = new Map(dougAgents().map((a) => [a.handle, a]));
    expect(view.members).toHaveLength(roster.size - 1);
    expect(view.members.map((m) => m.handle)).not.toContain("joao");
    for (const picked of Object.values(view.picks)) expect(picked).not.toContain("joao");
    const sonyRoster = roster.get("sony") as NonNullable<ReturnType<typeof roster.get>>;
    expect(view.members.find((m) => m.handle === "sony")?.skills).toBe(
      sonyRoster.skills.length - 2 + sonyRoster.thirdPartySkills.length,
    );

    // An app that still sends the whole roster gets the team of what is here.
    const made = await useDougTeam(deps(), f.owner.id, f.org.id, {
      handles: [...roster.keys()],
      locale: "pt-BR",
    });
    expect(made).toMatchObject({ state: "created", error: null });
    const slugs = await skillSlugs();
    expect(slugs).toContain("direcao-de-video");
    expect(slugs).not.toContain(GONE);
    expect(slugs).not.toContain(SCENE);
    await expect(agentOf("joao")).rejects.toThrow("no joao");

    const sony = await agentOf("sony");
    expect(await listed(sony.id)).toContain("direcao-de-video");
    // The text is not edited: a line after it says what isn't here, and only to who names it.
    expect(agentInstructions(sony)).toContain("## Skills this server doesn't have");
    expect(agentInstructions(sony).split("## Skills this server doesn't have")[1]).toContain(`\`${GONE}\``);
    expect(agentInstructions(await agentOf("rosa"))).not.toContain("Skills this server doesn't have");
    const video = await agentSkillByName(f.db, f.org.id, sony.id, "direcao-de-video");
    expect(skillBodyOf(video as NonNullable<typeof video>)).toContain(`The text above names \`${SCENE}\``);
  });

  test("a skill whose text left with an update is neither listed nor loaded, and is back when the text is", async () => {
    f = await setup({ rightHand: true });
    await useDougTeam(deps(), f.owner.id, f.org.id, { handles: ["sony"], locale: "pt-BR" });
    const sony = await agentOf("sony");
    expect(await listed(sony.id)).toContain(GONE);
    setDougTeamTexts(without({ skills: [GONE] }));
    expect(await listed(sony.id)).not.toContain(GONE);
    expect(await agentSkillByName(f.db, f.org.id, sony.id, GONE)).toBeNull();
    setDougTeamTexts(TEST_DOUG_TEAM_TEXTS);
    expect(await listed(sony.id)).toContain(GONE);
  });

  test("a team made without a skill doesn't get it when the text comes back", async () => {
    setDougTeamTexts(without({ skills: [GONE] }));
    f = await setup({ rightHand: true });
    await useDougTeam(deps(), f.owner.id, f.org.id, { handles: ["sony"], locale: "pt-BR" });
    setDougTeamTexts(TEST_DOUG_TEAM_TEXTS);
    expect(await listed((await agentOf("sony")).id)).not.toContain(GONE);
  });

  test("without the right hand's text the team is not offered; without a skill of its own it is given none", async () => {
    setDougTeamTexts(without({ agents: ["doug"], skills: ["resolver"] }));
    expect(dougTeamTextsLoaded()).toBe(false);
    f = await setup({ rightHand: true });
    await expect(useDougTeam(deps(), f.owner.id, f.org.id, {})).rejects.toMatchObject({
      code: "doug_team.unavailable",
    });
    const [hand] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, "right_hand")));
    expect(await giveRightHandSkills(f.db, f.org.id, (hand as NonNullable<typeof hand>).id)).toBe(0);
  });
});
