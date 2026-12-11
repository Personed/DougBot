import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { createAgent, NEW_AGENT_DEFAULTS } from "../src/agents";
import { portalAuthorOf } from "../src/approval-portal";
import { createArtifact } from "../src/artifacts";
import { openPersonAgentDm } from "../src/dms";
import { loopPersonOf, newVersionLine, tellNewVersionUp } from "../src/portal-loop";
import { addMember, type Fixture, setup } from "./fixtures";

// The client's change goes to the agent that made the art and comes back to its person in private
// (docs/adr/doug-0105-client-portal-loop.md).

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const page = (title: string) => ({ title, content: { kind: "html", html: `<p>${title}</p>` } });

describe("who made a post's files", () => {
  test("the agent that made the first of them, in the post's order; a person's file names nobody", async () => {
    f = await setup();
    const fx = f;
    const max = await createAgent(fx.db, fx.owner.id, fx.org.id, { name: "Max", handle: "max" }, NEW_AGENT_DEFAULTS);
    const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, max.id);
    const byPerson = await createArtifact(
      fx.artifactDeps,
      { type: "person", userId: fx.owner.id },
      fx.org.id,
      page("a"),
    );
    const byMax = await createArtifact(
      fx.artifactDeps,
      { type: "agent", agentId: max.id, channelId: dm.id },
      fx.org.id,
      page("b"),
    );
    const byDev = await createArtifact(
      fx.artifactDeps,
      { type: "agent", agentId: fx.agent.id, channelId: dm.id },
      fx.org.id,
      page("c"),
    );
    expect(await portalAuthorOf(fx.db, fx.org.id, [byPerson.id, byMax.id, byDev.id])).toBe("max");
    expect(await portalAuthorOf(fx.db, fx.org.id, [byDev.id, byMax.id])).toBe("dev");
    expect(await portalAuthorOf(fx.db, fx.org.id, [byPerson.id])).toBeNull();
    expect(await portalAuthorOf(fx.db, fx.org.id, ["not-an-id"])).toBeNull();
    // Another workspace's id names nobody here.
    expect(await portalAuthorOf(fx.db, "00000000-0000-4000-8000-000000000000", [byMax.id])).toBeNull();
  });
});

describe("the private line once the new version is up", () => {
  test("goes to the agent's owner, from the agent, in their private conversation, and wakes nobody", async () => {
    f = await setup();
    const fx = f;
    const max = await createAgent(fx.db, fx.owner.id, fx.org.id, { name: "Max", handle: "max" }, NEW_AGENT_DEFAULTS);
    const message = await tellNewVersionUp(
      { db: fx.db, pubsub: fx.pubsub },
      {
        orgId: fx.org.id,
        agentId: max.id,
        runChannelId: "task-thread",
        behind: null,
        clientName: "Juliana",
        title: "Carrossel de verão",
        version: 2,
        link: "https://example.com/p/x",
        note: "Troquei a foto do slide 3.",
      },
    );
    expect(message).not.toBeNull();
    const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, max.id);
    expect(message?.channelId).toBe(dm.id);
    expect(message).toMatchObject({ authorType: "agent", authorAgentId: max.id });
    expect(message?.body).toContain("Juliana");
    expect(message?.body).toContain("V2");
    expect(message?.body).toContain("Troquei a foto do slide 3.");
    const runs = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.channelId, dm.id));
    expect(runs).toHaveLength(0);
  });

  test("nothing is written when the run is already in that private conversation", async () => {
    f = await setup();
    const fx = f;
    const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, fx.agent.id);
    const message = await tellNewVersionUp(
      { db: fx.db },
      {
        orgId: fx.org.id,
        agentId: fx.agent.id,
        runChannelId: dm.id,
        behind: fx.owner.id,
        clientName: "Juliana",
        title: "Post",
        version: 2,
        link: null,
        note: null,
      },
    );
    expect(message).toBeNull();
    const said = await fx.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, fx.org.id), eq(schema.messages.channelId, dm.id)));
    expect(said).toHaveLength(0);
  });

  test("an agent with no owner tells the person its run works for, else the workspace's owner", async () => {
    f = await setup();
    const fx = f;
    const bia = await addMember(fx.db, fx.org.id, "member", "bia");
    await fx.db.update(schema.agents).set({ ownerUserId: null }).where(eq(schema.agents.id, fx.agent.id));
    expect((await loopPersonOf(fx.db, fx.org.id, fx.agent.id, bia.id))?.userId).toBe(bia.id);
    expect((await loopPersonOf(fx.db, fx.org.id, fx.agent.id, null))?.userId).toBe(fx.owner.id);
    await fx.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, fx.agent.id));
    expect((await loopPersonOf(fx.db, fx.org.id, fx.agent.id, fx.owner.id))?.userId).toBe(bia.id);
  });

  test("in the person's language", () => {
    const up = {
      orgId: "o",
      agentId: "a",
      runChannelId: "c",
      behind: null,
      clientName: "Juliana",
      title: "Post",
      version: 3,
      link: "https://x",
      note: null,
    };
    expect(newVersionLine("pt-BR", up)).toBe(
      'Juliana pediu ajuste em "Post". Já fiz e mandei a nova versão V3 para aprovar. https://x',
    );
    expect(newVersionLine("en", up)).toContain("It's done");
  });
});
