import type { ApprovalPortal, PortalCard, PortalItem, PubSub } from "@talos/adapters";
import { and, asc, type Database, eq, isNull, schema, sql } from "@talos/db";
import { type PortalColumn, portalColumnOf } from "./approval-portal";
import { planCard, schedulePlace } from "./approval-portal-plan";
import { type CardReviewStatus, cardReviews, tieSentCards } from "./approval-portal-reviews";
import {
  localDay,
  type PortalOpenTask,
  portalAssigneeNames,
  portalOpenTasks,
  portalZone,
  shiftDay,
} from "./approval-portal-watch";
import { requireChannelAccess } from "./channels";
import { openPersonAgentDm } from "./dms";
import { editorPosts, queueEditorFinals, syncEditorStages, taskReviewOf } from "./editor-delivery";
import { publishMessageCreated } from "./events";
import { assigneesOf, assigneesOfIssue } from "./issue-assignees";
import { projectByName } from "./issue-projects";
import {
  askAgentToImplement,
  commentIssue,
  createIssue,
  type IssueActor,
  type IssueStatus,
  rankIssue,
  updateIssue,
  type WorkActor,
} from "./issues";
import { insertMessage, messageView, postPersonMessage } from "./messages";
import { notifyMessage } from "./notification-producers";
import { portalAgentWork, portalTaskWork, receivedLine } from "./portal-agent-work";
import { type KeptPlace, keptPlaceOf, restoreVanishedCards } from "./portal-card-keep";
import { lastManualStatusChangesAt } from "./portal-task-apply";
import {
  derivePortalTaskTransition,
  PORTAL_STAGE_STATUS,
  type PortalTaskSyncReason,
  type PortalTaskTrigger,
} from "./portal-task-sync";
import { bringClientNotes } from "./review-rounds";
import { rightHandId } from "./right-hand";
import { fireRoutineEvent } from "./routines";
import { linkTaskThread } from "./task-conversation";
import { canonicalJson } from "./tools/json-schema";

const { agents, channels, issues, organizationMembers, organizations, users } = schema;

/**
 * A card of the approval portal's board is also a task of the workspace (ADR 9001 §11), so it is assigned to a person
 * or an agent, worked on and followed where every other task is. Nothing here asks a model: one pass compares each
 * card with its task and carries what changed on either side to the other. The card owns the post (type, caption,
 * files, dates, labels, list); title, description, production day, who has it and the stage are kept the same on both.
 *
 * What each side had at the last pass is kept on the task (`source.synced`), so a change is told from a difference:
 * the side that moved since then wins, the card when both did.
 */

export { PORTAL_STAGE_STATUS };

export interface PortalTaskDeps {
  db: Database;
  pubsub?: PubSub;
  log?: {
    info?: (message: string, details?: Record<string, unknown>) => void;
    warn: (message: string, details?: Record<string, unknown>) => void;
  };
  /**
   * The portal is this server's own (docs/adr/doug-0031-embedded-approval-portal.md): its clients are in this database,
   * so a workspace that made none has nothing to put in step and the pass is skipped. Absent for a bridge's portal,
   * whose clients live at the bridge: its cards and posts are always read.
   */
  embedded?: boolean;
}

interface Side {
  title: string;
  /** A hash: the text itself is on the card and the task. */
  description: string;
  due: string | null;
  lead: string | null;
}
interface Synced {
  /**
   * `kind`: the post's kind (reel, carousel…), kept for whoever reads the board from the tasks. `item`: the post at
   * the portal the card became, which is what a new version is put on. `note`: when the client last wrote on a post
   * they wait on a change of, so a second request made meanwhile is told from the first.
   */
  card: Side & { stage: PortalColumn; kind?: string; item?: string; note?: string } & KeptPlace;
  issue: Side & { status: IssueStatus };
}

type IssueRow = typeof issues.$inferSelect;
/** What a portal task keeps of its card; `shelved`: canceled because its card went to the client's materials. */
type PortalSource = Record<string, unknown> & { shelved?: boolean };

/** A stage the pass saw change at the portal's side: what the notices are made from. */
export interface PortalStageChange {
  issueId: string;
  number: number;
  client: string;
  cardId: string;
  title: string;
  /** The post's kind on its card (reel, carousel, image, story). */
  kind: string;
  from: PortalColumn;
  to: PortalColumn;
  assignee: WorkActor | null;
  /** The post at the portal, for a signed-in person; null while the card has no post there. */
  link: string | null;
  /** Who the portal says holds the post (a name of its own, as `heldBy` cleans it); null when it names nobody. */
  holder: string | null;
}

export interface PortalSyncResult {
  created: number;
  toTasks: number;
  toCards: number;
  changes: PortalStageChange[];
}

const NO_CHANNEL = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = (text: string) => Bun.hash(text).toString(36);

const cardSide = (card: PortalCard, stage: PortalColumn, note?: string | null): Synced["card"] => ({
  title: card.title,
  description: hash(card.description),
  due: card.produceOn,
  lead: card.members[0] ?? null,
  stage,
  kind: card.type,
  ...(card.item ? { item: card.item } : {}),
  ...(note && stage === "adjusting" ? { note } : {}),
  ...keptPlaceOf(card),
});
/** A task as the sync reads it: `lead` is the first of whoever has it (ADR 0188), the card's first member. */
type IssueSideRow = Pick<IssueRow, "title" | "description" | "dueDate" | "status"> & { lead: string | null };

const issueSide = (row: IssueSideRow): Synced["issue"] => ({
  title: row.title,
  description: hash(row.description),
  due: row.dueDate,
  lead: row.lead,
  status: row.status,
});

/** A task with its lead read from who has it: the first in their order, or nobody. */
const withLeadOf = async <T extends IssueRow>(db: Database, row: T): Promise<T & { lead: string | null }> => ({
  ...row,
  lead: (await assigneesOfIssue(db, row.id))[0]?.id ?? null,
});

/**
 * Who has a task once the card's lead is `lead`: the lead first, in place of the one before, everyone else staying
 * (ADR 0188); nobody first when the card has none.
 */
const leadFirst = (had: readonly WorkActor[], lead: WorkActor | null): WorkActor[] => {
  const rest = had.slice(1).filter((a) => !(lead && a.type === lead.type && a.id === lead.id));
  return lead ? [lead, ...rest] : rest;
};

/**
 * The workspace the portal's tasks live in: the one that already has them, else the installation's first. One
 * installation has one portal (its bridge is set by env vars), so its cards are one workspace's.
 */
export async function portalWorkspace(db: Database): Promise<string | null> {
  const [has] = await db
    .select({ orgId: issues.orgId })
    .from(issues)
    .where(sql`${issues.source}->>'type' = 'portal'`)
    .limit(1);
  if (has) return has.orgId;
  const [first] = await db.select({ id: organizations.id }).from(organizations).orderBy(asc(organizations.createdAt));
  return first?.id ?? null;
}

/**
 * Whether the installation's portal has a client at all (the portal's own tables, `approval-portal-clients.ts`): a
 * workspace that made none has nothing to put in step, so `portalTasksTick` skips the pass instead of reading every
 * card and post for nothing. A workspace whose portal is a bridge's makes no client here, and its task of the portal
 * (from a card before) keeps the pass going.
 */
async function hasPortalClients(db: Database): Promise<boolean> {
  const [client] = await db.select({ id: schema.portalClients.id }).from(schema.portalClients).limit(1);
  if (client) return true;
  const [task] = await db
    .select({ id: issues.id })
    .from(issues)
    .where(sql`${issues.source}->>'type' = 'portal'`)
    .limit(1);
  return Boolean(task);
}

/**
 * Whether the installation's portal is this workspace's (ADR 9001 §18): its clients, cards and posts are one
 * operation's, so a second workspace on the same server (another business) never sees them, nor do its agents get
 * the portal's tools. Once a workspace holds the portal's tasks the answer can't change, so it is kept per database.
 */
export async function portalHere(db: Database, orgId: string): Promise<boolean> {
  const known = settled.get(db);
  if (known) return known === orgId;
  const owner = await portalWorkspace(db);
  if (owner) {
    const [has] = await db
      .select({ id: issues.id })
      .from(issues)
      .where(and(eq(issues.orgId, owner), sql`${issues.source}->>'type' = 'portal'`))
      .limit(1);
    if (has) settled.set(db, owner);
  }
  return owner === orgId;
}
const settled = new WeakMap<Database, string>();

async function ownerOf(db: Database, orgId: string) {
  const [row] = await db
    .select({ userId: organizationMembers.userId, locale: users.locale })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.role, "owner")))
    .orderBy(asc(organizationMembers.createdAt))
    .limit(1);
  return row ?? null;
}

type Writers = NonNullable<Awaited<ReturnType<typeof writers>>>;

/** Who a pass writes as: the right hand, which every workspace has, else the owner. */
async function writers(db: Database, orgId: string) {
  const [owner, rightHand] = await Promise.all([ownerOf(db, orgId), rightHandId(db, orgId)]);
  if (!owner) return null;
  const person: IssueActor = { type: "person", userId: owner.userId };
  const script: IssueActor = rightHand ? { type: "agent", agentId: rightHand, channelId: NO_CHANNEL } : person;
  return { owner: owner.userId, locale: owner.locale, person, script, rightHand };
}

/** A member id on a card as a task's assignee: an agent of the workspace, a member, or nobody the task can take. */
async function assigneeOf(db: Database, orgId: string, id: string | null, seen: Map<string, WorkActor | null>) {
  if (!id) return null;
  const known = seen.get(id);
  if (known !== undefined) return known;
  let found: WorkActor | null = null;
  if (UUID.test(id)) {
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.id, id), isNull(agents.archivedAt)));
    if (agent) found = { type: "agent", id };
  }
  if (!found) {
    const [member] = await db
      .select({ userId: organizationMembers.userId })
      .from(organizationMembers)
      .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, id)));
    if (member) found = { type: "person", id };
  }
  seen.set(id, found);
  return found;
}

/**
 * A card's task's place on the task board (`board_rank`, lowest first), so whoever has the work sees it in the order
 * the team planned it (ADR 9001, addendum 2026-11-18): by production day, then the card's place in the schedule (its
 * list, then its order there). Always above zero, so a task a person put on top of a column (a negative rank) stays
 * there; a card with no production day comes after the dated ones.
 */
export const scheduleRank = (produceOn: string | null, place: number) => {
  const day = produceOn ? Math.floor(Date.parse(`${produceOn}T00:00:00Z`) / 86_400_000) : Number.NaN;
  return (Number.isFinite(day) ? day : 99_999) * 100_000_000 + place;
};

const stageOf = (card: PortalCard, items: Map<string, PortalItem>) =>
  planCard(
    card,
    new Map(
      card.item && items.has(`${card.client}/${card.item}`)
        ? [[card.item, items.get(`${card.client}/${card.item}`) as PortalItem]]
        : [],
    ),
  ).stage;

/** The stages a post with no card is given one in: the ones somebody still has something to do about. */
const ADOPTED: PortalColumn[] = ["approval", "adjusting", "approved"];
const ADOPT_AFTER_MS = 15 * 60_000;

/**
 * The name the portal gives whoever holds a post, as it goes into a line: letters, digits and spaces only, short.
 * It is the portal's word, not ours, so nothing else of it is kept.
 */
const heldBy = (name: string | null | undefined) =>
  (name ?? "")
    .replace(/[^\p{L}\p{N} ._-]/gu, "")
    .trim()
    .slice(0, 40) || null;

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/**
 * The workspace's people and agents by the name the portal knows an editor by (a first name or a handle), for the
 * ones only one of them answers to.
 */
async function editorsByName(db: Database, orgId: string) {
  const [people, team] = await Promise.all([
    db
      .select({ id: organizationMembers.userId, name: users.name, handle: organizationMembers.handle })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(eq(organizationMembers.orgId, orgId)),
    db
      .select({ id: agents.id, name: agents.name, handle: agents.handle })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.archivedAt))),
  ]);
  const found = new Map<string, string | null>();
  for (const one of [...people, ...team]) {
    const keys = new Set([plain(one.name.split(/\s+/)[0] ?? ""), plain(one.handle ?? "")]);
    for (const key of keys) {
      if (!key) continue;
      found.set(key, found.has(key) && found.get(key) !== one.id ? null : one.id);
    }
  }
  return new Map([...found].flatMap(([key, id]) => (id ? [[key, id] as const] : [])));
}

/** The card's members with `lead` first, in place of the one who led before. */
const withLead = (members: string[], lead: string | null, before: string | null) => {
  const rest = members.filter((m) => m !== lead && m !== before);
  return lead ? [lead, ...rest] : rest;
};

async function saveSynced(
  db: Database,
  row: IssueRow,
  client: string,
  cardId: string,
  synced: Synced,
  /** What the team decided in Review at this pass; undefined: kept as it was. */
  reviewNow?: CardReviewStatus | null,
) {
  const kept = row.source as { nudged?: string; asked?: { at: string; told?: boolean }; review?: CardReviewStatus };
  const nudged = kept.nudged;
  const review = reviewNow === undefined ? kept.review : (reviewNow ?? undefined);
  // Since when the client waits on a change: kept while the post is still theirs to get back.
  const asked = synced.card.stage === "adjusting" ? kept.asked : undefined;
  const source = {
    type: "portal" as const,
    client,
    cardId,
    synced,
    ...(nudged ? { nudged } : {}),
    ...(asked ? { asked } : {}),
    ...(review ? { review } : {}),
  };
  // Compared with the keys in one order: jsonb hands an object back with its keys reordered, so a plain stringify
  // never matched and every pass wrote every card again.
  if (canonicalJson(row.source) === canonicalJson(source)) return;
  await db.update(issues).set({ source }).where(eq(issues.id, row.id));
}

const reload = async (db: Database, id: string) => (await db.select().from(issues).where(eq(issues.id, id)))[0];

/**
 * One pass over the board (or over `only`, one card): a card with no task gets one, and each pair is brought to
 * agree. Safe to run at any time and twice: what already agrees is left alone. A card whose task was deleted keeps
 * none (it says which it had), and a task whose card is gone is left as it is: the pass never deletes either.
 */
export function syncPortalTasks(
  deps: PortalTaskDeps,
  portal: ApprovalPortal,
  orgId: string,
  only?: { cardId: string },
): Promise<PortalSyncResult> {
  // One pass at a time in a process: a card made a moment ago is never given two tasks by two passes.
  const pass = passes.then(() => onePass(deps, portal, orgId, only));
  passes = pass.catch(() => {});
  return pass;
}

let passes: Promise<unknown> = Promise.resolve();

async function onePass(
  deps: PortalTaskDeps,
  portal: ApprovalPortal,
  orgId: string,
  only?: { cardId: string },
): Promise<PortalSyncResult> {
  const { db } = deps;
  const result: PortalSyncResult = { created: 0, toTasks: 0, toCards: 0, changes: [] };
  const who = await writers(db, orgId);
  if (!who) return result;
  const [allCards, allItems] = await Promise.all([portal.cards(), portal.items()]);
  const items = new Map(allItems.map((item) => [`${item.client}/${item.id}`, item]));
  let names: Map<string, string> | null = null;
  const byName = async () => {
    names ??= await editorsByName(db, orgId);
    return names;
  };
  if (!only) {
    // A card is never lost from the schedule (docs/adr/doug-0065-cards-stay.md): one gone with nobody deleting it comes
    // back where it was, before a post without a card is given a new one.
    try {
      await restoreVanishedCards({ ...deps, writer: who.script }, portal, orgId, allCards, allItems);
    } catch (error) {
      deps.log?.warn("approval portal: vanished cards could not be put back", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    // A post that went up some other way and is still open gets a card, so it has a task like any other: what the
    // client says about it reaches someone. Posts already scheduled or out are left as the portal has them.
    const carded = new Set(allCards.flatMap((card) => (card.item ? [`${card.client}/${card.item}`] : [])));
    const people = await byName();
    for (const item of allItems) {
      if (carded.has(`${item.client}/${item.id}`) || !ADOPTED.includes(portalColumnOf(item))) continue;
      // One that just went up may be a card's own post, a moment before the card is tied to it.
      const made = item.createdAt ? Date.parse(item.createdAt) : Number.NaN;
      if (Number.isFinite(made) && Date.now() - made < ADOPT_AFTER_MS) continue;
      try {
        const editor = item.editor ? people.get(plain(item.editor)) : undefined;
        allCards.push(
          await portal.createCard(
            item.client,
            {
              title: item.title.slice(0, 120) || item.id,
              type: item.type,
              item: item.id,
              ...(editor ? { members: [editor] } : {}),
            },
            "sync",
          ),
        );
      } catch (error) {
        deps.log?.warn("approval portal: a post could not be given a card", {
          item: item.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  const cards = only ? allCards.filter((card) => card.id === only.cardId) : allCards;
  if (cards.length === 0) return result;
  // A card the team approved and a person sent from the schedule: its review is the post's from now on.
  try {
    await tieSentCards(db, orgId, cards, items);
  } catch (error) {
    deps.log?.warn("approval portal: sent cards could not be tied to their reviews", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const reviews = await cardReviews(db, orgId, cards);
  // Read over every card, whichever this pass looks at: a card's place never depends on which pass reads it.
  const place = await schedulePlace(
    portal,
    allCards.filter((card) => !card.material && !card.finance),
  );
  const rows = await db
    .select()
    .from(issues)
    .where(and(eq(issues.orgId, orgId), sql`${issues.source}->>'type' = 'portal'`));
  const byCard = new Map(rows.map((row) => [(row.source as { cardId?: string }).cardId ?? "", row]));
  const seen = new Map<string, WorkActor | null>();
  const postOf = (card: PortalCard) => (card.item ? items.get(`${card.client}/${card.item}`) : undefined);
  /**
   * Who the portal says holds a post (its designer, a video's editor), when one person or agent of the workspace
   * answers to that name: a change the client asks for on a post nobody has here goes to them (ADR 9001 §17).
   */
  const holderOf = async (card: PortalCard) => {
    const name = postOf(card)?.editor;
    const id = name ? (await byName()).get(plain(name)) : undefined;
    return id ? await assigneeOf(db, orgId, id, seen) : null;
  };
  const projects = new Map<string, string>();
  for (const row of rows) {
    const client = (row.source as { client?: string }).client;
    if (client && row.projectId && !projects.has(client)) projects.set(client, row.projectId);
  }
  // Who has each task, read once for the board (one read per card before).
  const assigned = await assigneesOf(
    db,
    rows.map((r) => r.id),
  );
  const manualChanges = await lastManualStatusChangesAt(
    db,
    orgId,
    rows.map((r) => r.id),
  );
  const passNowMs = Date.now();

  for (const card of cards) {
    try {
      const stage = stageOf(card, items);
      const post = postOf(card);
      const eventAtMs = portalEventTimestampMs(card, post);
      const row = byCard.get(card.id);
      if (card.finance) {
        // A client's finance (ADR 9001 §21) is private and nobody's work: it gets no task, nothing of it is said
        // anywhere, and the task it had (the work was delivered) is closed as done.
        if (row) {
          const transition = derivePortalTaskTransition({
            currentStatus: row.status,
            trigger: { kind: "portal_stage", stage, finance: true },
            nowMs: passNowMs,
            lastManualStatusChangeAtMs: manualChanges.get(row.id) ?? null,
            eventAtMs: eventAtMs ?? passNowMs,
          });
          if (transition.changed) {
            await updateIssue({ db, pubsub: deps.pubsub }, who.script, orgId, row.id, {
              status: transition.nextStatus,
              autoStatus: { reason: transition.reason, details: { client: card.client, cardId: card.id } },
            });
          }
        }
        continue;
      }
      if (card.material) {
        // A client's material (ADR 9001 §20) is nobody's work: it gets no task, and an open one is put aside, marked
        // so it opens again if the card goes back to the schedule.
        if (row) {
          const transition = derivePortalTaskTransition({
            currentStatus: row.status,
            trigger: { kind: "portal_stage", stage, material: true },
            nowMs: passNowMs,
            lastManualStatusChangeAtMs: manualChanges.get(row.id) ?? null,
            eventAtMs: eventAtMs ?? passNowMs,
          });
          if (transition.changed) {
            await updateIssue({ db, pubsub: deps.pubsub }, who.script, orgId, row.id, {
              status: transition.nextStatus,
              autoStatus: { reason: transition.reason, details: { client: card.client, cardId: card.id } },
            });
            await db
              .update(issues)
              .set({ source: { ...(row.source as PortalSource), shelved: true } })
              .where(eq(issues.id, row.id));
          }
        }
        continue;
      }
      if (row && (row.source as PortalSource).shelved) {
        // Back from the materials: its task opens again where the card stands, and the pair agrees from there.
        const transition = derivePortalTaskTransition({
          currentStatus: row.status,
          trigger: { kind: "portal_stage", stage, postStatus: post?.status ?? null, unshelved: true },
          nowMs: passNowMs,
          lastManualStatusChangeAtMs: manualChanges.get(row.id) ?? null,
          eventAtMs: eventAtMs ?? passNowMs,
        });
        if (transition.changed) {
          await updateIssue({ db, pubsub: deps.pubsub }, who.script, orgId, row.id, {
            status: transition.nextStatus,
            autoStatus: { reason: transition.reason, details: { client: card.client, cardId: card.id, stage } },
          });
        }
        const fresh = (await reload(db, row.id)) ?? row;
        await saveSynced(db, fresh, card.client, card.id, {
          card: cardSide(card, stage, post?.lastNote?.at),
          issue: issueSide(await withLeadOf(db, fresh)),
        });
        continue;
      }
      if (!row) {
        // Its task was deleted on purpose, or it is out already: neither gets a task now.
        if (card.task || stage === "posted") continue;
        let projectId = projects.get(card.client);
        if (!projectId) {
          projectId = (await projectByName({ db, pubsub: deps.pubsub }, orgId, card.client, "new")).id;
          projects.set(card.client, projectId);
        }
        const held = stage === "adjusting" && card.members.length === 0 ? await holderOf(card) : null;
        const assignee = held ?? (await assigneeOf(db, orgId, card.members[0] ?? null, seen));
        const made = await createIssue({ db, pubsub: deps.pubsub }, who.person, orgId, {
          title: card.title,
          description: card.description,
          dueDate: card.produceOn,
          assignees: assignee ? [assignee] : [],
          projectId,
          source: { type: "portal", client: card.client, cardId: card.id },
        });
        const initial = derivePortalTaskTransition({
          currentStatus: "todo",
          trigger: {
            kind: "portal_stage",
            stage,
            postStatus: post?.status ?? null,
            cardDone: card.done && !card.item,
          },
          nowMs: passNowMs,
        });
        await updateIssue({ db, pubsub: deps.pubsub }, who.script, orgId, made.id, {
          ...(initial.changed
            ? {
                status: initial.nextStatus,
                autoStatus: {
                  reason: initial.reason,
                  details: {
                    client: card.client,
                    cardId: card.id,
                    stage,
                    ...(post ? { postStatus: post.status } : {}),
                  },
                },
              }
            : {}),
          boardRank: scheduleRank(card.produceOn, place(card)),
        });
        const tied = await portal.updateCard(
          card.id,
          { task: made.id, ...(held ? { members: [held.id] } : {}) },
          "sync",
        );
        const fresh = await reload(db, made.id);
        if (fresh)
          await saveSynced(db, fresh, card.client, card.id, {
            card: cardSide(tied, stage, post?.lastNote?.at),
            issue: issueSide(await withLeadOf(db, fresh)),
          });
        result.created++;
        // Made while the client already waits on a change: said and handed on like one that came in just now.
        if (stage === "adjusting") {
          result.changes.push({
            issueId: made.id,
            number: made.number,
            client: card.client,
            cardId: card.id,
            title: card.title,
            kind: card.type,
            from: "approval",
            to: stage,
            assignee,
            link: post?.link || null,
            holder: heldBy(post?.editor),
          });
        }
        continue;
      }

      const was = (row.source as { synced?: Synced }).synced ?? null;
      const noteAt = post?.lastNote?.at ?? null;
      const had = assigned.get(row.id) ?? [];
      const rowLead = had[0]?.id ?? null;
      const now = { card: cardSide(card, stage, noteAt), issue: issueSide({ ...row, lead: rowLead }) };
      const toTask: Parameters<typeof updateIssue>[4] = {};
      const toCard: Parameters<ApprovalPortal["updateCard"]>[1] = {};
      // Each field on its own: the card's change goes to the task; else the task's goes to the card.
      const moved = <K extends keyof Side>(key: K) => ({
        card: !was || was.card[key] !== now.card[key],
        issue: Boolean(was) && was?.issue[key] !== now.issue[key],
      });
      const title = moved("title");
      if (title.card) {
        if (row.title !== card.title) toTask.title = card.title;
      } else if (title.issue) toCard.title = row.title.slice(0, 120);
      const description = moved("description");
      if (description.card) {
        if (row.description !== card.description) toTask.description = card.description;
      } else if (description.issue) toCard.description = row.description.slice(0, 20_000);
      const due = moved("due");
      if (due.card) {
        if (row.dueDate !== card.produceOn) toTask.dueDate = card.produceOn;
      } else if (due.issue) toCard.produceOn = row.dueDate;
      const lead = moved("lead");
      if (lead.card) {
        const assignee = await assigneeOf(db, orgId, now.card.lead, seen);
        const same = (assignee?.id ?? null) === rowLead;
        // A member the task can't take (someone who left) leaves the task's assignee as it is. The card's lead is the
        // task's first assignee; the others stay on it.
        if (!same && (assignee || !now.card.lead)) toTask.assignees = leadFirst(had, assignee);
      } else if (lead.issue) {
        toCard.members = withLead(card.members, rowLead, was?.card.lead ?? null);
      }
      const manualAt = manualChanges.get(row.id) ?? null;
      const stageMoved = !was || was.card.stage !== stage;
      if (stageMoved) {
        const transition = derivePortalTaskTransition({
          currentStatus: row.status,
          trigger: {
            kind: "portal_stage",
            stage,
            fromStage: was?.card.stage ?? null,
            postStatus: post?.status ?? null,
            cardDone: card.done && !card.item,
          },
          nowMs: passNowMs,
          lastManualStatusChangeAtMs: manualAt,
          // A live stage transition observed since the last pass falls back to `passNowMs` when the portal adapter
          // carries no wall-clock timestamp; an initial sync (`!was`) does not override a recent manual move.
          eventAtMs: eventAtMs ?? (was ? passNowMs : null),
        });
        if (transition.changed) {
          toTask.status = transition.nextStatus;
          toTask.autoStatus = {
            reason: transition.reason,
            details: {
              client: card.client,
              cardId: card.id,
              stage,
              ...(post ? { itemId: post.id, postStatus: post.status } : {}),
            },
          };
        }
      } else if (was && was.issue.status !== row.status && !card.item) {
        // Before the post goes up the task's board moves the card too; after, the stage is the portal's alone.
        const state = row.status === "todo" ? "todo" : row.status === "in_progress" ? "doing" : null;
        if (state && state !== card.state) toCard.state = state;
      }
      // What the team decided in Review moves the task, once per decision, while the post isn't with the client: in
      // Review and approved (waiting to go up) it is in review, sent back it is in progress again. The stage the
      // portal gives the post once it is sent is the task's from then on (ADR 9001, addendum 2026-11-18).
      const reviewNow = card.item || card.done ? null : (reviews.get(card.id)?.status ?? null);
      const reviewWas = (row.source as { review?: CardReviewStatus }).review ?? null;
      if (reviewNow && reviewNow !== reviewWas && toTask.status === undefined) {
        const transition = derivePortalTaskTransition({
          currentStatus: row.status,
          trigger: { kind: "team_review", reviewStatus: reviewNow },
          nowMs: passNowMs,
          lastManualStatusChangeAtMs: manualAt,
          eventAtMs: passNowMs,
        });
        if (transition.changed) {
          toTask.status = transition.nextStatus;
          toTask.autoStatus = {
            reason: transition.reason,
            details: { client: card.client, cardId: card.id, reviewStatus: reviewNow },
          };
        }
      }
      // The schedule orders its tasks: a card moved in its list, to another list or to another day moves its task.
      const rank = scheduleRank(toTask.dueDate !== undefined ? toTask.dueDate : row.dueDate, place(card));
      const reRank = row.boardRank !== rank && row.status !== "done" && row.status !== "canceled";
      // A change the client asked for, on a post nobody has: whoever the portal says holds it takes it.
      if (stageMoved && stage === "adjusting" && !rowLead && !now.card.lead && toTask.assignees === undefined) {
        const held = await holderOf(card);
        if (held) {
          toTask.assignees = [held];
          toCard.members = withLead(card.members, held.id, null);
        }
      }

      let issueNow: IssueSideRow = { ...row, lead: rowLead };
      if (Object.keys(toTask).length > 0) {
        // A change of status puts a task on top of its column: its place in the schedule is given with it.
        await updateIssue({ db, pubsub: deps.pubsub }, who.script, orgId, row.id, {
          ...toTask,
          ...(toTask.status && toTask.status !== "done" && toTask.status !== "canceled" ? { boardRank: rank } : {}),
          ...(reRank ? { boardRank: rank } : {}),
        });
        issueNow = await withLeadOf(db, (await reload(db, row.id)) ?? row);
        result.toTasks++;
      } else if (reRank) {
        await rankIssue({ db, pubsub: deps.pubsub }, orgId, row.id, rank);
      }
      let cardNow = card;
      if (Object.keys(toCard).length > 0) {
        cardNow = await portal.updateCard(card.id, toCard, "sync");
        result.toCards++;
      }
      if (!card.task) await portal.updateCard(card.id, { task: row.id }, "sync");
      const stageNow = cardNow.item ? stage : cardNow.state;
      await saveSynced(
        db,
        row,
        card.client,
        card.id,
        { card: cardSide(cardNow, stageNow, noteAt), issue: issueSide(issueNow) },
        reviewNow,
      );
      // The client wrote again on a post they already wait on a change of: one more request, told like the first.
      const again =
        !stageMoved && stage === "adjusting" && Boolean(was?.card.note && noteAt && was.card.note !== noteAt);
      if (was && (stageMoved || again)) {
        const assignee: WorkActor | null = issueNow.lead
          ? ((await assigneeOf(db, orgId, issueNow.lead, seen)) ?? null)
          : null;
        result.changes.push({
          issueId: row.id,
          number: row.number,
          client: card.client,
          cardId: card.id,
          title: card.title,
          kind: card.type,
          from: was.card.stage,
          to: stage,
          assignee,
          link: post?.link || null,
          holder: heldBy(post?.editor),
        });
      }
    } catch (error) {
      // One card that can't be brought in step never stops the others: the next pass tries it again.
      deps.log?.warn("approval portal: a card and its task could not be put in step", {
        card: card.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}

/** The task that stands for a card, when it has one. */
export async function portalTaskOf(db: Database, orgId: string, cardId: string) {
  const [row] = await db
    .select()
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        sql`${issues.source}->>'type' = 'portal'`,
        sql`${issues.source}->>'cardId' = ${cardId}`,
      ),
    );
  return row ?? null;
}

/** Each card's task as the board shows it: its number and who has it. */
export async function portalTaskRefs(db: Database, orgId: string) {
  const rows = await db
    .select({
      id: issues.id,
      number: issues.number,
      source: issues.source,
    })
    .from(issues)
    .where(and(eq(issues.orgId, orgId), sql`${issues.source}->>'type' = 'portal'`));
  // The board shows one: the first of whoever has the task (ADR 0188), the card's lead.
  const who = await assigneesOf(
    db,
    rows.map((r) => r.id),
  );
  return new Map(
    rows.map((row) => [
      (row.source as { cardId?: string }).cardId ?? "",
      { id: row.id, number: row.number, assignee: (who.get(row.id)?.[0] ?? null) as WorkActor | null },
    ]),
  );
}

/**
 * A person put an agent on a card: the task reaches the agent at once, as "ask an agent" on the task does, and starts
 * now or waits its turn in the agent's queue (docs/adr/doug-0104-portal-agent-queue.md). Once per card and agent:
 * while the agent is on the task or it waits in line, saving the card again starts nothing. The agent then tells the
 * person in their conversation that it got the task, and whether it is on it or where it is in line. Returns false
 * when the card has no task, the agent already has it, or the agent isn't one the person may ask.
 */
export async function startPortalAgent(
  deps: PortalTaskDeps,
  userId: string,
  orgId: string,
  cardId: string,
  agentId: string,
) {
  const row = await portalTaskOf(deps.db, orgId, cardId);
  if (!row || !deps.pubsub) return false;
  if ((await portalTaskWork(deps.db, orgId, row.id))?.agentId === agentId) return false;
  await askAgentToImplement({ db: deps.db, pubsub: deps.pubsub }, userId, orgId, row.id, agentId, undefined, {
    queue: true,
  });
  await tellReceived(deps, userId, orgId, row, agentId).catch((error) =>
    deps.log?.warn("approval portal: the agent couldn't say it got the task", {
      task: row.id,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return true;
}

/** The agent's line to the person, in their conversation with it: it got the task, and it is on it or in line. */
async function tellReceived(
  deps: PortalTaskDeps,
  userId: string,
  orgId: string,
  task: { id: string; number: number; title: string },
  agentId: string,
) {
  const pubsub = deps.pubsub;
  if (!pubsub) return;
  const [person] = await deps.db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
  const work = await portalTaskWork(deps.db, orgId, task.id);
  const dm = await openPersonAgentDm(deps.db, orgId, userId, agentId);
  const message = await insertMessage(deps.db, {
    orgId,
    channelId: dm.id,
    // Written by code as the agent, outside any run: it wakes nobody.
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: receivedLine(person?.locale, task, work),
    meta: { issueId: task.id, portalReceived: { state: work?.state ?? "working", place: work?.place ?? null } },
  });
  await publishMessageCreated(pubsub, messageView(message));
  await notifyMessage({ db: deps.db, pubsub }, orgId, message.id).catch(() => undefined);
}

/** A card deleted by someone: its task is canceled, never deleted (its conversation and history stay). */
export async function cancelPortalTask(deps: PortalTaskDeps, actor: IssueActor, orgId: string, cardId: string) {
  const row = await portalTaskOf(deps.db, orgId, cardId);
  if (!row || row.status === "done" || row.status === "canceled") return;
  await updateIssue({ db: deps.db, pubsub: deps.pubsub }, actor, orgId, row.id, { status: "canceled" });
}

type NoticeLocale = "pt-BR" | "en";
const NOTICES: Record<NoticeLocale, Partial<Record<PortalColumn, (title: string) => string>>> = {
  "pt-BR": {
    approval: (t) => `"${t}" subiu para a aprovação do cliente.`,
    adjusting: (t) => `O cliente pediu ajuste em "${t}". O pedido está no cartão da Gestão de projetos.`,
    approved: (t) => `O cliente aprovou "${t}". Já pode ser agendado.`,
    scheduled: (t) => `"${t}" está agendado.`,
    posted: (t) => `"${t}" foi publicado.`,
  },
  en: {
    approval: (t) => `"${t}" went up for the client's approval.`,
    adjusting: (t) => `The client asked for a change on "${t}". The request is on the card in Gestão de projetos.`,
    approved: (t) => `The client approved "${t}". It can be scheduled now.`,
    scheduled: (t) => `"${t}" is scheduled.`,
    posted: (t) => `"${t}" is out.`,
  },
};
/**
 * What a change the client asked for adds to those lines (ADR 9001 §17): its new version going up, what a person who
 * has the post is asked to do, and the post's own address at the portal.
 */
const VERSION_NOTICES: Record<
  NoticeLocale,
  {
    up: (title: string) => string;
    more: (title: string) => string;
    yours: string;
    /** For a post whose video an editor sends from the task (doug-0012): the task takes the new version. */
    yoursHere: string;
    at: (link: string) => string;
  }
> = {
  "pt-BR": {
    up: (t) => `A nova versão de "${t}" já está no portal, pronta para o cliente aprovar.`,
    more: (t) =>
      `O cliente pediu mais um ajuste em "${t}", antes de a nova versão subir. O pedido está no cartão da Gestão de projetos.`,
    yours: "Quando terminar, suba a nova versão direto no portal.",
    yoursHere: "Quando terminar, mande a nova versão aqui na tarefa, em Enviar vídeo: ela vai direto para o cliente.",
    at: (link) => `Abrir no portal: ${link}`,
  },
  en: {
    up: (t) => `The new version of "${t}" is at the portal, ready for the client to approve.`,
    more: (t) =>
      `The client asked for one more change on "${t}", before the new version went up. The request is on the card in Gestão de projetos.`,
    yours: "When it is done, put the new version up at the portal itself.",
    yoursHere:
      "When it is done, send the new version here on the task, with Send video: it goes straight to the client.",
    at: (link) => `Open at the portal: ${link}`,
  },
};
/** The lines about a post's day, said once each: the day it is for, and the day after when it still isn't up. */
const DATE_NOTICES: Record<NoticeLocale, Record<"today" | "late", (title: string) => string>> = {
  "pt-BR": {
    today: (t) => `"${t}" é para hoje.`,
    late: (t) => `"${t}" era para ontem e ainda não subiu para aprovação.`,
  },
  en: {
    today: (t) => `"${t}" is for today.`,
    late: (t) => `"${t}" was for yesterday and hasn't gone up for approval yet.`,
  },
};
/** What the assistant is told in its owner's conversation with it about the posts nobody has. */
const UNOWNED: Record<
  NoticeLocale,
  { head: string; why: Record<"adjusting" | "today" | "late", string>; held: (name: string) => string }
> = {
  "pt-BR": {
    head: "Aviso automático da Gestão de projetos: estes posts estão sem responsável. Passe cada um para quem deve fazer e me diga em uma linha com quem ficou.",
    why: { adjusting: "o cliente pediu ajuste", today: "é para hoje", late: "era para ontem" },
    held: (name) => `; na Gestão está com ${name}, que não está neste workspace`,
  },
  en: {
    head: "Automatic notice from Gestão de projetos: nobody has these posts. Hand each to whoever should make it and tell me in one line who has it.",
    why: { adjusting: "the client asked for a change", today: "it is for today", late: "it was for yesterday" },
    held: (name) => `; in Gestão ${name} has it, who isn't in this workspace`,
  },
};
const localeOf = (locale: string | null | undefined): NoticeLocale =>
  locale?.toLowerCase().startsWith("pt") ? "pt-BR" : "en";

interface Unowned {
  number: number;
  title: string;
  client: string;
  kind: string | null;
  why: "adjusting" | "today" | "late";
  /** Who the portal says has it, when nobody of the workspace answers to that name. */
  holder?: string | null;
}

/**
 * Posts nobody has, given to the workspace's assistant to hand on (ADR 9001 §12): one message in its owner's own
 * conversation with it, the only place it may assign a task, written by code in the owner's name and saying so. The
 * assistant decides who (the one judgment here that isn't a rule); nothing a client wrote goes in the message.
 */
async function askAssistant(deps: PortalTaskDeps, orgId: string, who: Writers, unowned: Unowned[]) {
  if (unowned.length === 0 || !who.rightHand || !deps.pubsub) return;
  const words = UNOWNED[localeOf(who.locale)];
  const dm = await openPersonAgentDm(deps.db, orgId, who.owner, who.rightHand);
  const listed = unowned.slice(0, 20);
  const body = [
    words.head,
    ...listed.map(
      (u) =>
        `- #${u.number} "${u.title.slice(0, 120)}" (${u.client}${u.kind ? `, ${u.kind}` : ""}): ${words.why[u.why]}${
          u.holder ? words.held(u.holder) : ""
        }`,
    ),
  ].join("\n");
  await postPersonMessage({ db: deps.db, pubsub: deps.pubsub }, who.owner, orgId, dm.id, {
    body,
    origin: "portal",
    meta: { readOutside: true, portalUnowned: listed.map((u) => u.number) },
  });
}

/**
 * The stages a client's group hears about: what the client did, and the post going out. A new version going up after
 * a change the client asked for is said there too (`redone`).
 */
const GROUP_STAGES: PortalColumn[] = ["adjusting", "approved", "posted"];

/** The client's group: the open channel whose name carries the client's id (`acme` → `#acme`, `#clientes-acme`). */
async function clientChannel(db: Database, orgId: string, client: string) {
  const rows = await db
    .select({ id: channels.id, name: channels.name, displayName: channels.displayName })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.kind, "channel"), isNull(channels.archivedAt)));
  const plain = (text: string | null) =>
    (text ?? "")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const wanted = plain(client);
  if (!wanted) return null;
  const hit = rows.filter((row) => plain(row.name).includes(wanted) || plain(row.displayName).includes(wanted));
  // The shortest name is the client's own group rather than one that only mentions it.
  return hit.sort((a, b) => a.name.length - b.name.length)[0] ?? null;
}

/** The head of a card's conversation in its client's group. */
const CARD_THREAD_HEAD: Record<NoticeLocale, (title: string, number: number | null) => string> = {
  "pt-BR": (t, n) => (n === null ? `Cartão "${t}"` : `Tarefa #${n} · "${t}"`),
  en: (t, n) => (n === null ? `Card "${t}"` : `Task #${n} · "${t}"`),
};

/**
 * A card's conversation in its client's group (ADR 9001, addendum 2026-12-10): what a person asks about a card from
 * Gestão de projetos is said there, one thread per card, so the client's group keeps every request and what was done,
 * to open again. Made on first use, its root written by code in the asker's name (it starts no run); found again by
 * `meta.portalCardThread` or by the task holding it. When the card's task has no conversation yet, the thread becomes
 * it (ADR doug-0018), so the work on the task is said there too. Null when the client has no group the person reads:
 * the app then asks in the agent's DM, as before.
 */
export async function portalCardThread(
  deps: PortalTaskDeps,
  userId: string,
  orgId: string,
  card: { id: string; client: string; title: string },
): Promise<{ channelId: string; rootId: string; created: boolean } | null> {
  const { db, pubsub } = deps;
  const group = await clientChannel(db, orgId, card.client);
  if (!group) return null;
  const reads = await requireChannelAccess(db, userId, orgId, group.id).then(
    () => true,
    () => false,
  );
  if (!reads) return null;
  const task = await portalTaskOf(db, orgId, card.id);
  if (task?.threadChannelId === group.id && task.threadRootId) {
    return { channelId: group.id, rootId: task.threadRootId, created: false };
  }
  const [kept] = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.orgId, orgId),
        eq(schema.messages.channelId, group.id),
        isNull(schema.messages.threadId),
        isNull(schema.messages.deletedAt),
        sql`${schema.messages.meta}->'portalCardThread'->>'cardId' = ${card.id}`,
      ),
    )
    .limit(1);
  if (kept) return { channelId: group.id, rootId: kept.id, created: false };
  const [person] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
  const head = CARD_THREAD_HEAD[localeOf(person?.locale)](card.title.slice(0, 200), task?.number ?? null);
  const root = await insertMessage(db, {
    orgId,
    channelId: group.id,
    author: { type: "person", userId },
    body: head,
    origin: "portal",
    meta: { portalCardThread: { client: card.client, cardId: card.id } },
  });
  if (task) await linkTaskThread(db, task.id, { channelId: group.id, rootId: root.id }).catch(() => null);
  if (pubsub) await publishMessageCreated(pubsub, messageView(root));
  return { channelId: group.id, rootId: root.id, created: true };
}

/**
 * What follows a stage that changed at the portal, all of it written by code (ADR 9001 §11): a line in the task's
 * conversation for whoever follows it, the same line in the client's group, and the agent that has the task started
 * again when the client asked for a change. The client's own words are never copied: they stay on the card, where an
 * agent reads them as outside text.
 */
export async function announcePortalStages(deps: PortalTaskDeps, orgId: string, changes: PortalStageChange[]) {
  const { db, pubsub } = deps;
  if (changes.length === 0 || !pubsub) return;
  const who = await writers(db, orgId);
  if (!who) return;
  const locale = localeOf(who.locale);
  const unowned: Unowned[] = [];
  for (const change of changes) {
    try {
      const words = VERSION_NOTICES[locale];
      // Back with the client after a change they asked for: the new version is up, whoever put it there.
      const redone = change.from === "adjusting" && change.to === "approval";
      const more = change.from === "adjusting" && change.to === "adjusting";
      const line = redone
        ? words.up(change.title)
        : more
          ? words.more(change.title)
          : NOTICES[locale][change.to]?.(change.title);
      const at = change.link ? ` ${words.at(change.link)}` : "";
      if (line && who.rightHand) {
        // A person who has it is named, so the line reaches them wherever they are, and told where the new version
        // goes: the portal itself takes it from them.
        const to = change.to === "adjusting" && change.assignee?.type === "person" ? change.assignee.id : null;
        const name = to ? await mentionOf(db, orgId, to) : "";
        const here = to ? Boolean(await taskReviewOf(db, orgId, change.issueId)) : false;
        const said = await commentIssue(
          { db, pubsub },
          who.script,
          orgId,
          change.issueId,
          `${name}${line}${to ? ` ${here ? words.yoursHere : words.yours}` : ""}${at}`,
        );
        await notifyMessage({ db, pubsub }, orgId, said.id).catch(() => {});
        const group = redone || GROUP_STAGES.includes(change.to) ? await clientChannel(db, orgId, change.client) : null;
        if (group) {
          const message = await insertMessage(db, {
            orgId,
            channelId: group.id,
            author: { type: "agent", agentId: who.rightHand, runId: null, hop: 1, stretchId: null },
            body: `${line}${at}`,
            meta: { portalNotice: { client: change.client, cardId: change.cardId, stage: change.to } },
          });
          await publishMessageCreated(pubsub, messageView(message));
        }
      }
      if (change.to === "adjusting" || change.to === "approved") {
        const eventName = change.to === "approved" ? "portal.post_approved" : "portal.adjust_requested";
        await fireRoutineEvent(
          { db },
          orgId,
          eventName,
          {
            summary:
              change.to === "approved"
                ? `Portal card "${change.title}" approved by client ${change.client} (task #${change.number})`
                : `Client ${change.client} requested adjustments on "${change.title}" (task #${change.number})`,
            client: change.client,
            cardId: change.cardId,
            issueId: change.issueId,
            number: change.number,
            stage: change.to,
          },
          {
            dedupeKey: `${eventName}:card:${change.client}:${change.cardId}`,
          },
        ).catch(() => 0);
      }
      if (change.to === "adjusting") {
        // Since when the client waits: what `watchPortalAdjustments` reads.
        await db
          .update(issues)
          .set({
            source: sql`${issues.source} || ${JSON.stringify({ asked: { at: new Date().toISOString() } })}::jsonb`,
          })
          .where(eq(issues.id, change.issueId));
        // The agent that has it starts on the change at once; a post nobody has goes to the assistant to hand on.
        if (change.assignee?.type === "agent") {
          await askAgentToImplement({ db, pubsub }, who.owner, orgId, change.issueId, change.assignee.id);
        } else if (!change.assignee) {
          unowned.push({ ...change, why: "adjusting" });
        }
      }
    } catch (error) {
      deps.log?.warn("approval portal: a stage's notice could not be written", {
        card: change.cardId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await askAssistant(deps, orgId, who, unowned).catch((error: unknown) =>
    deps.log?.warn("approval portal: the assistant could not be told of posts nobody has", {
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

/** `@handle ` of a person, to open a line that is for them; "" when they have none. */
async function mentionOf(db: Database, orgId: string, userId: string) {
  const [row] = await db
    .select({ handle: organizationMembers.handle })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.userId, userId)));
  return row?.handle ? `@${row.handle} ` : "";
}

/** The hour of the day, in the owner's time, from which the day's lines are written. */
const DATES_FROM_HOUR = 8;

/**
 * The posts' days, watched by code (ADR 9001 §12): on the day a post is to be made, and the day after when it still
 * hasn't gone up, the assistant says so once in the task's conversation, naming the person who has it. A post nobody
 * has goes to the assistant to hand on. Older ones are not gone over again: the assistant's own view lists them.
 */
export async function watchPortalDates(deps: PortalTaskDeps, orgId: string, at = new Date()) {
  const { db, pubsub } = deps;
  if (!pubsub) return 0;
  const who = await writers(db, orgId);
  if (!who?.rightHand) return 0;
  const { day, hour } = localDay(await portalZone(db, orgId, who.owner), at);
  if (hour < DATES_FROM_HOUR) return 0;
  const yesterday = shiftDay(day, -1);
  const due: { task: PortalOpenTask; kind: "today" | "late"; key: string }[] = [];
  for (const task of await portalOpenTasks(db, orgId)) {
    if (task.stage !== "todo" && task.stage !== "doing") continue;
    const kind = task.due === day ? "today" : task.due === yesterday ? "late" : null;
    if (!kind) continue;
    const key = `${task.due}:${kind}`;
    if (task.nudged !== key) due.push({ task, kind, key });
  }
  if (due.length === 0) return 0;
  const locale = localeOf(who.locale);
  const unowned: Unowned[] = [];
  let said = 0;
  // Who is at work on a post right now: the day of a post an agent is already making isn't news (below).
  const working = await portalAgentWork(db, orgId);
  for (const { task, kind, key } of due) {
    try {
      // Marked first: a line that fails is skipped, never said twice.
      await db
        .update(issues)
        .set({ source: sql`${issues.source} || ${JSON.stringify({ nudged: key })}::jsonb` })
        .where(eq(issues.id, task.id));
      // "It is for today", said while an agent is already making the post, is only a line from the assistant in the middle
      // of the agent's own conversation, read as the agent's first answer: its brief carries the day and people see it at
      // work (docs/adr/doug-0107-portal-task-starts-producing.md). "It was for yesterday" is still said to everyone.
      if (kind === "today" && task.assignee?.type === "agent" && working.get(task.id)?.state === "working") continue;
      const name = task.assignee?.type === "person" ? await mentionOf(db, orgId, task.assignee.id) : "";
      const line = `${name}${DATE_NOTICES[locale][kind](task.title)}`;
      const message = await commentIssue({ db, pubsub }, who.script, orgId, task.id, line);
      await notifyMessage({ db, pubsub }, orgId, message.id).catch(() => {});
      if (!task.assignee) unowned.push({ ...task, why: kind });
      said++;
    } catch (error) {
      deps.log?.warn("approval portal: a post's day could not be said", {
        card: task.cardId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await askAssistant(deps, orgId, who, unowned).catch((error: unknown) =>
    deps.log?.warn("approval portal: the assistant could not be told of posts nobody has", {
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return said;
}

/** How long a change a client asked for may wait for its new version before the assistant is told to look. */
export const PORTAL_ADJUST_STALL_MS = 2 * 60 * 60_000;

const STALLED: Record<NoticeLocale, { head: string; held: (name: string) => string; nobody: string }> = {
  "pt-BR": {
    head: "Aviso automático da Gestão de projetos: o cliente pediu ajuste nestes posts há mais de 2 horas e a nova versão ainda não subiu. Veja o que travou com quem está com cada um, destrave e me diga em uma linha como ficou.",
    held: (name) => `está com ${name}`,
    nobody: "sem responsável",
  },
  en: {
    head: "Automatic notice from Gestão de projetos: the client asked for a change on these posts over 2 hours ago and the new version isn't up yet. See what is holding each with whoever has it, get it moving and tell me in one line how it stands.",
    held: (name) => `${name} has it`,
    nobody: "nobody has it",
  },
};

/**
 * The changes clients asked for, watched by code (ADR 9001 §17): the loop needs nobody while it runs, so the
 * assistant is the one who looks when it doesn't. A post still waiting for its new version two hours after the
 * client asked is told to the assistant once, in its owner's own conversation with it, with who has it; what to do
 * about it is the assistant's judgment. Nothing the client wrote goes in the message.
 */
export async function watchPortalAdjustments(deps: PortalTaskDeps, orgId: string, at = new Date()) {
  const { db, pubsub } = deps;
  if (!pubsub) return 0;
  const who = await writers(db, orgId);
  if (!who?.rightHand) return 0;
  const { hour } = localDay(await portalZone(db, orgId, who.owner), at);
  if (hour < DATES_FROM_HOUR) return 0;
  const stalled = (await portalOpenTasks(db, orgId))
    .filter(
      (task) =>
        task.stage === "adjusting" &&
        task.asked &&
        !task.asked.told &&
        at.getTime() - Date.parse(task.asked.at) >= PORTAL_ADJUST_STALL_MS,
    )
    .slice(0, 20);
  if (stalled.length === 0) return 0;
  // Marked first: a message that fails is skipped, never sent twice.
  for (const task of stalled) {
    await db
      .update(issues)
      .set({ source: sql`jsonb_set(${issues.source}, '{asked,told}', 'true'::jsonb)` })
      .where(eq(issues.id, task.id));
  }
  const names = await portalAssigneeNames(db, orgId, stalled);
  const words = STALLED[localeOf(who.locale)];
  const dm = await openPersonAgentDm(db, orgId, who.owner, who.rightHand);
  const body = [
    words.head,
    ...stalled.map(
      (task) =>
        `- #${task.number} "${task.title.slice(0, 120)}" (${task.client}${task.kind ? `, ${task.kind}` : ""}): ${
          task.assignee ? words.held(names.get(task.assignee.id) ?? "?") : words.nobody
        }`,
    ),
  ].join("\n");
  await postPersonMessage({ db, pubsub }, who.owner, orgId, dm.id, {
    body,
    origin: "portal",
    meta: { readOutside: true, portalStalled: stalled.map((task) => task.number) },
  });
  return stalled.length;
}

/**
 * One tick of the portal's worker: bring every card and task in step, then say what changed at the portal's side.
 * Nothing when the installation has no workspace yet.
 */
export function portalTasksTick(deps: PortalTaskDeps, portal: ApprovalPortal): Promise<PortalSyncResult | null> {
  // One tick at a time in a process: the worker's and the one the bridge asks for never say the same thing twice.
  const tick = ticks.then(async () => {
    const orgId = await portalWorkspace(deps.db);
    if (!orgId) return null;
    // A server whose own portal has no client yet has nothing to put in step: the pass is a read of every card and post
    // for nothing, every twenty seconds. Once a client is there (or a task of the portal is) the pass runs again. A
    // bridge's portal keeps reading, as it always did: its clients aren't in this database to be asked.
    if (deps.embedded && !(await hasPortalClients(deps.db))) return null;
    const result = await syncPortalTasks(deps, portal, orgId);
    await announcePortalStages(deps, orgId, result.changes);
    // What the client wrote at the portal on an editor's post comes into its review, at the second they marked. The
    // posts are read once, already narrowed to the ones an editor's delivery named (the only ones either step looks
    // at), so a workspace with hundreds of posts reads a handful inside the tick instead of every one of them. A
    // workspace with no post under an editor's review is not even read: `items()` is the portal's whole list, and
    // every twenty seconds for nothing.
    const reviewing = await editorPosts(deps.db, orgId);
    if (reviewing.size > 0) {
      await portal
        .items()
        .then(async (all) => {
          const items = all.filter((item) => reviewing.has(`${item.client}/${item.id}`));
          // Each editor's post keeps where it stands with the client: a task may have several (doug-0012 §13).
          await syncEditorStages(deps.db, orgId, items);
          return bringClientNotes(deps.db, orgId, items);
        })
        .catch((error: unknown) =>
          deps.log?.warn("approval portal: the client's notes could not be brought to the reviews", {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }
    // A post the client approved: an editor's original is kept as the final and backed up (doug-0012).
    await queueEditorFinals(deps.db, orgId).catch((error: unknown) =>
      deps.log?.warn("approval portal: the finals of approved posts could not be queued", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    await watchPortalDates(deps, orgId).catch((error: unknown) =>
      deps.log?.warn("approval portal: the posts' days could not be watched", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    await watchPortalAdjustments(deps, orgId).catch((error: unknown) =>
      deps.log?.warn("approval portal: the changes clients wait on could not be watched", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return result;
  });
  ticks = tick.catch(() => {});
  return tick;
}

let ticks: Promise<unknown> = Promise.resolve();
let asked = false;

/**
 * Wall-clock timestamp (epoch ms) of the latest portal change on a card or its post, normalizing Unix seconds
 * (embedded portal), epoch ms (bridge adapter), and ISO strings (`PortalItem.updatedAt`). Returns null for fake
 * monotonic counters or absent timestamps.
 */
function portalEventTimestampMs(card: PortalCard, post: PortalItem | undefined): number | null {
  if (post?.updatedAt) {
    const parsed = Date.parse(post.updatedAt);
    if (Number.isFinite(parsed) && parsed > 1_000_000_000_000) return parsed;
  }
  if (typeof card.updatedAt === "number" && Number.isFinite(card.updatedAt)) {
    if (card.updatedAt > 1_000_000_000_000) return card.updatedAt;
    if (card.updatedAt > 1_000_000_000) return card.updatedAt * 1000;
  }
  return null;
}

/**
 * Immediate best-effort sync after a portal action (send, new version, client decision, approve, schedule, publish):
 * updates the matching card's task right away instead of waiting for the next 20s tick, and announces any stage change.
 */
export async function syncPortalTaskForItem(
  deps: PortalTaskDeps,
  portal: ApprovalPortal,
  orgId: string,
  ref: { cardId?: string; client?: string; itemId?: string },
): Promise<PortalSyncResult | null> {
  try {
    let cardId = ref.cardId;
    if (!cardId && ref.client && ref.itemId) {
      const cards = await portal.cards(ref.client).catch(() => []);
      cardId = cards.find((c) => c.item === ref.itemId)?.id;
    }
    if (!cardId) {
      portalTasksNow(deps, portal);
      return null;
    }
    const result = await syncPortalTasks(deps, portal, orgId, { cardId });
    if (result.changes.length > 0) await announcePortalStages(deps, orgId, result.changes);
    return result;
  } catch (error) {
    deps.log?.warn("approval portal: immediate task sync failed", {
      cardId: ref.cardId,
      client: ref.client,
      itemId: ref.itemId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export interface PortalTaskBackfillChange {
  issueId: string;
  number: number;
  client: string;
  cardId: string;
  from: IssueStatus;
  to: IssueStatus;
  reason: PortalTaskSyncReason;
}

export interface PortalTaskBackfillReport {
  orgId: string;
  dryRun: boolean;
  scanned: number;
  wouldChange: number;
  changed: number;
  skipped: Record<string, number>;
  byTransition: Record<string, number>;
  changes: PortalTaskBackfillChange[];
}

/**
 * One-off, idempotent backfill pass that reconciles existing portal-linked tasks against their current portal/review
 * state using `derivePortalTaskTransition` (docs/adr/doug-0102-portal-task-status-sync.md).
 *
 * Always computes and logs dry-run counts first; when `dryRun` is false, applies each change via `updateIssue`
 * (recording `issue_activity` with `auto: true` and `audit_log` `issue.status_auto_changed`) and updates `source.synced`
 * so historical posts never spam duplicate stage notifications on the next periodic tick.
 */
export async function backfillPortalTaskStatuses(
  deps: PortalTaskDeps,
  portal: ApprovalPortal,
  orgId: string,
  options: { dryRun?: boolean; nowMs?: number } = {},
): Promise<PortalTaskBackfillReport> {
  const dryRun = options.dryRun === true;
  const nowMs = options.nowMs ?? Date.now();
  const { db } = deps;
  const report: PortalTaskBackfillReport = {
    orgId,
    dryRun,
    scanned: 0,
    wouldChange: 0,
    changed: 0,
    skipped: {},
    byTransition: {},
    changes: [],
  };
  const who = await writers(db, orgId);
  if (!who) return report;

  const [allCards, allItems, rows] = await Promise.all([
    portal.cards(),
    portal.items(),
    db
      .select()
      .from(issues)
      .where(and(eq(issues.orgId, orgId), sql`${issues.source}->>'type' = 'portal'`)),
  ]);
  if (rows.length === 0) return report;

  const items = new Map(allItems.map((item) => [`${item.client}/${item.id}`, item]));
  const cardsById = new Map(allCards.map((card) => [card.id, card]));
  const [reviews, manualChanges] = await Promise.all([
    cardReviews(db, orgId, allCards),
    lastManualStatusChangesAt(
      db,
      orgId,
      rows.map((r) => r.id),
    ),
  ]);

  const planned: {
    row: IssueRow;
    card: PortalCard;
    post: PortalItem | undefined;
    stage: PortalColumn;
    reviewNow: CardReviewStatus | null;
    change: PortalTaskBackfillChange;
  }[] = [];

  for (const row of rows) {
    const source = row.source as { cardId?: string; client?: string };
    const card = source.cardId ? cardsById.get(source.cardId) : undefined;
    if (!card) continue;
    report.scanned++;
    const stage = stageOf(card, items);
    const post = card.item ? items.get(`${card.client}/${card.item}`) : undefined;
    const reviewNow = card.item || card.done ? null : (reviews.get(card.id)?.status ?? null);
    let trigger: PortalTaskTrigger;
    if (card.finance) trigger = { kind: "portal_stage", stage, finance: true };
    else if (card.material) trigger = { kind: "portal_stage", stage, material: true };
    else if (card.item || card.done) {
      trigger = {
        kind: "portal_stage",
        stage,
        postStatus: post?.status ?? null,
        cardDone: card.done && !card.item,
      };
    } else if (reviewNow) {
      trigger = { kind: "team_review", reviewStatus: reviewNow };
    } else {
      trigger = { kind: "portal_stage", stage };
    }

    const transition = derivePortalTaskTransition({
      currentStatus: row.status,
      trigger,
      nowMs,
      lastManualStatusChangeAtMs: manualChanges.get(row.id) ?? null,
      eventAtMs: portalEventTimestampMs(card, post),
    });

    if (!transition.changed) {
      const key = transition.skipped ?? "unchanged";
      report.skipped[key] = (report.skipped[key] ?? 0) + 1;
      continue;
    }

    const bucket = `${transition.fromStatus}->${transition.nextStatus} (${transition.reason})`;
    report.byTransition[bucket] = (report.byTransition[bucket] ?? 0) + 1;
    const change: PortalTaskBackfillChange = {
      issueId: row.id,
      number: row.number,
      client: card.client,
      cardId: card.id,
      from: transition.fromStatus,
      to: transition.nextStatus,
      reason: transition.reason,
    };
    report.changes.push(change);
    planned.push({ row, card, post, stage, reviewNow, change });
  }

  report.wouldChange = planned.length;
  deps.log?.info?.("approval portal: task status backfill dry-run", {
    orgId,
    dryRun,
    scanned: report.scanned,
    wouldChange: report.wouldChange,
    byTransition: report.byTransition,
    skipped: report.skipped,
  });

  if (dryRun || planned.length === 0) return report;

  for (const item of planned) {
    try {
      await updateIssue({ db, pubsub: deps.pubsub }, who.script, orgId, item.row.id, {
        status: item.change.to,
        autoStatus: {
          reason: item.change.reason,
          details: {
            backfill: true,
            client: item.card.client,
            cardId: item.card.id,
            stage: item.stage,
            ...(item.post ? { itemId: item.post.id, postStatus: item.post.status } : {}),
            ...(item.reviewNow ? { reviewStatus: item.reviewNow } : {}),
          },
        },
      });
      const fresh = (await reload(db, item.row.id)) ?? item.row;
      if (item.card.material) {
        await db
          .update(issues)
          .set({ source: { ...(fresh.source as PortalSource), shelved: true } })
          .where(eq(issues.id, fresh.id));
      } else {
        await saveSynced(
          db,
          fresh,
          item.card.client,
          item.card.id,
          {
            card: cardSide(item.card, item.stage, item.post?.lastNote?.at),
            issue: issueSide(await withLeadOf(db, fresh)),
          },
          item.reviewNow,
        );
      }
      report.changed++;
    } catch (error) {
      deps.log?.warn("approval portal: backfill could not update a task status", {
        issueId: item.row.id,
        cardId: item.card.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  deps.log?.info?.("approval portal: task status backfill applied", {
    orgId,
    scanned: report.scanned,
    changed: report.changed,
    byTransition: report.byTransition,
  });
  return report;
}

/**
 * Startup backfill helper for `workers.ts`: locates the portal's workspace, skips workspaces with no embedded portal
 * clients, and runs `backfillPortalTaskStatuses` safely and idempotently once after boot.
 */
export async function backfillPortalTaskStatusesOnce(
  deps: PortalTaskDeps,
  portal: ApprovalPortal,
): Promise<PortalTaskBackfillReport | null> {
  const orgId = await portalWorkspace(deps.db);
  if (!orgId) return null;
  if (deps.embedded && !(await hasPortalClients(deps.db))) return null;
  return backfillPortalTaskStatuses(deps, portal, orgId, { dryRun: false });
}

/**
 * The bridge saw something change at the portal (ADR 9001 §12): one tick now, in place of waiting for the worker's.
 * Calls that come while one already waits are that same tick.
 */
export function portalTasksNow(deps: PortalTaskDeps, portal: ApprovalPortal, after?: () => void) {
  if (asked) return;
  asked = true;
  void ticks
    .then(() => {
      asked = false;
      return portalTasksTick(deps, portal);
    })
    .then(() => after?.())
    .catch((error: unknown) =>
      deps.log?.warn("approval portal: the tick the bridge asked for failed", {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
}
