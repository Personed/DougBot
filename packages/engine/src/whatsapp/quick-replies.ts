import { and, asc, eq, isNull, or, schema } from "@talos/db";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { can, requireActiveMembership } from "../organizations";
import { requireWhatsAppUse, type WhatsAppDeps } from "./accounts";

/**
 * Texts the team sends often, found by a shortcut (docs/adr/doug-0001-whatsapp-numbers.md). One with a number is that
 * number's people's; one with none is the whole workspace's: whoever is on some number, or manages connectors, reads and
 * changes it. `{nome}` and `{cliente}` in it are filled in as it is sent (`interpolateQuickReply`).
 */
export const WHATSAPP_QUICK_REPLY_MAX = { shortcut: 40, title: 120, body: 4096, replies: 500 } as const;

type Deps = Pick<WhatsAppDeps, "db">;
type Row = typeof schema.whatsappQuickReplies.$inferSelect;

export interface WhatsAppQuickReplyView {
  id: string;
  /** Null: every number of the workspace. */
  accountId: string | null;
  shortcut: string;
  title: string;
  body: string;
  createdBy: string | null;
  createdAt: string;
}

const replyView = (row: Row): WhatsAppQuickReplyView => ({
  id: row.id,
  accountId: row.accountId,
  shortcut: row.shortcut,
  title: row.title,
  body: row.body,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
});

function cleanShortcut(raw: string) {
  const shortcut = raw.trim().replace(/^\/+/, "").trim().toLowerCase();
  if (!shortcut) throw new ValidationError("Give the quick reply a shortcut");
  if (/\s/.test(shortcut)) throw new ValidationError("A shortcut is one word");
  if (shortcut.length > WHATSAPP_QUICK_REPLY_MAX.shortcut) {
    throw new ValidationError(`A shortcut has at most ${WHATSAPP_QUICK_REPLY_MAX.shortcut} characters`);
  }
  return shortcut;
}

function cleanBody(raw: string) {
  const body = raw.replace(/\r\n?/g, "\n").trim();
  if (!body) throw new ValidationError("Write the quick reply");
  if (body.length > WHATSAPP_QUICK_REPLY_MAX.body) {
    throw new ValidationError(`A quick reply has at most ${WHATSAPP_QUICK_REPLY_MAX.body} characters`);
  }
  return body;
}

const cleanTitle = (raw: string) => raw.replace(/\s+/g, " ").trim().slice(0, WHATSAPP_QUICK_REPLY_MAX.title);

/**
 * Who may read and change them: a number's are its people's; the workspace's, whoever is on a number or manages
 * connectors.
 */
async function requireAccess(deps: Deps, userId: string, orgId: string, accountId: string | null) {
  if (accountId) {
    await requireWhatsAppUse(deps.db, userId, orgId, accountId);
    return;
  }
  const membership = await requireActiveMembership(deps.db, userId, orgId);
  if (can(membership, "manage_connectors")) return;
  const rows = await deps.db
    .select({ people: schema.whatsappAccounts.people })
    .from(schema.whatsappAccounts)
    .where(eq(schema.whatsappAccounts.orgId, orgId));
  if (!rows.some((row) => row.people.includes(userId))) throw new NotFoundError("WhatsApp number not found");
}

const inPlace = (orgId: string, accountId: string | null) => {
  const replies = schema.whatsappQuickReplies;
  return and(eq(replies.orgId, orgId), accountId ? eq(replies.accountId, accountId) : isNull(replies.accountId));
};

async function requireFree(deps: Deps, orgId: string, accountId: string | null, shortcut: string, except?: string) {
  const rows = await deps.db
    .select({ id: schema.whatsappQuickReplies.id, shortcut: schema.whatsappQuickReplies.shortcut })
    .from(schema.whatsappQuickReplies)
    .where(inPlace(orgId, accountId));
  if (rows.some((row) => row.shortcut === shortcut && row.id !== except)) {
    throw new ConflictError("Another quick reply has this shortcut", "whatsapp.shortcut_taken");
  }
  return rows.length;
}

/** The workspace's, and with `accountId` that number's too. */
export async function listWhatsAppQuickReplies(
  deps: Deps,
  userId: string,
  orgId: string,
  accountId?: string | null,
): Promise<WhatsAppQuickReplyView[]> {
  await requireAccess(deps, userId, orgId, accountId ?? null);
  const replies = schema.whatsappQuickReplies;
  const rows = await deps.db
    .select()
    .from(replies)
    .where(
      and(
        eq(replies.orgId, orgId),
        accountId ? or(isNull(replies.accountId), eq(replies.accountId, accountId)) : isNull(replies.accountId),
      ),
    )
    .orderBy(asc(replies.shortcut), asc(replies.createdAt));
  return rows.map(replyView);
}

export async function createWhatsAppQuickReply(
  deps: Deps,
  userId: string,
  orgId: string,
  input: { accountId?: string | null; shortcut: string; title?: string; body: string },
): Promise<WhatsAppQuickReplyView> {
  const accountId = input.accountId ?? null;
  await requireAccess(deps, userId, orgId, accountId);
  const shortcut = cleanShortcut(input.shortcut);
  const body = cleanBody(input.body);
  if ((await requireFree(deps, orgId, accountId, shortcut)) >= WHATSAPP_QUICK_REPLY_MAX.replies) {
    throw new ValidationError("There are too many quick replies here");
  }
  const [row] = await deps.db
    .insert(schema.whatsappQuickReplies)
    .values({ orgId, accountId, shortcut, title: cleanTitle(input.title ?? ""), body, createdBy: userId })
    .returning();
  if (!row) throw new Error("quick reply not inserted");
  return replyView(row);
}

async function requireReply(deps: Deps, userId: string, orgId: string, id: string) {
  await requireActiveMembership(deps.db, userId, orgId);
  const replies = schema.whatsappQuickReplies;
  const [row] = await deps.db
    .select()
    .from(replies)
    .where(and(eq(replies.orgId, orgId), eq(replies.id, id)));
  if (!row) throw new NotFoundError("Quick reply not found");
  await requireAccess(deps, userId, orgId, row.accountId);
  return row;
}

export async function updateWhatsAppQuickReply(
  deps: Deps,
  userId: string,
  orgId: string,
  id: string,
  patch: { shortcut?: string; title?: string; body?: string },
): Promise<WhatsAppQuickReplyView> {
  const current = await requireReply(deps, userId, orgId, id);
  const set: Partial<Row> = {};
  if (patch.shortcut !== undefined) {
    set.shortcut = cleanShortcut(patch.shortcut);
    await requireFree(deps, orgId, current.accountId, set.shortcut, id);
  }
  if (patch.title !== undefined) set.title = cleanTitle(patch.title);
  if (patch.body !== undefined) set.body = cleanBody(patch.body);
  if (Object.keys(set).length === 0) return replyView(current);
  const [row] = await deps.db
    .update(schema.whatsappQuickReplies)
    .set(set)
    .where(and(eq(schema.whatsappQuickReplies.id, id), eq(schema.whatsappQuickReplies.orgId, orgId)))
    .returning();
  if (!row) throw new NotFoundError("Quick reply not found");
  return replyView(row);
}

export async function deleteWhatsAppQuickReply(deps: Deps, userId: string, orgId: string, id: string) {
  await requireReply(deps, userId, orgId, id);
  await deps.db
    .delete(schema.whatsappQuickReplies)
    .where(and(eq(schema.whatsappQuickReplies.id, id), eq(schema.whatsappQuickReplies.orgId, orgId)));
  return { deleted: true };
}
