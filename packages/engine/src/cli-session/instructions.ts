import { and, type Database, eq, rowsOf, schema, sql } from "@talos/db";
import { editsAgentSql } from "../audience";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { accountablePerson, runAuthorityById } from "../authority";
import type { BrainTool } from "../brains/types";
import { caches } from "../cache";
import { NotFoundError, ValidationError } from "../errors";

/**
 * Instructions the agent edits in place (docs/adr/doug-0068-agent-as-cli-session.md §12), as the lab's `AGENTS.md`:
 * a short text with headings where each lasting rule is kept once, rewritten where it changed instead of appended
 * under "Learned". The agent edits it only for a person who may edit the agent (its owner, an editor, who manages
 * it, ADR 0085), every change is audited with the text before and after (`agent.instructions_changed`) and can be
 * undone (`undoInstructionsEdit`). The CLI session hears its own change in its next turn's context update (§3).
 */

export const EDIT_INSTRUCTIONS = "edit_instructions";
export const INSTRUCTIONS_MAX = 20_000;
export const INSTRUCTIONS_EDITED = "agent.instructions_changed";

export const instructionsTool = (): BrainTool => ({
  name: EDIT_INSTRUCTIONS,
  description:
    "Edit your own instructions in place, the file of your lasting rules (organized by heading, each rule once). `old_text`: text that appears exactly once, replaced by `new_text` (empty removes it); no `old_text`: `new_text` added at the end. Use it for a person's lasting rule for how you work in general, new or changed. Facts and preferences: remember; one task's rule: its skill; a method that worked: save_how_to. Only for a person who may edit you; they see the change and can undo it.",
  inputSchema: {
    type: "object",
    properties: {
      old_text: { type: "string", maxLength: 4000 },
      new_text: { type: "string", maxLength: 4000 },
      why: { type: "string", maxLength: 300 },
    },
    required: ["new_text"],
  },
  upFront: true,
});

/** The instructions with one edit, or why it can't be made. */
export function editedInstructions(
  current: string,
  input: { old_text?: unknown; new_text?: unknown },
): { ok: true; text: string } | { ok: false; error: string } {
  const before = typeof input.old_text === "string" ? input.old_text : "";
  const after = typeof input.new_text === "string" ? input.new_text : "";
  let text: string;
  if (!before) {
    if (!after.trim()) return { ok: false, error: "Invalid input: nothing to add." };
    text = `${current.trimEnd()}${current.trim() ? "\n" : ""}${after.trim()}\n`;
  } else {
    const at = current.indexOf(before);
    if (at === -1) return { ok: false, error: "Invalid input: `old_text` isn't in your instructions." };
    if (current.indexOf(before, at + before.length) !== -1)
      return { ok: false, error: "Invalid input: `old_text` appears more than once; quote more of it." };
    text = current.slice(0, at) + after + current.slice(at + before.length);
  }
  if (text.length > INSTRUCTIONS_MAX)
    return { ok: false, error: `Your instructions would pass ${INSTRUCTIONS_MAX} characters: make them shorter.` };
  return { ok: true, text };
}

/** The edit, made for the person behind the run; refused when nobody who may edit the agent is. */
export async function editInstructionsForRun(
  db: Database,
  id: { orgId: string; agentId: string; runId: string },
  input: Record<string, unknown>,
): Promise<{ content: string; isError?: boolean }> {
  const person = accountablePerson(await runAuthorityById(db, id.orgId, id.runId));
  if (!person)
    return { content: "Not allowed: only a person who may edit you can change your instructions.", isError: true };
  const [may] = rowsOf<{ may: boolean }>(
    await db.execute(
      sql`select ${editsAgentSql("a", sql`${person}`)} as may from agents a where a.id = ${id.agentId}::uuid and a.org_id = ${id.orgId}::uuid`,
    ),
  );
  if (!may?.may)
    return {
      content: "Not allowed: the person you work for can't edit you; ask them to have it changed.",
      isError: true,
    };
  return db.transaction(async (tx) => {
    const [agent] = await tx
      .select({ instructions: schema.agents.instructions })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, id.orgId), eq(schema.agents.id, id.agentId)))
      .for("update");
    if (!agent) return { content: "Not found.", isError: true };
    const edit = editedInstructions(agent.instructions, input);
    if (!edit.ok) return { content: edit.error, isError: true };
    if (edit.text === agent.instructions) return { content: "Nothing changed." };
    await tx
      .update(schema.agents)
      .set({ instructions: edit.text, updatedAt: new Date() })
      .where(and(eq(schema.agents.orgId, id.orgId), eq(schema.agents.id, id.agentId)));
    await recordAudit(tx, {
      orgId: id.orgId,
      actor: { type: "agent", id: id.agentId },
      action: INSTRUCTIONS_EDITED,
      target: { type: "agent", id: id.agentId },
      details: {
        before: agent.instructions,
        after: edit.text,
        ...(typeof input.why === "string" ? { why: input.why.slice(0, 300) } : {}),
      },
      runId: id.runId,
      onBehalfOfUserId: person,
    });
    caches.agents.delete(`${id.orgId}:${id.agentId}`);
    return { content: "Your instructions are changed; the person can see and undo the change." };
  });
}

/** Undoes one edit (who may edit the agent): the text before it, if nothing changed it since. */
export async function undoInstructionsEdit(db: Database, actorId: string, orgId: string, auditId: string) {
  const [row] = await db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.id, auditId)));
  if (!row || row.action !== INSTRUCTIONS_EDITED || !row.targetId) throw new NotFoundError("Edit not found");
  const agentId = row.targetId;
  const [may] = rowsOf<{ may: boolean }>(
    await db.execute(
      sql`select ${editsAgentSql("a", sql`${actorId}`)} as may from agents a where a.id = ${agentId}::uuid and a.org_id = ${orgId}::uuid`,
    ),
  );
  if (!may?.may) throw new NotFoundError("Edit not found");
  const { before, after } = row.details as { before?: string; after?: string };
  if (typeof before !== "string") throw new ValidationError("This edit can't be undone");
  await db.transaction(async (tx) => {
    const [agent] = await tx
      .select({ instructions: schema.agents.instructions })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)))
      .for("update");
    if (!agent || agent.instructions !== after)
      throw new ValidationError("The instructions changed since that edit: undo the later one first");
    await tx
      .update(schema.agents)
      .set({ instructions: before, updatedAt: new Date() })
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "agent.instructions_restored",
      target: { type: "agent", id: agentId },
      details: { edit: auditId },
    });
  });
  caches.agents.delete(`${orgId}:${agentId}`);
}
