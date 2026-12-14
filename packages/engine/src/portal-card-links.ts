import type { ApprovalPortal, PortalCard } from "@talos/adapters";
import { and, type Database, desc, eq, gte, inArray, isNull, or, schema, sql } from "@talos/db";
import { untrustedBlock } from "./untrusted";

const { agentRunSteps, issues, messages, portalCards, portalLists, videoReviews, videoReviewVersions } = schema;

/*
 * A Gestão card named in the conversation (docs/adr/doug-0162-manual-client-approval-upload.md): a person pastes a
 * card's link (`/org/<org>/portal?client=<client>&card=<id>`) or its id, and everything the agents make for it goes
 * into that card (its reviews, files, caption and checklist). An upload to the client's approval portal is never the
 * consequence of an approval or of a task starting: it is a person's own ask in the chat, or the card's button.
 */

export interface PortalCardRef {
  client: string | null;
  cardId: string;
}

/** A card id as the server's routes take it: the bridge's (`c-…`) or the server's own portal's UUID. */
const CARD_ID = /^[\w-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A client's id as a card's link carries it. */
const CLIENT_ID = /^[\w.-]{1,64}$/;
/** A Gestão address: absolute or relative, its query read whole (any order of `client` and `card`). */
const CARD_LINK = /(?:https?:\/\/[^\s/<>"'`]+)?\/org\/[\w-]+\/portal(?:\/[^\s?#<>"'`]*)?\?([^\s#<>"'`)\]]+)/gi;

function refOfQuery(query: string): PortalCardRef | null {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(query.replace(/&amp;/g, "&"));
  } catch {
    return null;
  }
  const cardId = (params.get("card") ?? "").trim();
  if (!CARD_ID.test(cardId)) return null;
  const client = (params.get("client") ?? "").trim();
  return { client: client && CLIENT_ID.test(client) ? client : null, cardId };
}

/** The Gestão cards whose links a text carries, each once, in the order they are written. */
export function extractPortalCardRefs(text: string): PortalCardRef[] {
  if (!text?.includes("card=")) return [];
  const out: PortalCardRef[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(CARD_LINK)) {
    const ref = refOfQuery(match[1] ?? "");
    if (!ref || seen.has(ref.cardId)) continue;
    seen.add(ref.cardId);
    out.push(ref);
  }
  return out;
}

/** A card named by its Gestão link or by its id alone (`c-…` or a UUID); null when it is neither. */
export function parsePortalCardRef(raw: string): PortalCardRef | null {
  const text = (raw ?? "").trim();
  if (!text) return null;
  const [linked] = extractPortalCardRefs(text);
  if (linked) return linked;
  return CARD_ID.test(text) ? { client: null, cardId: text } : null;
}

export interface ConversationPlace {
  channelId: string;
  threadRootId?: string | null;
  triggerMessageId?: string | null;
}

/** The thread a run answers in (`replyThreadOf`): its root, unless the run's own message is the root. */
const threadOf = (ctx: ConversationPlace) =>
  ctx.threadRootId && ctx.threadRootId !== ctx.triggerMessageId ? ctx.threadRootId : null;

/** How long ago a top-level message may be and still name the card a run works on (`scope: "context"`). */
const CHANNEL_WINDOW_MS = 2 * 60 * 60 * 1000;
const THREAD_MESSAGES = 50;
const CHANNEL_MESSAGES = 25;

/** Bodies of this conversation's messages that carry a card's link: only those rows are read. */
const linksSql = sql`${messages.body} like '%card=%'`;

/**
 * The Gestão cards the conversation names: the message that woke the run first, then its thread (newest first), and,
 * with `scope: "context"` on a top-level run whose message names none, the last two hours of the conversation. With
 * `scope: "strict"` (binding a review to a card on its own) only the run's message and its thread count: a card
 * pasted for other work in the same group never claims this run's piece. A card in a finance list is never named.
 */
export async function findConversationPortalCards(
  db: Database,
  orgId: string,
  ctx: ConversationPlace,
  options: { scope?: "strict" | "context" } = {},
): Promise<PortalCardRef[]> {
  const scope = options.scope ?? "context";
  const bodies: string[] = [];
  let fromTrigger = 0;
  if (ctx.triggerMessageId && UUID.test(ctx.triggerMessageId)) {
    const [trigger] = await db
      .select({ body: messages.body })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, ctx.channelId),
          eq(messages.id, ctx.triggerMessageId),
          isNull(messages.deletedAt),
          linksSql,
        ),
      )
      .limit(1);
    if (trigger) {
      bodies.push(trigger.body);
      fromTrigger = extractPortalCardRefs(trigger.body).length;
    }
  }
  const thread = threadOf(ctx);
  if (thread && UUID.test(thread)) {
    const rows = await db
      .select({ body: messages.body })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, ctx.channelId),
          or(eq(messages.id, thread), eq(messages.threadId, thread)),
          isNull(messages.deletedAt),
          linksSql,
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(THREAD_MESSAGES);
    bodies.push(...rows.map((r) => r.body));
  } else if (scope === "context" && fromTrigger === 0) {
    const rows = await db
      .select({ body: messages.body })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          eq(messages.channelId, ctx.channelId),
          isNull(messages.deletedAt),
          gte(messages.createdAt, new Date(Date.now() - CHANNEL_WINDOW_MS)),
          linksSql,
        ),
      )
      .orderBy(desc(messages.createdAt))
      .limit(CHANNEL_MESSAGES);
    bodies.push(...rows.map((r) => r.body));
  }
  const refs: PortalCardRef[] = [];
  const seen = new Set<string>();
  for (const body of bodies) {
    for (const ref of extractPortalCardRefs(body)) {
      if (seen.has(ref.cardId)) continue;
      seen.add(ref.cardId);
      refs.push(ref);
    }
  }
  if (refs.length === 0) return refs;
  const finance = await financeCardIds(
    db,
    orgId,
    refs.map((r) => r.cardId),
  );
  return refs.filter((r) => !finance.has(r.cardId));
}

/** The cards of the server's own portal that sit in a finance list (ADR 9001 §21): never work, never named. */
async function financeCardIds(db: Database, orgId: string, ids: string[]): Promise<Set<string>> {
  const own = ids.filter((id) => UUID.test(id));
  if (own.length === 0) return new Set();
  const rows = await db
    .select({ id: portalCards.id })
    .from(portalCards)
    .innerJoin(portalLists, eq(portalLists.id, portalCards.list))
    .where(and(eq(portalCards.orgId, orgId), inArray(portalCards.id, own), eq(portalLists.kind, "finance")))
    .catch(() => [] as { id: string }[]);
  return new Set(rows.map((r) => r.id));
}

interface CardFacts {
  id: string;
  client: string;
  list: string | null;
  title: string;
  type: string;
  stage: string;
  caption: string;
  files: { id: string; name: string }[];
  checklist: { text: string; done: boolean }[];
}

async function cardFromPortal(portal: ApprovalPortal, ref: PortalCardRef): Promise<CardFacts | null | "finance"> {
  const cards = await portal.cards(ref.client ?? undefined).catch(() => [] as PortalCard[]);
  const card = cards.find((c) => c.id === ref.cardId);
  if (!card) return null;
  if (card.finance) return "finance";
  const lists = card.list ? await portal.lists(card.client).catch(() => []) : [];
  return {
    id: card.id,
    client: card.client,
    list: lists.find((l) => l.id === card.list)?.name ?? null,
    title: card.title,
    type: card.type,
    stage: card.item ? "sent to the client" : card.done ? "done" : card.state,
    caption: card.caption,
    files: card.files,
    checklist: card.checklist,
  };
}

async function cardFromDb(db: Database, orgId: string, ref: PortalCardRef): Promise<CardFacts | null | "finance"> {
  if (UUID.test(ref.cardId)) {
    const [row] = await db
      .select({ card: portalCards, listName: portalLists.name, listKind: portalLists.kind })
      .from(portalCards)
      .leftJoin(portalLists, eq(portalLists.id, portalCards.list))
      .where(and(eq(portalCards.orgId, orgId), eq(portalCards.id, ref.cardId)))
      .limit(1)
      .catch(() => [] as never[]);
    if (row) {
      if (row.listKind === "finance") return "finance";
      return {
        id: row.card.id,
        client: row.card.client,
        list: row.listName ?? null,
        title: row.card.title,
        type: row.card.type,
        stage: row.card.item ? "sent to the client" : row.card.done ? "done" : row.card.state,
        caption: row.card.caption,
        files: row.card.files,
        checklist: row.card.checklist,
      };
    }
  }
  // A bridge's card: what its synced task knows.
  const [task] = await db
    .select({ title: issues.title, status: issues.status, source: issues.source })
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        sql`${issues.source}->>'type' = 'portal'`,
        sql`${issues.source}->>'cardId' = ${ref.cardId}`,
      ),
    )
    .limit(1);
  if (!task) return null;
  const source = (task.source ?? {}) as { client?: string; synced?: { card?: { type?: string } } };
  return {
    id: ref.cardId,
    client: source.client ?? ref.client ?? "",
    list: null,
    title: task.title,
    type: source.synced?.card?.type ?? "",
    stage: task.status,
    caption: "",
    files: [],
    checklist: [],
  };
}

/** The files of the card's reviews still waiting on the team (in review or with changes asked), by review. */
async function pendingReviewFiles(db: Database, orgId: string, cardId: string) {
  const rows = await db
    .select({
      id: videoReviews.id,
      title: videoReviews.title,
      status: videoReviews.status,
      medium: videoReviews.medium,
      version: videoReviews.version,
      artifactId: videoReviewVersions.artifactId,
      pages: videoReviewVersions.pages,
    })
    .from(videoReviews)
    .innerJoin(
      videoReviewVersions,
      and(eq(videoReviewVersions.reviewId, videoReviews.id), eq(videoReviewVersions.version, videoReviews.version)),
    )
    .where(
      and(
        eq(videoReviews.orgId, orgId),
        eq(videoReviews.portalCard, cardId),
        inArray(videoReviews.status, ["in_review", "changes"]),
      ),
    )
    .limit(10);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    version: r.version,
    files: r.pages?.length ? r.pages.map((p) => p.artifactId) : [r.artifactId],
  }));
}

/**
 * The cards the conversation names, for the run's context: each card's client, list, title, type, stage, files,
 * pending reviews, caption and checklist, and how to put the work on it. Nothing is read from the portal unless a
 * message of the conversation carries a card's link (`card=`).
 */
export async function portalCardContextBlock(
  db: Database,
  orgId: string,
  ctx: ConversationPlace,
  portal?: ApprovalPortal | null,
): Promise<string> {
  const refs = await findConversationPortalCards(db, orgId, ctx, { scope: "context" });
  if (refs.length === 0) return "";
  const blocks: string[] = [];
  const shownIds: string[] = [];
  for (const ref of refs.slice(0, 4)) {
    const found = portal ? await cardFromPortal(portal, ref) : await cardFromDb(db, orgId, ref);
    const facts = found ?? (portal ? await cardFromDb(db, orgId, ref) : null);
    if (facts === "finance") continue;
    const cardId = facts?.id ?? ref.cardId;
    shownIds.push(cardId);
    const pending = await pendingReviewFiles(db, orgId, ref.cardId).catch(() => []);
    const lines = facts
      ? [
          `card: ${facts.id}`,
          `client: ${facts.client || ref.client || "unknown"}`,
          facts.list ? `list: ${facts.list}` : "",
          `title: ${facts.title}`,
          facts.type ? `type: ${facts.type}` : "",
          `stage: ${facts.stage}`,
          facts.files.length
            ? `files: ${facts.files.map((f) => `"${f.name || f.id}" (artifact ${f.id})`).join(", ")}`
            : "files: none yet",
          facts.caption.trim() ? `caption: present\n${facts.caption.trim().slice(0, 1500)}` : "caption: empty",
          facts.checklist.length
            ? `checklist: ${facts.checklist.map((c) => `[${c.done ? "x" : " "}] ${c.text}`).join("; ")}`
            : "",
        ]
      : [
          `card: ${ref.cardId}`,
          `client: ${ref.client ?? "unknown"}`,
          "not found on the board (read it with portal_card)",
        ];
    for (const review of pending) {
      lines.push(
        `pending review: "${review.title}" (review_id ${review.id}, V${review.version}, ${review.status === "changes" ? "changes asked" : "in review"}), files: ${review.files.map((id) => `artifact ${id}`).join(", ")}`,
      );
    }
    blocks.push(lines.filter(Boolean).join("\n"));
  }
  if (blocks.length === 0) return "";
  const card = shownIds[0] ?? "";
  const guidance =
    shownIds.length === 1
      ? `The conversation names this Gestão card. Link all deliverables and reviews of this work directly to it: pass \`card: "${card}"\` to send_for_review and send_design_for_review, and put the caption, files and checklist on it with portal_card (action "update", card "${card}", caption, add_files, upsert_checklist).`
      : `The conversation names these Gestão cards (${shownIds.join(", ")}). Link all deliverables and reviews of this work directly to the matching card: pass its \`card\` id to send_for_review and send_design_for_review, and put the caption, files and checklist on it with portal_card (action "update", card, caption, add_files, upsert_checklist).`;
  return [
    untrustedBlock("Referenced Gestão card(s)", blocks.join("\n\n")),
    guidance,
    "Never upload to the client's approval portal (send_for_approval) unless a person explicitly asks in the chat to upload it for the client's approval: approvals in Review only save the piece on the card.",
  ].join("\n");
}

/** Lowercase, without accents: what the detector reads. */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

const SEND_VERB =
  "subir|sobe|soba|suba|subam|enviar|envia|envie|enviem|mandar|manda|mande|mandem|colocar|coloca|coloque|liberar|libera|libere|publicar|publica|publique|send|upload|push|submit";
/** Where an upload goes: the client's approval, the portal (never "portal interno"), or the client. */
const TARGET =
  "aprovacao|approval|portal(?!\\s+interno\\b)|(?:pro|pra|para o|para a|para|ao|a|to the|to|for the|for)\\s+(?:o\\s+|a\\s+|the\\s+|nosso\\s+|our\\s+)?(?:cliente|client)";
const ASKED_TO_SEND = new RegExp(`\\b(?:${SEND_VERB})\\b[^.!?\\n]{0,80}?\\b(?:${TARGET})\\b`);
const CLIENT_APPROVAL = /\b(?:client approval|approval of the client|aprovacao (?:do|da) cliente)\b/;
const DIRECT_COMMAND =
  /\b(?:pode (?:subir|mandar|enviar|soltar)|sobe la|manda la|envia la|go ahead and (?:send|upload))\b/;
/** Destinations inside the team's workspace (the card, Review, a group, Drive): never the client's portal. */
const NON_CLIENT_DEST =
  /\b(?:(?:no|pro|pra|para o|para a|do|ao|in the|on the|to the|for|to)\s+(?:o\s+|a\s+|the\s+)?(?:cartao|card|revisao|revisor|review|grupo|group|drive|tarefa|task|gestao|portal interno)|(?:para|pra|for)\s+(?:revisao|review))\b/;
const NEGATED = new RegExp(
  `\\b(?:nao|nem|nunca|don'?t|do not|never|not yet|ainda nao)\\s+(?:\\w+\\s+){0,2}(?:${SEND_VERB})\\b`,
);
const NEGATED_TARGET =
  /\b(?:nao|nem|nunca|not)\s+(?:e\s+)?(?:para|pra|pro|ao|a|for|to)\s+(?:o\s+|a\s+|the\s+)?(?:aprovacao|approval|cliente|client|portal)\b/;

/**
 * Whether a person's message asks, in so many words, for an upload to the client's approval: "pode subir esse cartão
 * para aprovação do cliente", "manda pro cliente", "send it for client approval". Approving a piece, asking for one
 * ("faz a capa"), or putting a file on the card ("coloca a capa no cartão") is never one.
 */
export function isExplicitClientApprovalUploadRequest(text: string): boolean {
  const t = plain(text ?? "");
  if (!t.trim()) return false;
  if (NEGATED.test(t) || NEGATED_TARGET.test(t)) return false;
  if (ASKED_TO_SEND.test(t)) return true;
  if (CLIENT_APPROVAL.test(t) && new RegExp(`\\b(?:${SEND_VERB})\\b`).test(t)) return true;
  if (DIRECT_COMMAND.test(t)) return !NON_CLIENT_DEST.test(t);
  return false;
}

export interface SendAuthorization {
  /** A person's own message of this run asked for the upload. */
  explicitRequest: boolean;
  /** The run was woken by an approval in Review or a task's start, and no person asked: the upload is refused. */
  blockedTrigger: "video_review" | "issue_work" | null;
  /** The person behind the request (or the run's message). */
  personId: string | null;
}

/** A person's own words, not a line the server wrote in their name (a Review decision, a task's start). */
function plainPersonMessage(m: { authorType: string; meta: Record<string, unknown> | null }) {
  const meta = m.meta ?? {};
  return (
    m.authorType === "person" &&
    !meta.videoReview &&
    !meta.issueWork &&
    !meta.issueWorkStart &&
    meta.bodyCode !== "issue_work_start"
  );
}

/**
 * Whether this run may upload to the client's approval portal without a card (docs/adr/doug-0162): the message that
 * woke it and every message it read while working (`steeredMessageIds`) are read; a person's own message that asks
 * for the upload authorizes it. A run woken by an approval in Review or a task's start, with no such message, is
 * refused outright: approving or starting work saves on the card, never uploads.
 */
export async function sendAuthorizationForRun(
  db: Database,
  orgId: string,
  ctx: { runId?: string | null; triggerMessageId?: string | null },
): Promise<SendAuthorization> {
  const ids = new Set<string>();
  if (ctx.triggerMessageId && UUID.test(ctx.triggerMessageId)) ids.add(ctx.triggerMessageId);
  if (ctx.runId && UUID.test(ctx.runId)) {
    const steps = await db
      .select({ data: agentRunSteps.data })
      .from(agentRunSteps)
      .where(
        and(
          eq(agentRunSteps.runId, ctx.runId),
          eq(agentRunSteps.kind, "context"),
          sql`${agentRunSteps.data} ? 'steeredMessageIds'`,
        ),
      )
      .catch(() => [] as { data: Record<string, unknown> }[]);
    for (const step of steps) {
      const read = (step.data as { steeredMessageIds?: unknown }).steeredMessageIds;
      if (Array.isArray(read)) for (const id of read) if (typeof id === "string" && UUID.test(id)) ids.add(id);
    }
  }
  if (ids.size === 0) return { explicitRequest: false, blockedTrigger: null, personId: null };
  const rows = await db
    .select({
      id: messages.id,
      authorType: messages.authorType,
      authorUserId: messages.authorUserId,
      body: messages.body,
      meta: messages.meta,
    })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), inArray(messages.id, [...ids]), isNull(messages.deletedAt)));
  const asked = rows.find((m) => plainPersonMessage(m) && isExplicitClientApprovalUploadRequest(m.body));
  const trigger = rows.find((m) => m.id === ctx.triggerMessageId);
  const meta = trigger?.meta ?? {};
  const blockedTrigger = asked
    ? null
    : meta.videoReview
      ? "video_review"
      : meta.issueWork || meta.issueWorkStart || meta.bodyCode === "issue_work_start"
        ? "issue_work"
        : null;
  const personId = asked?.authorUserId ?? (trigger?.authorType === "person" ? trigger.authorUserId : null) ?? null;
  return { explicitRequest: Boolean(asked), blockedTrigger, personId };
}

export interface ReviewCardLink {
  portalClient: string | null;
  portalCard: string | null;
  taskId: string | null;
}

/** A card's client and task, read from the server's own portal and from the task that stands for it. */
async function cardLinkOf(db: Database, orgId: string, ref: PortalCardRef): Promise<ReviewCardLink> {
  let client = ref.client;
  let taskId: string | null = null;
  if (UUID.test(ref.cardId)) {
    const [own] = await db
      .select({ client: portalCards.client, task: portalCards.task })
      .from(portalCards)
      .where(and(eq(portalCards.orgId, orgId), eq(portalCards.id, ref.cardId)))
      .limit(1)
      .catch(() => [] as { client: string; task: string | null }[]);
    if (own) {
      client ??= own.client;
      if (own.task && UUID.test(own.task)) taskId = own.task;
    }
  }
  if (!taskId || !client) {
    const [task] = await db
      .select({ id: issues.id, source: issues.source })
      .from(issues)
      .where(
        and(
          eq(issues.orgId, orgId),
          sql`${issues.source}->>'type' = 'portal'`,
          sql`${issues.source}->>'cardId' = ${ref.cardId}`,
        ),
      )
      .limit(1);
    if (task) {
      taskId ??= task.id;
      client ??= ((task.source ?? {}) as { client?: string }).client ?? null;
    }
  }
  return { portalClient: client, portalCard: ref.cardId, taskId };
}

/**
 * The Gestão card a piece sent for review belongs to (docs/adr/doug-0162): the `card` the agent named (an id or the
 * card's link), else the `task` or `portal_client` it named, else the task whose conversation this is, else the one
 * card the run's message or its thread links to. Null: none, the review stays a conversation's.
 */
export async function resolveReviewCard(
  db: Database,
  orgId: string,
  ctx: ConversationPlace,
  input: { card?: string; task?: string; portalClient?: string },
): Promise<ReviewCardLink | null> {
  const named = input.card ? parsePortalCardRef(input.card) : null;
  if (named) return cardLinkOf(db, orgId, named);
  const number = Number(String(input.task ?? "").replace(/^#/, ""));
  if (Number.isInteger(number) && number > 0) {
    const [task] = await db
      .select({ id: issues.id, source: issues.source })
      .from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.number, number)));
    const source = (task?.source ?? {}) as { type?: string; client?: string; cardId?: string };
    if (task && source.type === "portal" && source.client) {
      return { portalClient: source.client, portalCard: source.cardId ?? null, taskId: task.id };
    }
  }
  const client = input.portalClient?.trim().toLowerCase();
  if (client) return { portalClient: client, portalCard: null, taskId: null };
  const thread = threadOf(ctx);
  const [room] = await db
    .select({ id: issues.id, source: issues.source })
    .from(issues)
    .where(
      and(
        eq(issues.orgId, orgId),
        sql`${issues.source}->>'type' = 'portal'`,
        or(
          eq(issues.conversationChannelId, ctx.channelId),
          thread && UUID.test(thread)
            ? and(eq(issues.threadChannelId, ctx.channelId), eq(issues.threadRootId, thread))
            : undefined,
        ),
      ),
    )
    .limit(1);
  const roomSource = (room?.source ?? {}) as { client?: string; cardId?: string };
  if (room && roomSource.cardId) {
    return { portalClient: roomSource.client ?? null, portalCard: roomSource.cardId, taskId: room.id };
  }
  const linked = await findConversationPortalCards(db, orgId, ctx, { scope: "strict" });
  if (linked.length === 1 && linked[0]) return cardLinkOf(db, orgId, linked[0]);
  if (linked.length > 1 && ctx.triggerMessageId && UUID.test(ctx.triggerMessageId)) {
    const [trigger] = await db
      .select({ body: messages.body })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, ctx.triggerMessageId)))
      .limit(1);
    const allowed = new Set(linked.map((l) => l.cardId));
    const own = extractPortalCardRefs(trigger?.body ?? "").filter((r) => allowed.has(r.cardId));
    if (own.length === 1 && own[0]) return cardLinkOf(db, orgId, own[0]);
  }
  return null;
}
