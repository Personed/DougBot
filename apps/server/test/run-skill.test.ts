import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { schema } from "@talos/db";
import { addRunStep, insertMessage } from "@talos/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

setDefaultTimeout(30_000);

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

async function seedCompletedRun(
  server: TestServer,
  orgId: string,
  agentId: string,
  userId: string,
  triggerBody: string,
  steps: Array<{ kind: "tool_call" | "tool_result"; data: Record<string, unknown> }>,
) {
  const created = await server.db.select({ id: schema.channels.id }).from(schema.channels).limit(1);
  const channelId = created[0]?.id;
  if (!channelId) throw new Error("expected channel");
  const msg = await insertMessage(server.db, {
    orgId,
    channelId,
    author: { type: "person", userId },
    body: triggerBody,
  });
  const [run] = await server.db
    .insert(schema.agentRuns)
    .values({
      orgId,
      agentId,
      channelId,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      status: "done",
    })
    .returning();
  if (!run) throw new Error("expected run");
  for (const s of steps) await addRunStep(server.db, run, s.kind, s.data);
  return { runId: run.id };
}

test("GET skill-draft and POST skill endpoints cover happy path, collisions, member scope, and empty runs", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const meOwner = (await (await owner("/api/app/me")).json()) as { user: { id: string } };

  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const outsider = browser(t);
  await signUp(outsider, "outsider@example.com");

  const { runId } = await seedCompletedRun(t, orgId, agentId, meOwner.user.id, "Triage bugs to Slack #triage", [
    {
      kind: "tool_call",
      data: { toolUseId: "tu1", name: "LINEAR_LIST_ISSUES", input: { team: "ENG" } },
    },
    {
      kind: "tool_result",
      data: {
        toolUseId: "tu1",
        name: "LINEAR_LIST_ISSUES",
        isError: false,
        content: JSON.stringify({ issueId: "ENG-88" }),
      },
    },
    {
      kind: "tool_call",
      data: { toolUseId: "tu2", name: "SLACK_SEND_MESSAGE", input: { channel: "#triage", text: "Issue ENG-88" } },
    },
    {
      kind: "tool_result",
      data: { toolUseId: "tu2", name: "SLACK_SEND_MESSAGE", isError: false, content: "ok" },
    },
  ]);

  const draftRes = await owner(`/api/app/organizations/${orgId}/runs/${runId}/skill-draft`);
  expect(draftRes.status).toBe(200);
  const draft = (await draftRes.json()) as { steps: unknown[]; suggestedName: string };
  expect(draft.steps).toHaveLength(2);
  expect(draft.suggestedName.length).toBeGreaterThan(2);

  // Outsider is rejected
  const outRes = await outsider(`/api/app/organizations/${orgId}/runs/${runId}/skill-draft`);
  expect(outRes.status).toBe(403);

  // Unknown run returns 404
  const missRes = await owner(`/api/app/organizations/${orgId}/runs/018f0000-0000-7000-8000-000000000000/skill-draft`);
  expect(missRes.status).toBe(404);

  // Owner saves team skill
  const saveRes = await owner(`/api/app/organizations/${orgId}/runs/${runId}/skill`, {
    json: { name: "triage-to-slack", extraInputs: [{ name: "channel", example: "#triage" }] },
  });
  expect(saveRes.status).toBe(201);
  const saved = (await saveRes.json()) as {
    id: string;
    name: string;
    files: { path: string }[];
    ownerUserId: string | null;
  };
  expect(saved.name).toBe("triage-to-slack");
  expect(saved.ownerUserId).toBeNull();
  expect(saved.files.map((f) => f.path)).toContain("workflow.json");

  // Unrelated run trying the same slug hits 409 skill.name_taken
  const other = await seedCompletedRun(t, orgId, agentId, meOwner.user.id, "Another run", [
    { kind: "tool_call", data: { toolUseId: "tu_x", name: "bash", input: { command: "bun test" } } },
    { kind: "tool_result", data: { toolUseId: "tu_x", name: "bash", isError: false, content: "ok" } },
  ]);
  const conflictRes = await owner(`/api/app/organizations/${orgId}/runs/${other.runId}/skill`, {
    json: { name: "triage-to-slack" },
  });
  expect(conflictRes.status).toBe(409);
  expect(await conflictRes.json()).toMatchObject({ error: { code: "skill.name_taken" } });

  // Member without manage_agents saves personal skill by default
  const memberSave = await member(`/api/app/organizations/${orgId}/runs/${other.runId}/skill`, {
    json: { name: "member-run-tests" },
  });
  expect(memberSave.status).toBe(201);
  const memberSaved = (await memberSave.json()) as { ownerUserId: string | null };
  expect(memberSaved.ownerUserId).toBeTruthy();

  // Member explicitly trying team skill gets 403
  const forbiddenTeam = await member(`/api/app/organizations/${orgId}/runs/${other.runId}/skill`, {
    json: { name: "member-team-attempt", personal: false },
  });
  expect(forbiddenTeam.status).toBe(403);

  // Empty/noise-only run returns 400 skill.run_no_steps
  const emptyRun = await seedCompletedRun(t, orgId, agentId, meOwner.user.id, "Just react", [
    { kind: "tool_call", data: { toolUseId: "tu_n", name: "react", input: { emoji: "ok" } } },
    { kind: "tool_result", data: { toolUseId: "tu_n", name: "react", isError: false, content: "ok" } },
  ]);
  const emptyRes = await owner(`/api/app/organizations/${orgId}/runs/${emptyRun.runId}/skill-draft`);
  expect(emptyRes.status).toBe(400);
  expect(await emptyRes.json()).toMatchObject({ error: { code: "skill.run_no_steps" } });
});
