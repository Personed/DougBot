import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  type CarryDeps,
  type ConnectorDeps,
  createOrganization,
  joinTwin,
  linkTwins,
  saveSkill,
  setAgentSkills,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());
const connectorsOf = (fx: Fixture): ConnectorDeps => ({
  db: fx.db,
  keyWrappers: [fx.keyWrapper],
  publicUrl: "https://chat.example.com",
  oauthApps: {},
});
const skillDeps = (fx: Fixture) => ({ db: fx.db, blobs: fx.artifactDeps.blobs });
const carryOf = (fx: Fixture): CarryDeps => ({ connectors: connectorsOf(fx), skills: () => skillDeps(fx) });

test("a person's join runs the twin sync as the system on their behalf, never as the group's creator", async () => {
  f = await setup();
  const { organization: second } = await createOrganization(f.db, f.owner.id, { name: "Second" });
  const mk = async (orgId: string, owner: string) => {
    const [a] = await f.db
      .insert(schema.agents)
      .values({
        orgId,
        name: f.agent.name,
        handle: f.agent.handle,
        role: f.agent.role,
        instructions: f.agent.instructions,
        model: f.agent.model,
        ownerUserId: owner,
      })
      .returning();
    return a!;
  };
  const copy2 = await mk(second.id, f.owner.id);
  await linkTwins(f.db, f.owner.id, [f.agent.id, copy2.id]); // group made by the owner
  const bea = await addMember(f.db, second.id, "admin", "Bea");
  const { organization: third } = await createOrganization(f.db, bea.id, { name: "Third" });
  const copy3 = await mk(third.id, bea.id);
  const skill = await saveSkill(skillDeps(f), bea.id, third.id, {
    name: "bea-skill",
    description: "d",
    body: "b",
    metadata: {},
    source: "manual",
    files: [],
  });
  await setAgentSkills(f.db, bea.id, third.id, copy3.id, [{ skillId: skill.id, enabled: true }]);

  await joinTwin({ db: f.db, carry: carryOf(f) }, bea.id, third.id, copy3.id, copy2.id);

  const rows = await f.db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "skill.installed")));
  expect(rows.length).toBeGreaterThan(0);
  // ADR doug-0152: a sync's write is never a person's; it is the system's, on behalf of who clicked, caused by the sync.
  for (const r of rows) {
    expect(r.actorType).toBe("system");
    expect(r.onBehalfOfUserId).toBe(bea.id);
    expect(r.cause?.type).toBe("sync");
  }
});
