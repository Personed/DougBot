import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { proposeChange } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

test("an idea that is a routine: the list says so, and accepting it makes the routine in the conversation it names", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const [me] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  const {
    proposals: [idea],
  } = await proposeChange(
    { db: t.db },
    {
      orgId,
      agentId,
      target: "agent_instructions",
      change: "Toda sexta às 17h, monte o relatório da semana.",
      rationale: "Relatório toda sexta: já fiz 3 vezes à mão.",
      requesterId: me?.id ?? "",
      routine: {
        name: "Relatório toda sexta",
        prompt: "Monte o relatório da semana e me mostre antes de mandar.",
        rule: { freq: "weekly", byWeekday: ["FR"], time: "17:00" },
        channelId,
        threadId: null,
      },
    },
  );
  const listed = (await (await api("/proposals?status=pending")).json()) as {
    proposals: { id: string; routine: { name: string } | null }[];
  };
  expect(listed.proposals.find((p) => p.id === idea?.id)?.routine).toEqual({ name: "Relatório toda sexta" });

  const accepted = await api(`/proposals/${idea?.id}/accept`, { json: {} });
  expect(accepted.status).toBe(200);
  expect(((await accepted.json()) as { status: string }).status).toBe("accepted");
  const made = await t.db
    .select()
    .from(schema.routines)
    .where(and(eq(schema.routines.orgId, orgId), eq(schema.routines.agentId, agentId)));
  expect(made.map((r) => r.name)).toEqual(["Relatório toda sexta"]);
  expect(JSON.stringify(made[0]?.target)).toContain(channelId);
});
