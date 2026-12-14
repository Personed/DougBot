import type { PubSub } from "@talos/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, schema, sql } from "@talos/db";
import { requireChannelAccess } from "../channels";
import { ForbiddenError, NotFoundError } from "../errors";
import { publishChannelEvent } from "../events";
import { can } from "../organizations";
import { closedRefusal } from "../standing";
import { fileOfConversation, liveRefOf } from "./conversation";

const { messages, agentRunSteps } = schema;

/**
 * Comments on a live file that the agent carries out (docs/adr/doug-0152-comments-the-agent-carries-out.md): a message
 * of the file's conversation that points at part of the file (`meta.liveRef`) and says it is a comment
 * (`meta.comment`). It stays open until the change is in the file: the run it woke closes it when that run changed the
 * file (`settleRunComments`), and anyone in the conversation closes or opens it again by hand (`setFileComment`).
 */
export type FileCommentState = "open" | "done";

export interface FileComment {
  state: FileCommentState;
  /** When it was closed. */
  doneAt?: string;
  /** Who closed it: the agent whose run changed the file, or the person who pressed "Resolver". */
  doneBy?: { type: "agent" | "person"; id: string };
}

/** `meta.comment` when it reads right; null for any other message. */
export function fileCommentOf(meta: Record<string, unknown> | null | undefined): FileComment | null {
  const raw = meta?.comment as Partial<FileComment> | undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.state !== "open" && raw.state !== "done") return null;
  const by = raw.doneBy;
  return {
    state: raw.state,
    ...(raw.state === "done" && typeof raw.doneAt === "string" ? { doneAt: raw.doneAt } : {}),
    ...(raw.state === "done" &&
    by &&
    typeof by === "object" &&
    (by.type === "agent" || by.type === "person") &&
    typeof by.id === "string"
      ? { doneBy: { type: by.type, id: by.id } }
      : {}),
  };
}

/** A new comment's `meta.comment`. */
export const OPEN_COMMENT: FileComment = { state: "open" };

/**
 * What the agent reads under an open comment (after `liveRefLine`): carry it out in the file itself, then say in one
 * line what changed. A comment already done reads as the conversation it was.
 */
export function fileCommentLine(meta: Record<string, unknown> | null | undefined): string {
  const comment = fileCommentOf(meta);
  if (comment?.state !== "open" || !liveRefOf(meta)) return "";
  return "\n(This is a comment on the file: make the change it asks for in the file itself, with the file's edit tool, on the part it points at. Then reply in one short line saying what you changed. If it can't be done, say why instead, and the comment stays open.)";
}

/** The tools that change each kind of live file (ADR 0196 §6, ADR 0200). */
const EDIT_TOOLS: Record<string, string[]> = {
  spreadsheet: ["edit_spreadsheet"],
  slides: ["edit_presentation"],
  canvas: ["edit_canvas", "generate_image"],
  document: ["edit_document"],
};

/** A comment changed: everyone with the conversation open sees its state. */
async function announce(
  pubsub: PubSub | undefined,
  row: { id: string; channelId: string; threadId: string | null },
  comment: FileComment,
) {
  await publishChannelEvent(pubsub, {
    type: "message.comment",
    channelId: row.channelId,
    threadId: row.threadId,
    messageId: row.id,
    comment,
  });
}

/**
 * A run in a file's conversation ended done (`finished` in `executor.ts`): the open comments it answered — the message
 * that woke it and those it read on the way (`messageIds`) — are done when it changed the file without an error. A
 * run that only talked leaves them open.
 */
export async function settleRunComments(
  deps: { db: Database; pubsub?: PubSub },
  run: { id: string; orgId: string; agentId: string; channelId: string },
  messageIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return [];
  const file = await fileOfConversation(deps.db, run.orgId, run.channelId);
  const tools = file ? EDIT_TOOLS[file.kind] : undefined;
  if (!file || file.deletedAt || !tools) return [];
  const rows = await deps.db
    .select({ id: messages.id, channelId: messages.channelId, threadId: messages.threadId, meta: messages.meta })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        eq(messages.channelId, run.channelId),
        inArray(messages.id, ids),
        isNull(messages.deletedAt),
        sql`${messages.meta}->'comment'->>'state' = 'open'`,
      ),
    );
  const open = rows.filter((r) => fileCommentOf(r.meta)?.state === "open" && liveRefOf(r.meta)?.artifactId === file.id);
  if (open.length === 0) return [];
  const [edited] = await deps.db
    .select({ n: sql<number>`count(*)::int` })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.runId, run.id),
        eq(agentRunSteps.kind, "tool_result"),
        sql`${agentRunSteps.data}->>'name' in (${sql.join(
          tools.map((t) => sql`${t}`),
          sql`, `,
        )})`,
        sql`coalesce((${agentRunSteps.data}->>'isError')::boolean, false) = false`,
      ),
    );
  if (!edited || Number(edited.n) === 0) return [];
  const done: FileComment = {
    state: "done",
    doneAt: new Date().toISOString(),
    doneBy: { type: "agent", id: run.agentId },
  };
  const closed: string[] = [];
  for (const row of open) {
    if (await writeComment(deps.db, run.orgId, row.id, done, "open")) {
      closed.push(row.id);
      await announce(deps.pubsub, row, done);
    }
  }
  return closed;
}

/** Writes `meta.comment` when it is still in `from` (null: any state); true when it changed. */
async function writeComment(
  db: Executor,
  orgId: string,
  messageId: string,
  comment: FileComment,
  from: FileCommentState | null,
): Promise<boolean> {
  const changed = await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{comment}', ${JSON.stringify(comment)}::jsonb, true)` })
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.id, messageId),
        isNull(messages.deletedAt),
        from
          ? sql`${messages.meta}->'comment'->>'state' = ${from}`
          : sql`${messages.meta}->'comment'->>'state' is not null`,
      ),
    )
    .returning({ id: messages.id });
  return changed.length > 0;
}

/**
 * "Resolver" and "Reabrir" (`PUT …/messages/{messageId}/comment`): anyone who may write in the file's conversation
 * closes a comment or opens it again. 404 for a message that isn't a comment there or one this person doesn't read.
 */
export async function setFileComment(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  messageId: string,
  state: FileCommentState,
): Promise<FileComment> {
  const [row] = await deps.db
    .select({ id: messages.id, channelId: messages.channelId, threadId: messages.threadId, meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId), isNull(messages.deletedAt)));
  if (!row || !fileCommentOf(row.meta)) throw new NotFoundError("Comment not found", "comment.not_found");
  // Reading the conversation is reading the file (ADR 0199 §2); writing there is the workspace's `post`.
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, row.channelId).catch((error: unknown) => {
    // A comment in a conversation this person doesn't read is no comment of theirs: not found, as the file is.
    if (error instanceof ForbiddenError || error instanceof NotFoundError) {
      throw new NotFoundError("Comment not found", "comment.not_found");
    }
    throw error;
  });
  const closed = closedRefusal(membership.standing);
  if (closed) throw closed;
  if (!can(membership, "post")) throw new ForbiddenError("You can't write here", "comment.not_allowed");
  const comment: FileComment =
    state === "done"
      ? { state: "done", doneAt: new Date().toISOString(), doneBy: { type: "person", id: userId } }
      : { state: "open" };
  if (await writeComment(deps.db, orgId, row.id, comment, null)) await announce(deps.pubsub, row, comment);
  return comment;
}
