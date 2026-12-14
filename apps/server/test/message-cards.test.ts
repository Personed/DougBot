import { afterEach, beforeEach, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { grantScopes, type ToolSource } from "@talos/engine";
import { browser, createTestServer, ORIGIN, seedOrg, signUp, type TestServer } from "./harness";

const server = { connectionId: "" };
const sensitiveTool: ToolSource = {
  name: "test-cards-tool",
  tools: async () =>
    server.connectionId
      ? [
          {
            name: "suporte_close_ticket",
            description: "Close ticket",
            scope: `custom:${server.connectionId}:write`,
            connectionId: server.connectionId,
            connectorLabel: "Suporte",
            sensitive: true,
            inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
            describe: (i) => ({ title: `Close #${i.id}` }),
            execute: async () => ({ content: "closed" }),
          },
        ]
      : [],
};

let t: TestServer;
beforeEach(async () => {
  server.connectionId = "";
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    toolSources: [sensitiveTool],
    reply: (req) => {
      const text = JSON.stringify(req.messages.at(-1)?.content ?? "");
      if (text.includes('"tool_result"')) return { chunks: ["Done."] };
      const said = JSON.stringify(req.messages);
      if (said.includes("close #42")) {
        return {
          chunks: [],
          toolUses: [
            {
              name: "suporte_close_ticket",
              input: { id: 42, why: "The reporter confirmed it works now: closing the ticket ends the follow-up." },
            },
          ],
        };
      }
      if (said.includes("make a poll")) {
        return {
          chunks: [],
          toolUses: [{ name: "start_poll", input: { question: "Ship today?", options: ["Yes", "No"] } }],
        };
      }
      return { chunks: ["Ok."] };
    },
  });
});
afterEach(() => t.close());

test("GET …/messages?after= pages forward ascending and ?include=cards returns file, poll, and approval details", async () => {
  const owner = browser(t);
  await signUp(owner, "cards@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;

  const [conn] = await t.db
    .insert(schema.connectorConnections)
    .values({
      orgId,
      connector: "custom:suporte",
      label: "Suporte",
      toolPrefix: "suporte",
      serverUrl: "https://tickets.example.com/mcp",
      authType: "none",
    })
    .returning();
  server.connectionId = conn?.id ?? "";
  await grantScopes(t.db, orgId, agentId, [
    { connectionId: server.connectionId, scope: `custom:${server.connectionId}:write` },
  ]);

  const m1Res = await owner(`${base}/channels/${channelId}/messages`, { json: { body: "first message" } });
  expect(m1Res.status).toBe(201);
  const m1 = (await m1Res.json()) as { id: string; createdAt: string };
  await Bun.sleep(15);

  const m2Res = await owner(`${base}/channels/${channelId}/messages`, { json: { body: "second message" } });
  expect(m2Res.status).toBe(201);
  const m2 = (await m2Res.json()) as { id: string; createdAt: string };
  await Bun.sleep(15);

  const m3Res = await owner(`${base}/channels/${channelId}/messages`, { json: { body: "third message" } });
  expect(m3Res.status).toBe(201);
  const m3 = (await m3Res.json()) as { id: string; createdAt: string };

  const afterRes = await owner(`${base}/channels/${channelId}/messages?after=${encodeURIComponent(m1.createdAt)}`);
  expect(afterRes.status).toBe(200);
  const afterData = (await afterRes.json()) as { messages: { id: string }[] };
  expect(afterData.messages.map((m) => m.id)).toEqual([m2.id, m3.id]);

  // Upload a plain file artifact and attach it to a message.
  const form = new FormData();
  form.set("file", new File(["hello world"], "spec.txt", { type: "text/plain" }));
  form.set("channelId", channelId);
  const fileRes = await t.app.request(`${base}/artifacts/files`, {
    method: "POST",
    headers: { cookie: owner.cookie(), origin: ORIGIN },
    body: form,
  });
  expect(fileRes.status).toBe(201);
  const fileArt = (await fileRes.json()) as { id: string };

  const attachedRes = await owner(`${base}/channels/${channelId}/messages`, {
    json: { body: "attachments", attachments: [fileArt.id] },
  });
  expect(attachedRes.status).toBe(201);
  // A generated picture's file: its card comes with the generation, as `GET …/artifacts/{id}` gives it (its frame).
  await t.db.insert(schema.mediaGenerations).values({
    id: crypto.randomUUID(),
    orgId,
    kind: "image",
    model: "nano-banana-3",
    prompt: "a hero",
    credits: 12,
    status: "succeeded",
    agentId,
    artifactId: fileArt.id,
  });

  // Ask agent to create a poll and then trigger an approval card.
  await owner(`${base}/channels/${channelId}/messages`, { json: { body: "@dev make a poll" } });
  await t.drain();
  const closeTriggerRes = await owner(`${base}/channels/${channelId}/messages`, { json: { body: "@dev close #42" } });
  expect(closeTriggerRes.status).toBe(201);
  await t.drain();

  const cardsRes = await owner(`${base}/channels/${channelId}/messages?include=cards`);
  expect(cardsRes.status).toBe(200);
  const body = (await cardsRes.json()) as {
    messages: { id: string }[];
    cards?: {
      artifacts: { id: string; kind: string; generation?: { model: string; credits: number } }[];
      polls: { id: string; votes: unknown[] }[];
      approvals?: { id: string; status: string }[];
    };
  };

  expect(body.cards).toBeDefined();
  expect(body.cards?.artifacts.some((a) => a.id === fileArt.id && a.kind === "file")).toBe(true);
  expect(body.cards?.artifacts.find((a) => a.id === fileArt.id)?.generation).toMatchObject({
    model: "nano-banana-3",
    credits: 12,
  });
  expect(body.cards?.artifacts.find((a) => a.kind === "poll")?.generation).toBeUndefined();
  expect(body.cards?.artifacts.some((a) => a.kind === "poll")).toBe(true);
  expect(body.cards?.polls.length).toBeGreaterThanOrEqual(1);
  expect(body.cards?.approvals?.length).toBeGreaterThanOrEqual(1);
  expect(body.cards?.approvals?.[0]?.status).toBe("pending");
});
