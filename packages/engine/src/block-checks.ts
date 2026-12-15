import { and, type Database, type Executor, eq, inArray, or, schema } from "@talos/db";
import { ForbiddenError } from "./errors";

const { userBlocks } = schema;

/**
 * The checks a block makes (docs/adr/doug-0120-report-and-block.md), kept apart from `safety.ts` so the DM and the
 * notifications can read them without pulling in the rest.
 */

/** Whether either of the two blocked the other here: no DM between them. */
export async function blockedBetween(db: Executor, orgId: string, a: string, b: string): Promise<boolean> {
  const [row] = await db
    .select({ blocker: userBlocks.blockerUserId })
    .from(userBlocks)
    .where(
      and(
        eq(userBlocks.orgId, orgId),
        or(
          and(eq(userBlocks.blockerUserId, a), eq(userBlocks.blockedUserId, b)),
          and(eq(userBlocks.blockerUserId, b), eq(userBlocks.blockedUserId, a)),
        ),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Of these people, the ones who blocked `actorId` here: what they do reaches none of them as a notification. */
export async function blockersOf(
  db: Database,
  orgId: string,
  actorId: string,
  among: readonly string[],
): Promise<Set<string>> {
  if (among.length === 0) return new Set();
  const rows = await db
    .select({ blocker: userBlocks.blockerUserId })
    .from(userBlocks)
    .where(
      and(
        eq(userBlocks.orgId, orgId),
        eq(userBlocks.blockedUserId, actorId),
        inArray(userBlocks.blockerUserId, [...among]),
      ),
    );
  return new Set(rows.map((r) => r.blocker));
}

/**
 * A DM between two people where one blocked the other is closed: the person can't start it or write in it. A DM with
 * an agent, a channel and a group of three or more are not affected (a channel's messages are collapsed by the blocker's
 * own app; in a group, notifications are what the block holds back).
 */
export async function assertNoBlockInDm(
  db: Executor,
  orgId: string,
  actorId: string,
  dmKey: string | null,
): Promise<void> {
  if (await isBlockedDm(db, orgId, actorId, dmKey))
    throw new ForbiddenError("You can't message this person", "block.dm");
}

export async function isBlockedDm(
  db: Executor,
  orgId: string,
  actorId: string,
  dmKey: string | null,
): Promise<boolean> {
  const parts = (dmKey ?? "").split("|");
  if (parts.length !== 2 || !parts.every((p) => p.startsWith("u:"))) return false;
  const other = parts.map((p) => p.slice(2)).find((p) => p !== actorId);
  return other !== undefined && (await blockedBetween(db, orgId, actorId, other));
}
