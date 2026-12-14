import { and, type Database, desc, eq, schema } from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { requireChannelAccess } from "./channels";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { getMessage } from "./messages";
import { getMembership } from "./organizations";
import { queueSupportEmail, type SupportSummary } from "./support";

const { contentReports, userBlocks, users } = schema;

/**
 * Reporting a message and blocking a person (docs/adr/doug-0120-report-and-block.md): what the app stores' rules ask of
 * a place where people and AI agents write (Apple's guideline 1.2, Google Play's AI-generated content policy).
 */

/** Why a message is reported: a word of this list, never a sentence. */
export const REPORT_REASONS = ["spam", "harassment", "sexual", "violence", "illegal", "harmful_ai", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** The longest note a report carries. */
export const REPORT_NOTE_MAX = 500;
/** How many reports one person sends in an hour: far more than a person has to report, far too few for a flood. */
export const REPORTS_PER_HOUR = { limit: 20, windowMs: 60 * 60_000 } as const;
/** What the operator's email quotes of the message. */
const QUOTE_MAX = 400;

export interface ReportDeps {
  db: Database;
  /** Where the operator hears of a report (`SUPPORT_EMAIL`); none: the workspace's audit log alone. */
  support?: { to: string; publicUrl: string; clientCode: string | null; version: string } | undefined;
}

/**
 * Reports a message of a conversation the person reads. The workspace's administrators see it in the audit log
 * (`message.reported`), and whoever runs the server gets an email when it has a support address. Reporting the same
 * message again changes nothing: `reported` says whether this call was the first.
 */
export async function reportMessage(
  deps: ReportDeps,
  userId: string,
  orgId: string,
  channelId: string,
  messageId: string,
  input: { reason: ReportReason; note?: string | null | undefined },
): Promise<{ reported: boolean }> {
  const { db } = deps;
  if (!(REPORT_REASONS as readonly string[]).includes(input.reason))
    throw new ValidationError("Pick one of the reasons", "report.reason");
  const note = input.note?.trim().slice(0, REPORT_NOTE_MAX) || null;
  await requireChannelAccess(db, userId, orgId, channelId);
  const message = await getMessage(db, orgId, messageId);
  if (!message || message.channelId !== channelId || message.deletedAt) throw new NotFoundError("Message not found");
  if (message.authorType === "person" && message.authorUserId === userId)
    throw new ValidationError("This is your own message", "report.own");
  const authorId = message.authorType === "person" ? message.authorUserId : message.authorAgentId;
  const [row] = await db
    .insert(contentReports)
    .values({
      orgId,
      channelId,
      messageId,
      authorType: message.authorType,
      authorId: authorId ?? null,
      reporterUserId: userId,
      reason: input.reason,
      note,
    })
    .onConflictDoNothing()
    .returning({ id: contentReports.id });
  if (!row) return { reported: false };
  await recordAudit(db, {
    orgId,
    ...actingFor(userId),
    action: "message.reported",
    target: { type: "message", id: messageId },
    channelId,
    details: { reason: input.reason, authorType: message.authorType, authorId: authorId ?? null, reportId: row.id },
  });
  if (deps.support) {
    const [reporter, member] = await Promise.all([
      db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)),
      getMembership(db, userId, orgId),
    ]);
    if (reporter[0] && member) {
      const quote = message.body.trim().replace(/\s+/g, " ").slice(0, QUOTE_MAX);
      const summary: SupportSummary = {
        name: reporter[0].name,
        email: reporter[0].email,
        orgName: member.orgName,
        text: [
          `Report of a message (${message.authorType === "agent" ? "written by an agent" : "written by a person"}).`,
          `Reason: ${input.reason}.`,
          note ? `Note: ${note}` : null,
          `Message ${messageId} in conversation ${channelId} of workspace ${orgId}.`,
          `Quote: ${quote || "(no text)"}`,
        ]
          .filter(Boolean)
          .join("\n"),
        agent: null,
        clientCode: deps.support.clientCode,
        version: deps.support.version,
      };
      // One email per report; a retry of this call finds the report there and never reaches here twice.
      await queueSupportEmail(db, {
        orgId,
        key: `report:${row.id}`,
        to: deps.support.to,
        publicUrl: deps.support.publicUrl,
        summary,
      }).catch(() => undefined);
    }
  }
  return { reported: true };
}

/* ---------- blocking a person ---------- */

export interface BlockedPerson {
  userId: string;
  name: string;
  blockedAt: string;
}

/** Whoever the person blocked in this workspace, the latest first. */
export async function listBlocked(db: Database, userId: string, orgId: string): Promise<BlockedPerson[]> {
  const rows = await db
    .select({ userId: userBlocks.blockedUserId, name: users.name, createdAt: userBlocks.createdAt })
    .from(userBlocks)
    .innerJoin(users, eq(users.id, userBlocks.blockedUserId))
    .where(and(eq(userBlocks.orgId, orgId), eq(userBlocks.blockerUserId, userId)))
    .orderBy(desc(userBlocks.createdAt));
  return rows.map((r) => ({ userId: r.userId, name: r.name, blockedAt: r.createdAt.toISOString() }));
}

/** Blocks a member (idempotent). Not yourself, and not someone outside the workspace. */
export async function blockPerson(db: Database, userId: string, orgId: string, targetId: string): Promise<void> {
  if (!(await getMembership(db, userId, orgId))) throw new ForbiddenError("You are not a member of this organization");
  if (targetId === userId) throw new ValidationError("You can't block yourself", "block.self");
  if (!(await getMembership(db, targetId, orgId))) throw new NotFoundError("That person is not in this organization");
  await db.insert(userBlocks).values({ orgId, blockerUserId: userId, blockedUserId: targetId }).onConflictDoNothing();
}

/** Unblocks (idempotent). Works for someone who has left the workspace too, so the list never keeps a ghost. */
export async function unblockPerson(db: Database, userId: string, orgId: string, targetId: string): Promise<void> {
  if (!(await getMembership(db, userId, orgId))) throw new ForbiddenError("You are not a member of this organization");
  await db
    .delete(userBlocks)
    .where(
      and(eq(userBlocks.orgId, orgId), eq(userBlocks.blockerUserId, userId), eq(userBlocks.blockedUserId, targetId)),
    );
}
