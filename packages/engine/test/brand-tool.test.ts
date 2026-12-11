import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  brandMissing,
  createBrandToolSource,
  getBrand,
  openPersonAgentDm,
  postPersonMessage,
  rightHandId,
  rightHandPrompt,
  saveOnboarding,
  type ToolContext,
  useDougTeam,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/*
 * The brand asked for in the Doug's conversation (docs/adr/doug-0042-onboarding-curto.md): no screen of the onboarding
 * asks for it any more, so the Doug asks and saves it with `save_brand`, as the person, while the team has none.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** A workspace with the Doug team, its onboarding finished the way the apps finish it now: with no brand. */
async function dougTeam() {
  f = await setup({ rightHand: true });
  await f.db.update(schema.organizations).set({ onboardedAt: null }).where(eq(schema.organizations.id, f.org.id));
  await useDougTeam({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { handles: ["doug", "rosa"] });
  // No `holdBrand`: it finishes, the brand still to come.
  expect(await saveOnboarding(f.db, f.owner.id, f.org.id, { finished: true })).toMatchObject({ finished: true });
}

/** A run of the Doug for `userId`, from their message in its DM. */
async function dougRun(userId: string, body = "Oi") {
  const doug = (await rightHandId(f.db, f.org.id)) as string;
  const dm = await openPersonAgentDm(f.db, f.org.id, userId, doug);
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, dm.id, { body });
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.orgId, f.org.id), eq(schema.agentRuns.triggerMessageId, message.id)));
  if (!run) throw new Error("no run");
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: doug,
    runId: run.id,
    channelId: dm.id,
    threadRootId: message.id,
    triggerMessageId: message.id,
  };
  return { doug, ctx };
}

describe("save_brand, the Doug's", () => {
  test("listed to the Doug alone, in a person's run, for who manages the agents, while the team has no brand", async () => {
    await dougTeam();
    const source = createBrandToolSource({ pubsub: f.pubsub });
    const owner = await dougRun(f.owner.id);
    expect((await source.tools(owner.ctx)).map((t) => t.name)).toEqual(["save_brand"]);
    // Another agent, a routine's run, or a member who can't write a skill: no tool.
    const [rosa] = await f.db
      .select({ id: schema.agents.id })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.handle, "rosa")));
    expect(await source.tools({ ...owner.ctx, agentId: rosa?.id ?? "" })).toEqual([]);
    expect(await source.tools({ ...owner.ctx, background: true })).toEqual([]);
    const member = await addMember(f.db, f.org.id, "member", "bia");
    expect(await source.tools((await dougRun(member.id)).ctx)).toEqual([]);
  });

  test("saves what the person said as the brand, and then the tool and the prompt's question go", async () => {
    await dougTeam();
    const source = createBrandToolSource({ pubsub: f.pubsub });
    const { ctx, doug } = await dougRun(f.owner.id);
    const [tool] = await source.tools(ctx);
    if (!tool) throw new Error("no tool");
    // What's missing goes back to the model, to ask again: a tone is required.
    const missing = await tool.execute({ company: "Padaria Aurora" }, ctx);
    expect(missing.isError).toBe(true);
    expect(await brandMissing(f.db, f.org.id)).toBe(true);
    const prompt = () =>
      rightHandPrompt(
        { db: f.db },
        { orgId: f.org.id, agent: { id: doug, name: "Doug", handle: "doug" }, personId: f.owner.id, inDm: true },
      );
    // The Doug asks for it in the conversation, never sending the person to a screen.
    expect(await prompt()).toContain("save it with save_brand");
    const saved = await tool.execute(
      { company: "Padaria Aurora", tones: ["proximo"], tone: "Fala como vizinho", instagram: "@aurora" },
      ctx,
    );
    expect(saved.isError).toBeFalsy();
    const brand = await getBrand(f.db, f.owner.id, f.org.id);
    expect(brand.brand).toMatchObject({
      company: "Padaria Aurora",
      tones: ["proximo"],
      tone: "Fala como vizinho",
      instagram: "@aurora",
    });
    // Written as the person, as `PUT …/brand` writes it.
    const [audit] = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.targetId, brand.skillId ?? "")));
    expect(audit?.actorId).toBe(f.owner.id);
    expect(await brandMissing(f.db, f.org.id)).toBe(false);
    expect(await source.tools(ctx)).toEqual([]);
    expect(await prompt()).not.toContain("The workspace has no brand yet");
  });
});
