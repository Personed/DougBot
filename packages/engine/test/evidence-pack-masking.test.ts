import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  aiSystemCard,
  createChannel,
  createEvidenceSources,
  createRole,
  listAudit,
  recordAudit,
  setMemberRoles,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

// docs/adr/doug-0152-auditable-ai-governance.md: every way out of the trail shows a reader what the audit reader
// shows them (`auditRowsShown`), never the raw details.

let f: Fixture;
afterEach(() => f?.close());

const hour = 3600_000;
const range = () => ({ from: new Date(Date.now() - hour), to: new Date(Date.now() + hour) });

test("the pack's approval-rule history keeps what the audit reader hides of someone else's own connection", async () => {
  f = await setup();
  const ana = await addMember(f.db, f.org.id, "admin", "Ana");
  // "Aprovar sempre" on Ana's own Gmail, as auditDecision writes it.
  await recordAudit(f.db, {
    orgId: f.org.id,
    actor: { type: "person", id: ana.id },
    action: "approval.approved",
    target: { type: "approval", id: crypto.randomUUID() },
    details: {
      tool: "gmail_send",
      agentId: f.agent.id,
      title: "Gmail (ana@x): Send 'Proposta salarial' to rh@x",
      reason: "private",
      always: "tool",
      label: "Gmail (ana@x)",
      personalOf: ana.id,
    },
  });
  const shown = await listAudit(f.db, f.owner.id, f.org.id, {});
  const row = shown.rows.find((r) => r.action === "approval.approved")!;
  expect(row.details.title).toBeUndefined(); // the reader hides it from the owner
  const sources = createEvidenceSources(f.db, { actorId: f.owner.id });
  const hist = await sources.approvalRulesHistory(f.org.id, range());
  const h = hist.find((r) => r.action === "approval.approved")!;
  expect(h.details).toEqual(row.details);
  expect(h.details.title).toBeUndefined();
  expect(h.details.reason).toBeUndefined();
});

test("the AI system card's history is the reader's view of the trail", async () => {
  f = await setup();
  const ana = await addMember(f.db, f.org.id, "admin", "Ana");
  await recordAudit(f.db, {
    orgId: f.org.id,
    actor: { type: "person", id: ana.id },
    action: "agent.access_changed",
    target: { type: "agent", id: f.agent.id },
    details: { label: "Gmail (ana@x)", personalOf: ana.id, tools: ["gmail_send"], account: "ana@x" },
  });
  const card = await aiSystemCard(f.db, f.owner.id, f.org.id, f.agent.id);
  const row = card.history.find((r) => r.action === "agent.access_changed")!;
  expect(row.details.label).toBe("Gmail (ana@x)");
  expect(row.details.tools).toBeUndefined();
  expect(row.details.account).toBeUndefined();
});

test("a view_audit reader gets no title or reason of an approval in a conversation they don't read", async () => {
  f = await setup();
  const role = await createRole(f.db, f.owner.id, f.org.id, { name: "Auditoria", permissions: ["view_audit"] });
  const reader = await addMember(f.db, f.org.id, "member", "auditor");
  await setMemberRoles(f.db, f.owner.id, f.org.id, reader.id, [role.id]);
  const board = await createChannel(f.db, f.owner.id, f.org.id, { name: "board", visibility: "private" });
  const ask = (channelId: string, title: string) =>
    f.db
      .insert(schema.approvals)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId,
        threadRootId: crypto.randomUUID(),
        toolUseId: crypto.randomUUID(),
        tool: "gmail_send",
        scope: "",
        params: {},
        actionHash: crypto.randomUUID(),
        title,
        reason: `why ${title}`,
        status: "approved",
        decidedAt: new Date(),
        decidedByUserId: f.owner.id,
        requestedByUserId: f.owner.id,
        expiresAt: new Date(Date.now() + hour),
      })
      .returning();
  const [hidden] = await ask(board.id, "Layoff plan");
  const [open] = await ask(f.general.id, "Onboarding");
  const mine = await createEvidenceSources(f.db, { actorId: reader.id }).approvals(f.org.id, range());
  const of = (id: string) => mine.find((a) => a.id === id)!;
  expect(of(hidden!.id)).toMatchObject({ title: "gmail_send", reason: null });
  expect(of(open!.id)).toMatchObject({ title: "Onboarding", reason: "why Onboarding" });
  // The owner, an administrator, reads every one.
  const owners = await createEvidenceSources(f.db, { actorId: f.owner.id }).approvals(f.org.id, range());
  expect(owners.find((a) => a.id === hidden!.id)).toMatchObject({ title: "Layoff plan" });
  expect(await f.db.select().from(schema.approvals).where(eq(schema.approvals.orgId, f.org.id))).toHaveLength(2);
});
