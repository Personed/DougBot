/**
 * A self-hosted server has no Doug team texts (docs/adr/doug-0063-protected-house-material.md §5): every business the
 * gallery shows still makes a team.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  BUSINESS_TEMPLATES,
  dougTemplateView,
  listTeamTemplates,
  RIGHT_HAND,
  undoTeam,
  useDougTeam,
  useTeamTemplate,
} from "../src";
import { DOUG_RIGHT_HAND, dougAgents } from "../src/doug-team";
import { protectHouseMaterial } from "../src/doug-team/protected";
import { dougTeamTexts, setDougTeamTexts } from "../src/doug-team/texts";
import { giveRightHandSkills } from "../src/right-hand-defaults";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
const texts = dougTeamTexts();
beforeEach(() => setDougTeamTexts(null));
afterEach(async () => {
  setDougTeamTexts(texts);
  await f?.close();
});

describe("a server that starts having the texts (the image carries them)", () => {
  test("offers the whole Doug team, makes its 19 agents, and leaves the teams made before as they were", async () => {
    f = await setup({ rightHand: true });
    const deps = { db: f.db, pubsub: f.pubsub };
    const before = await useTeamTemplate(deps, f.owner.id, f.org.id, BUSINESS_TEMPLATES[0], "pt-BR");
    expect(before.state).toBe("created");
    const generic = async () =>
      (await f.db.select().from(schema.agents).where(eq(schema.agents.orgId, f.org.id)))
        .filter((a) => !a.builtin)
        .map((a) => ({ id: a.id, handle: a.handle, instructions: a.instructions, house: a.houseTemplate }))
        .sort((a, b) => a.id.localeCompare(b.id));
    const made = await generic();
    expect(made.length).toBeGreaterThan(1);

    // The new version boots with the texts: the same database, the steps the boot runs.
    setDougTeamTexts(texts);
    await protectHouseMaterial(f.db);
    expect(await generic()).toEqual(made);

    const doug = await dougTemplateView({ db: f.db }, f.owner.id, f.org.id, "pt-BR");
    expect(doug.name).toBe("Time Doug");
    expect(doug.members).toHaveLength(dougAgents().length);
    const used = await useDougTeam(deps, f.owner.id, f.org.id, { locale: "pt-BR" });
    expect({ state: used.state, error: used.error }).toEqual({ state: "created", error: null });
    const after = await generic();
    expect(after.filter((a) => made.some((m) => m.id === a.id))).toEqual(made);
    // 18 new agents, and the DOUG as the right hand's role: the 19 of the material.
    const team = after.filter((a) => a.house);
    expect(team).toHaveLength(dougAgents().length - 1);
    expect(new Set(team.map((a) => a.house))).toEqual(
      new Set(
        dougAgents()
          .map((t) => t.handle)
          .filter((h) => h !== DOUG_RIGHT_HAND),
      ),
    );
    expect(team.every((a) => a.instructions === "")).toBe(true);
    const [settings] = await f.db
      .select()
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, f.org.id));
    expect(settings?.dougTeam).not.toBeNull();
  }, 120_000);
});

describe("business templates without the Doug team's texts", () => {
  test("the right hand is given no house skill that would open empty", async () => {
    f = await setup({ rightHand: true });
    const hands = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, RIGHT_HAND));
    expect(await giveRightHandSkills(f.db, f.org.id, hands[0]?.id ?? "")).toBe(0);
  });

  test("each card lists a real team and creating it works", async () => {
    f = await setup({ rightHand: true });
    const gallery = await listTeamTemplates({ db: f.db }, f.owner.id, f.org.id, "pt-BR");
    expect(gallery.map((t) => t.id)).toEqual([...BUSINESS_TEMPLATES]);
    for (const t of gallery) {
      expect(t.team.agents.length).toBeGreaterThan(1);
      expect(t.sub).toBe(t.team.agents.map((a) => a.role).join(" · "));
    }
    for (const id of BUSINESS_TEMPLATES) {
      const used = await useTeamTemplate({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id, "pt-BR");
      expect({ id, state: used.state, error: used.error }).toEqual({ id, state: "created", error: null });
      const made = await f.db.select().from(schema.agents).where(eq(schema.agents.orgId, f.org.id));
      expect(made.filter((a) => !a.builtin && !a.archivedAt).every((a) => !a.houseTemplate)).toBe(true);
      await undoTeam({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, used.messageId);
    }
  }, 120_000);
});
