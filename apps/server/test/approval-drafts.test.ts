import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { grantScopes, type ToolSource } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** Approving an outbound message with edits, over the API (docs/adr/doug-0131-editable-approval-drafts.md). */

const sent: Record<string, unknown>[] = [];
// Stands in for the server's own `whatsapp_send`: the name is what says its text may be edited.
const whatsapp: ToolSource = {
  name: "test-whatsapp",
  tools: async () => [
    {
      name: "whatsapp_send",
      description: "Send a WhatsApp message",
      scope: "",
      sensitive: true,
      inputSchema: {
        type: "object",
        properties: { phone: { type: "string" }, text: { type: "string" } },
        required: ["phone", "text"],
      },
      describe: (i) => ({ title: "Send a WhatsApp message", detail: String(i.text) }),
      execute: async (input) => {
        sent.push(input);
        return { content: "sent-it" };
      },
    },
  ],
};

let t: TestServer;
let heard: string[];
beforeEach(async () => {
  sent.length = 0;
  heard = [];
  t = await createTestServer({
    toolSources: [whatsapp],
    reply: (req) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("sent-it")) {
        heard.push(last);
        return { chunks: ["Sent."] };
      }
      return {
        chunks: [],
        toolUses: [
          {
            name: "whatsapp_send",
            input: {
              phone: "+5511999990000",
              text: "Draft of the agent",
              why: "The customer asked for an answer, and this one closes their question.",
            },
          },
        ],
      };
    },
  });
});
afterEach(() => t.close());

type Listed = { id: string; params: unknown; editableDraft: { body: { value: string } } | null };

test("edits go with approve alone: anything else is refused, and the agent hears what was sent", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  await grantScopes(t.db, orgId, agentId, [{ connectionId: null, scope: "*" }]);
  await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: "@dev answer them" } });
  await t.drain();

  const base = `/api/app/organizations/${orgId}/approvals`;
  const { approvals } = (await (await owner(`${base}?status=pending`)).json()) as { approvals: Listed[] };
  expect(approvals[0]?.editableDraft?.body.value).toBe("Draft of the agent");
  const id = approvals[0]?.id;
  const post = async (path: "approve" | "refuse", json: unknown) => {
    const res = await owner(`${base}/${id}/${path}`, { json });
    return { status: res.status, body: JSON.stringify(await res.json()) };
  };

  // A key the contract doesn't have, a field this call doesn't offer, edits with a refusal.
  for (const edits of [{ phone: "+15550000000" }, { to: ["eve@evil.com"] }, { tool: "run_code" }, { body: 7 }]) {
    expect((await post("approve", { edits })).status).toBe(400);
  }
  const subject = await post("approve", { edits: { subject: "x" } });
  expect(subject.status).toBe(400);
  expect(subject.body).toContain("approval.field_not_editable");
  // Several decided at once carry none: refused whole, never approved with the edits left out.
  const many = await owner(`${base}/decide`, { json: { ids: [id], decision: "approve", edits: { body: "no" } } });
  expect(many.status).toBe(400);
  const refused = await post("refuse", { edits: { body: "no" } });
  expect(refused.status).toBe(400);
  expect(refused.body).toContain("approval.edits_on_refuse");
  const [waiting] = await t.db
    .select()
    .from(schema.approvals)
    .where(eq(schema.approvals.id, id ?? ""));
  expect(waiting?.status).toBe("pending");
  expect(sent).toEqual([]);

  const approved = await post("approve", { edits: { body: "The person's own words" } });
  expect(approved.status).toBe(200);
  await t.drain();
  expect(sent).toEqual([{ phone: "+5511999990000", text: "The person's own words" }]);
  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("edited it first (body)");
  expect(heard[0]).toContain("The person's own words");
});
