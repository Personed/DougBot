import type { ApprovalPortal, PortalCard, PortalItem, PortalList, PortalWeek, PubSub } from "@talos/adapters";
import { and, type Database, eq, gt, ne, schema, sql } from "@talos/db";
import { type IssueActor, updateIssue } from "./issues";

/*
 * A card stays on its client's schedule whatever happens to its post (docs/adr/doug-0065-cards-stay.md): to do, in
 * production, with the client, approved or posted. Each card's task keeps where the card stands (`KeptPlace`, on
 * `source.synced.card`), and a card that is gone from the portal with nobody here deleting it (a person's delete
 * cancels its task) is made again from its task, in the same list and place, tied to its post and to the same task.
 */

const { issues } = schema;

/** Where a card stands and what it carries besides what the task already holds (title, description, day, lead). */
export interface KeptPlace {
  list?: string | null;
  order?: number;
  /** The post's own date on the card. */
  date?: string | null;
  labels?: string[];
  members?: string[];
  files?: { id: string; name: string }[];
}

export const keptPlaceOf = (card: PortalCard): KeptPlace => ({
  list: card.list,
  order: card.order,
  date: card.date,
  labels: card.labels,
  members: card.members,
  files: card.files,
});

/** Tasks made at most this long ago are watched: older ones are history the portal may have tidied away. */
const RESTORE_WITHIN_MS = 45 * 86_400_000;
/** At most this many cards made again in one pass: the rest come at the next one, seconds later. */
const RESTORE_PER_PASS = 40;

interface KeptSource {
  type: "portal";
  client?: string;
  cardId?: string;
  shelved?: boolean;
  synced?: { card?: { stage?: string; kind?: string; item?: string; lead?: string | null } & KeptPlace };
  [key: string]: unknown;
}

type KindOf = PortalCard["type"];
const KINDS: readonly KindOf[] = ["reel", "carousel", "image", "story"];

const dayOf = (value: string | null | undefined) =>
  value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A week read from a list's name when the portal keeps none ("SEMANA 23/11 ate 27/11", "Semana 16 a 20/11"), in the
 * year of `near`, the day being placed. Null when the name says no range.
 */
export function weekOfName(name: string, near: string): PortalWeek | null {
  const m = /(\d{1,2})(?:\/(\d{1,2}))?\s*(?:a|até|ate|-|–|—)\s*(\d{1,2})\/(\d{1,2})/i.exec(name);
  if (!m) return null;
  const year = Number(near.slice(0, 4));
  const toMonth = Number(m[4]);
  const fromMonth = m[2] ? Number(m[2]) : toMonth;
  const fromYear = fromMonth > toMonth ? year - 1 : year;
  const from = `${fromYear}-${pad(fromMonth)}-${pad(Number(m[1]))}`;
  const to = `${year}-${pad(toMonth)}-${pad(Number(m[3]))}`;
  return from <= to ? { from, to } : null;
}

/** The schedule list a card goes back to: the one it was in, else the week its day falls in, else none. */
export function listFor(
  kept: KeptPlace | undefined,
  day: string | null,
  lists: Pick<PortalList, "id" | "name" | "kind" | "week">[],
): string | null {
  const plan = lists.filter((l) => l.kind === "plan");
  if (kept?.list && plan.some((l) => l.id === kept.list)) return kept.list;
  if (!day) return null;
  const found = plan.find((l) => {
    const week = l.week ?? weekOfName(l.name, day);
    return week ? day >= week.from && day <= week.to : false;
  });
  return found?.id ?? null;
}

const plain = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

export interface KeepDeps {
  db: Database;
  pubsub?: PubSub;
  log?: { warn: (message: string, details?: Record<string, unknown>) => void };
  /** Who the pass writes tasks as. */
  writer: IssueActor;
}

/**
 * Puts back every watched card that is gone: its task is not canceled (a person who deletes a card cancels it), its card
 * id is no longer at the portal, and its client still has cards there (a portal that answered with none is not
 * believed). A card the pass already gave its post meanwhile is that card: it takes the task and the old place, and the
 * task the pass made for it is canceled. `allCards` gets the cards made again.
 */
export async function restoreVanishedCards(
  deps: KeepDeps,
  portal: ApprovalPortal,
  orgId: string,
  allCards: PortalCard[],
  allItems: PortalItem[],
): Promise<number> {
  const { db } = deps;
  const rows = await db
    .select()
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        sql`${issues.source}->>'type' = 'portal'`,
        ne(issues.status, "canceled"),
        gt(issues.createdAt, new Date(Date.now() - RESTORE_WITHIN_MS)),
      ),
    );
  const present = new Set(allCards.map((c) => c.id));
  const clientsWithCards = new Set(allCards.map((c) => c.client));
  const lists = new Map<string, PortalList[]>();
  const listsOf = async (client: string) => {
    let found = lists.get(client);
    if (!found) {
      found = await portal.lists(client);
      lists.set(client, found);
    }
    return found;
  };
  const point = async (rowId: string, source: KeptSource, cardId: string) => {
    await db
      .update(issues)
      .set({ source: { ...source, cardId } })
      .where(eq(issues.id, rowId));
  };

  let restored = 0;
  for (const row of rows) {
    if (restored >= RESTORE_PER_PASS) break;
    const source = row.source as KeptSource;
    const client = source.client;
    if (!client || !source.cardId || source.shelved || present.has(source.cardId)) continue;
    if (!clientsWithCards.has(client)) continue;
    try {
      // Made again already (a pass that stopped before pointing the task at it): the task follows it.
      const own = allCards.find((c) => c.task === row.id);
      if (own) {
        await point(row.id, source, own.id);
        continue;
      }
      const kept = source.synced?.card;
      const posts = allItems.filter((i) => i.client === client);
      let item = kept?.item ? posts.find((i) => i.id === kept.item) : undefined;
      if (!item && !kept?.item) {
        // Gone as it was sent, before any pass saw its post: the one post of that title from around the task's time.
        const since = row.createdAt.getTime() - RESTORE_WITHIN_MS;
        const same = posts.filter(
          (i) => plain(i.title) === plain(row.title) && (!i.createdAt || (Date.parse(i.createdAt) || 0) >= since),
        );
        if (same.length === 1) item = same[0];
      }
      const day = dayOf(kept?.date) ?? dayOf(item?.scheduledFor) ?? dayOf(row.dueDate);
      const list = listFor(kept, day, await listsOf(client));
      const standing = item ? allCards.find((c) => c.client === client && c.item === item.id) : undefined;
      if (standing) {
        // The pass gave the post a card of its own: that card is this one, put where this one was.
        if (standing.task && standing.task !== row.id) {
          const [twin] = await db.select().from(issues).where(eq(issues.id, standing.task));
          const twinSource = twin?.source as KeptSource | undefined;
          if (twin && twinSource?.cardId === standing.id) {
            if (twin.status !== "canceled") {
              await updateIssue({ db, pubsub: deps.pubsub }, deps.writer, orgId, twin.id, { status: "canceled" });
            }
            await db
              .update(issues)
              .set({ source: { ...twinSource, cardId: `merged:${standing.id}`, mergedInto: row.id } })
              .where(eq(issues.id, twin.id));
          }
        }
        const updated = await portal.updateCard(
          standing.id,
          {
            task: row.id,
            ...(standing.list ? {} : list ? { list, ...(kept?.order !== undefined ? { order: kept.order } : {}) } : {}),
            ...(standing.description ? {} : { description: row.description }),
            ...(standing.members.length || !kept?.members?.length ? {} : { members: kept.members }),
            ...(standing.labels.length || !kept?.labels?.length ? {} : { labels: kept.labels }),
            ...(standing.produceOn || !row.dueDate ? {} : { produceOn: row.dueDate }),
          },
          "sync",
        );
        const at = allCards.findIndex((c) => c.id === standing.id);
        if (at >= 0) allCards[at] = updated;
        await point(row.id, source, standing.id);
        restored++;
        continue;
      }
      const kind = KINDS.includes(kept?.kind as KindOf) ? (kept?.kind as KindOf) : "image";
      const members = kept?.members ?? (kept?.lead ? [kept.lead] : []);
      const made = await portal.createCard(
        client,
        {
          title: row.title.slice(0, 120),
          type: kind,
          description: row.description,
          produceOn: row.dueDate,
          date: kept?.date ?? null,
          list,
          ...(list && kept?.list === list && kept.order !== undefined ? { order: kept.order } : {}),
          labels: kept?.labels ?? [],
          members,
          files: kept?.files ?? [],
          ...(item ? { item: item.id } : {}),
          task: row.id,
          ...(!item && (kept?.stage === "posted" || kept?.stage === "scheduled") ? { done: true } : {}),
        },
        "sync",
      );
      allCards.push(made);
      present.add(made.id);
      await point(row.id, source, made.id);
      restored++;
    } catch (error) {
      deps.log?.warn("approval portal: a vanished card could not be put back", {
        task: row.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return restored;
}
