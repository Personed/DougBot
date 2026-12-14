import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { archiveAgent, createAgent, NEW_AGENT_DEFAULTS } from "../src/agents";
import { getXReplies, setUpXReplies, turnOffXReplies, X_AGENT } from "../src/x-replies";
import { addMember, everyoneWithout, type Fixture, setup } from "./fixtures";

/** Replies on X that call TALOS (docs/adr/doug-0148-x-replies.md): the workspace's X agent. */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

describe("replies on X", () => {
  test("setting up makes the X agent once, with its instructions, and every member reads it", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Ana");
    expect(await getXReplies(f.db, member.id, f.org.id)).toEqual({
      agent: null,
      handles: ["talosapp"],
      canSetUp: true,
    });

    const view = await setUpXReplies(f.db, f.owner.id, f.org.id);
    expect(view.agent).toMatchObject({ name: "X", handle: "x-agent" });
    const [agent] = await f.db
      .select()
      .from(schema.agents)
      .where(eq(schema.agents.id, view.agent?.id ?? ""));
    expect(agent?.instructions).toBe(X_AGENT.instructions);
    expect(agent?.instructions).toContain("never post");

    // Again: the same agent, nothing new.
    const again = await setUpXReplies(f.db, member.id, f.org.id);
    expect(again.agent?.id).toBe(view.agent?.id);
    expect((await f.db.select().from(schema.agents).where(eq(schema.agents.name, "X"))).length).toBe(1);
    expect((await getXReplies(f.db, member.id, f.org.id)).agent?.id).toBe(view.agent?.id);

    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "organization.x_replies"));
    expect(audit).toHaveLength(1);
  });

  test("a taken @x-agent gets a free handle; an archived X agent is made again", async () => {
    f = await setup();
    await createAgent(f.db, f.owner.id, f.org.id, { name: "Xavier", handle: "x-agent" }, NEW_AGENT_DEFAULTS);
    const view = await setUpXReplies(f.db, f.owner.id, f.org.id);
    expect(view.agent?.handle).not.toBe("x-agent");
    expect(view.agent?.handle.startsWith("x")).toBe(true);

    await archiveAgent(f.db, f.owner.id, f.org.id, view.agent?.id ?? "");
    expect((await getXReplies(f.db, f.owner.id, f.org.id)).agent).toBeNull();
    const made = await setUpXReplies(f.db, f.owner.id, f.org.id);
    expect(made.agent?.id).not.toBe(view.agent?.id);
  });

  test("only who creates agents sets it up or turns it off; off keeps the agent", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    await everyoneWithout(f.db, f.org.id, "create_agents");
    expect((await getXReplies(f.db, member.id, f.org.id)).canSetUp).toBe(false);
    await expect(setUpXReplies(f.db, member.id, f.org.id)).rejects.toThrow();

    const view = await setUpXReplies(f.db, f.owner.id, f.org.id);
    await expect(turnOffXReplies(f.db, member.id, f.org.id)).rejects.toThrow();
    expect((await turnOffXReplies(f.db, f.owner.id, f.org.id)).agent).toBeNull();
    const [agent] = await f.db
      .select()
      .from(schema.agents)
      .where(eq(schema.agents.id, view.agent?.id ?? ""));
    expect(agent?.archivedAt).toBeNull();
  });
});
