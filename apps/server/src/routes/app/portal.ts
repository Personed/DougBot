import { createRoute, z } from "@hono/zod-openapi";
import {
  ApprovalPortalError,
  createFfmpegVideoCopies,
  PORTAL_CARD_STATES,
  PORTAL_CLIENT_COLORS,
  PORTAL_LABEL_COLORS,
  PORTAL_LIST_KINDS,
  PORTAL_STATUSES,
  PORTAL_TYPES,
  type PortalCard,
} from "@talos/adapters";
import { portalCardThread, verifyDonePortalJob } from "@talos/engine";
import {
  approveForClient,
  PORTAL_COLUMNS,
  PORTAL_SEND_FILES,
  PORTAL_WHEN,
  personPortalReader,
  portalAuthorOf,
  portalBoard,
  portalOverview,
  portalToSchedule,
  sendForApproval,
  TEAM_APPROVAL_NOTE,
} from "@talos/engine/approval-portal";
import {
  getPortalClient,
  listPortalClients,
  makeClientLink,
  makePortalBoard,
  memberPortalPicture,
  PORTAL_BOARD_MODES,
  PORTAL_MADE_AS,
  portalBelongsTo,
  portalClientNaming,
  portalPostPictures,
  removePortalClient,
  revokeClientLink,
  setPortalClientHidden,
  setPortalClientMode,
  setPortalClientName,
  upsertPortalClient,
} from "@talos/engine/approval-portal-clients";
import {
  portalNoticeActorOf,
  portalNoticeSettingsOf,
  setPortalNoticeNumber,
} from "@talos/engine/approval-portal-notice-settings";
import { myPortalWork, portalPipeline, portalPlan } from "@talos/engine/approval-portal-plan";
import { withoutFinance } from "@talos/engine/approval-portal-private";
import { cardReviews } from "@talos/engine/approval-portal-reviews";
import {
  cancelPortalTask,
  portalHere,
  portalTaskRefs,
  startPortalAgent,
  syncPortalTaskForItem,
  syncPortalTasks,
} from "@talos/engine/approval-portal-tasks";
import { fileRefOf } from "@talos/engine/artifacts";
import { recordAudit } from "@talos/engine/audit";
import {
  portalClientLogoFile,
  portalLogoPath,
  removePortalClientLogo,
  setPortalClientLogo,
} from "@talos/engine/avatars";
import { AFTER_APPROVE, portalClientSettingsOf, setAfterApprove } from "@talos/engine/design-delivery";
import { NotFoundError } from "@talos/engine/errors";
import {
  can,
  getMembership,
  requireChangePermission,
  requirePermission,
  USER_LOCALES,
} from "@talos/engine/organizations";
import { portalAgentWork } from "@talos/engine/portal-agent-work";
import { safeDeleteCard } from "@talos/engine/portal-card-backup";
import { teamNoteFile, teamPostHistory } from "@talos/engine/portal-client-page";
import { realDay } from "@talos/engine/portal-list-weeks";
import { portalItemThumbnail } from "@talos/engine/portal-thumbnails";
import { portalQueueOf } from "@talos/engine/task-queue";
import type { Context } from "hono";
import { apiError, errorResponse } from "../../http/errors";
import { imageFile } from "../../http/image-file";
import { contentDisposition } from "../portal-public";
import {
  type AppDeps,
  type AppEnv,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["Approval portal"];

/** Sends one person may start: a batch of posts fits, a loop doesn't. */
export const PORTAL_SENDS_PER_PERSON = { limit: 30, windowMs: 60_000 };

const Missing = z.enum(["cover", "caption", "editor", "date"]);
/** A client of the installation's own portal, with its contacts and the address of its link (`docs/adr/doug-0031`). */
const PortalClient = z
  .object({
    id: z.string(),
    client: z.string(),
    name: z.string(),
    contacts: z.array(
      z.object({ id: z.string(), name: z.string(), email: z.string().nullable(), whatsapp: z.string().nullable() }),
    ),
    color: z.enum(PORTAL_CLIENT_COLORS).nullable(),
    /** The language its notices are written in; null: the workspace owner's own. */
    locale: z.string().nullable(),
    link: z.string().nullable().openapi({ description: "The client's page's own address; null while revoked." }),
    revoked: z.boolean(),
    visitedAt: z
      .string()
      .nullable()
      .openapi({ description: "When the client last opened its newest link (within five minutes); null: never." }),
    createdAt: z.string(),
  })
  .openapi("PortalClient");
const ClientId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
/**
 * A board's id as either portal mints it: the bridge's (`c-…`, `l-…`, `e-…`, `m-…`, ADR 9001) or the installation's
 * own portal's, a UUID (`createEmbeddedApprovalPortal`, docs/adr/doug-0031-embedded-approval-portal.md). Accepting
 * only the bridge's shape refused every move, add and edit on a server's own portal.
 */
const portalId = (prefix: string) =>
  z
    .string()
    .regex(
      new RegExp(`^(?:${prefix}-[0-9a-f]{6,32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`, "i"),
    );
const CardId = portalId("c");
const ItemId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/);
const Counts = z.object({
  todo: z.number().int(),
  doing: z.number().int(),
  approval: z.number().int(),
  adjusting: z.number().int(),
  approved: z.number().int(),
  scheduled: z.number().int(),
  posted: z.number().int(),
});
const Item = z
  .object({
    client: z.string(),
    id: z.string(),
    title: z.string().openapi({ description: "Outside text: typed at the portal." }),
    type: z.enum(PORTAL_TYPES),
    status: z.enum(PORTAL_STATUSES),
    scheduledFor: z.string().nullable(),
    publishedAt: z.string().nullable(),
    createdAt: z.string().nullable(),
    updatedAt: z.string().nullable(),
    editor: z.string().nullable(),
    caption: z.string(),
    files: z.number().int(),
    video: z.boolean(),
    version: z.number().int(),
    missing: z.array(Missing),
    released: z.boolean().openapi({
      description: "Approved and already released for scheduling: `scheduled` within minutes, never released twice.",
    }),
    lastNote: z.object({ at: z.string().nullable(), by: z.string().nullable(), text: z.string() }).nullable(),
    postUrl: z.string().nullable(),
    link: z.string(),
  })
  .openapi("PortalItem");
const PostNote = z
  .object({
    id: z.string(),
    version: z.number().int(),
    kind: z.enum(["approve", "adjust"]).nullable(),
    by: z.string().nullable(),
    at: z.string(),
    atSeconds: z.number().nullable(),
    page: z.number().int().nullable(),
    x: z.number().nullable(),
    y: z.number().nullable(),
    text: z
      .string()
      .openapi({ description: "Outside text: the client's words, a voice note's transcription included." }),
    voice: z
      .object({
        seconds: z.number(),
        wave: z.array(z.number()),
        transcription: z.enum(["pending", "done", "failed"]),
      })
      .nullable(),
    attachments: z.array(z.object({ id: z.string(), name: z.string(), contentType: z.string(), size: z.number() })),
    links: z.array(z.string()),
  })
  .openapi("PortalPostNote");
const PostEvent = z
  .object({
    id: z.string(),
    kind: z.enum(["sent", "seen", "adjust_requested", "new_version", "approved", "scheduled", "published"]),
    version: z.number().int(),
    by: z.string().nullable(),
    text: z.string().nullable(),
    auto: z.boolean().openapi({ description: "A change the client marked and never sent, sent by itself." }),
    at: z.string(),
  })
  .openapi("PortalPostEvent");
const CardFile = z.object({ id: z.uuid(), name: z.string().max(200) });
const Card = z
  .object({
    id: z.string(),
    client: z.string(),
    title: z.string(),
    type: z.enum(PORTAL_TYPES),
    state: z.enum(PORTAL_CARD_STATES),
    caption: z.string(),
    date: z.string().nullable(),
    editor: z.string().nullable(),
    owner: z.string().nullable(),
    note: z.string(),
    files: z.array(z.object({ id: z.string(), name: z.string() })),
    produceOn: z.string().nullable().openapi({
      description: "The day whoever is on it makes it (YYYY-MM-DD). Not `date`, the day the post goes out.",
    }),
    list: z.string().nullable(),
    order: z.number(),
    description: z.string(),
    labels: z.array(z.string()),
    members: z.array(z.string()).openapi({ description: "Workspace members on it (user ids)." }),
    checklist: z.array(z.object({ id: z.string(), text: z.string(), done: z.boolean() })),
    comments: z.array(z.object({ id: z.string(), by: z.string(), text: z.string(), at: z.number() })),
    item: z.string().nullable().openapi({ description: "The portal's post this card became, once sent." }),
    task: z.string().nullable().openapi({ description: "The workspace task that stands for it (its id)." }),
    done: z.boolean().openapi({ description: "Finished without going through the portal: history, nothing to make." }),
    material: z.boolean().openapi({ description: "In a list of the client's materials: kept for reference, no work." }),
    finance: z
      .boolean()
      .openapi({ description: "In a list of the client's finance: administrators alone ever read it (ADR 9001 §21)." }),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .openapi("PortalCard");
const CardReview = z
  .object({
    status: z.enum(["in_review", "changes", "approved"]).openapi({
      description:
        "`in_review`: the team still has to decide; `changes`: the team asked for some; `approved`: ready to go up.",
    }),
    reviewId: z
      .string()
      .openapi({ description: "The review to open: the one still waiting, else the newest approved." }),
    approved: z.number().int(),
    total: z.number().int(),
    files: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          status: z.enum(["in_review", "changes", "approved"]),
          reviewId: z.string(),
        }),
      )
      .optional()
      .openapi({
        description:
          "The current version's files of each of the card's pieces in Review, shown on the card while they are in approval.",
      }),
  })
  .nullable()
  .openapi("PortalCardReview", {
    description:
      "What the team decided in Review of a card not sent yet (ADR 9001, addendum 2026-11-18); null: nothing in Review.",
  });
const BoardCard = Card.extend({ review: CardReview }).openapi("PortalBoardCard");
const PlanCard = Card.extend({
  review: CardReview,
  stage: z.enum(PORTAL_COLUMNS).openapi({
    description: "Where the post is: the card's own stage, or the portal's once it was sent. Never typed.",
  }),
  postOn: z.string().nullable(),
  link: z.string().nullable(),
  portalVerified: z.boolean().optional(),
}).openapi("PortalPlanCard");
const ListId = portalId("l");
const LabelId = portalId("e");
const ListKind = z.enum(PORTAL_LIST_KINDS).openapi({
  description:
    "`plan`: a list of the strategic schedule. `materials`: the client's materials (logins, links), no work. `finance`: the client's finance (to charge, paid), seen by administrators alone (ADR 9001 §21).",
});
/** A day that exists, `YYYY-MM-DD` (never "2027-02-30"). */
const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => realDay(v) !== null, { message: "That day doesn't exist" });
/** A schedule list's own week: its first and last day, at most a week apart. */
const Week = z
  .object({ from: Day, to: Day })
  .refine((w) => w.from <= w.to && (Date.parse(w.to) - Date.parse(w.from)) / 86_400_000 <= 6, {
    message: "A week runs forward, seven days at most",
  })
  .openapi("PortalWeek");
const List = z
  .object({ id: z.string(), name: z.string(), kind: ListKind, week: Week.nullable().optional() })
  .openapi("PortalList");
const Label = z.object({ id: z.string(), name: z.string(), color: z.enum(PORTAL_LABEL_COLORS) }).openapi("PortalLabel");
const ListName = z.string().trim().min(1).max(80);
const LabelName = z.string().trim().min(1).max(40);
const Job = z
  .object({
    id: z.string(),
    state: z.enum(["sending", "done", "failed"]),
    client: z.string(),
    item: z.string().nullable(),
    title: z.string().nullable(),
    missing: z.array(Missing),
    link: z.string().nullable(),
    error: z.string().nullable(),
  })
  .openapi("PortalJob");
const CardFields = {
  title: z.string().trim().min(1).max(120),
  type: z.enum(PORTAL_TYPES),
  state: z.enum(PORTAL_CARD_STATES),
  caption: z.string().max(5000),
  // Free text ("semana que vem" too), but a day written as one must exist: never "2027-02-30".
  date: z
    .string()
    .max(40)
    .nullable()
    .refine((v) => v === null || !/^\d{4}-\d{2}-\d{2}/.test(v) || realDay(v) !== null, {
      message: "That day doesn't exist",
    }),
  editor: z.string().max(40).nullable(),
  owner: z.string().max(120).nullable(),
  note: z.string().max(2000),
  files: z.array(CardFile).max(PORTAL_SEND_FILES),
  produceOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((v) => realDay(v) !== null, { message: "That day doesn't exist" })
    .nullable(),
  list: ListId.nullable(),
  order: z.number().finite(),
  description: z.string().max(20000),
  labels: z.array(LabelId).max(30),
  members: z
    .array(z.string().min(1).max(64))
    .max(30)
    .openapi({ description: "People and agents on it; the first has its task, and an agent put first starts on it." }),
  checklist: z.array(z.object({ id: z.string().min(1).max(40), text: z.string().max(300), done: z.boolean() })).max(60),
  done: z.boolean(),
};
const State = z
  .object({
    stale: z.boolean().openapi({
      description: "The portal isn't answering: the posts are the last good read, taken at `readAt`.",
    }),
    readAt: z.string().nullable(),
    queued: z.number().int().openapi({ description: "Edits and schedules still on their way to the portal." }),
  })
  .openapi("PortalState");
const off = errorResponse("This server has no approval portal");
const unavailable = errorResponse("The approval portal didn't answer");

/** ffmpeg on this server, or null: a large video a person sends goes up as its post copy (`portalFileBytes`). */
const portalVideoCopies = createFfmpegVideoCopies();

/**
 * The approval portal (ADR 9001): the team's board per client and the send for a client's approval. Everything goes
 * through the server to the installation's bridge, so its token never reaches a browser. Members read; whoever may
 * give agents work (`assign_work`) changes cards and sends. 404 `portal.off` on a server with no portal.
 */
export function portalRoutes(deps: AppDeps) {
  const { db, adapters, config } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  app.use("/portal-logos/*", requireSession(deps.auth));

  /** Each card's review in Review, read in this workspace (ADR 9001, addendum 2026-11-18). */
  const reviewsOf = (orgId: string) => (cards: PortalCard[]) => cardReviews(db, orgId, cards);
  const portalOff = <C extends Context>(c: C) => apiError(c, 404, "portal.off", "This server has no approval portal");
  // The portal is one workspace's operation (ADR 9001 §18): every other workspace on this server answers as if there
  // were none, so a second business never sees the first one's clients and posts.
  const onlyItsWorkspace = async (c: Context, next: () => Promise<void>) => {
    const orgId = /\/organizations\/([^/]+)\/portal(?:\/|$)/.exec(c.req.path)?.[1];
    if (orgId && !(await portalHere(db, orgId))) return portalOff(c);
    await next();
  };
  app.use("/organizations/:orgId/portal", onlyItsWorkspace);
  app.use("/organizations/:orgId/portal/*", onlyItsWorkspace);
  /** The portal's own refusal as an answer, instead of a 500: its words when it said no, 502 when it didn't answer. */
  const refused = <C extends Context>(c: C, error: unknown) => {
    if (!(error instanceof ApprovalPortalError)) throw error;
    deps.log?.warn("approval portal call failed", { status: error.status, error: error.message });
    return error.status >= 400 && error.status < 500 && error.status !== 401
      ? apiError(c, 400, "portal.refused", error.message)
      : apiError(c, 502, "portal.unavailable", "The approval portal isn't available right now");
  };

  /**
   * The portal as the caller may see it (ADR 9001 §21): whole for an administrator, without the clients' finance for
   * everyone else, in every read and every change. Null: this server has no portal.
   */
  const portalFor = async (c: Context<AppEnv>) => {
    const portal = adapters.approvalPortal;
    if (!portal) return null;
    const orgId = c.req.param("orgId");
    const membership = orgId ? await getMembership(db, c.get("user").id, orgId) : null;
    return can(membership, "administrator") ? portal : withoutFinance(portal);
  };

  /**
   * The files a card carries open for every member and agent of the workspace, wherever they were made
   * (docs/adr/doug-0106-team-work-files.md), so a person puts on a card only a file they read themselves: one out of
   * their reach is refused as a file that isn't there. The card's own files, already open to the team, stay as they are.
   */
  const requireReadableFiles = async (
    orgId: string,
    userId: string,
    files: readonly { id: string }[] | undefined,
    already: readonly { id: string }[] = [],
  ) => {
    const have = new Set(already.map((f) => f.id));
    for (const file of files ?? []) {
      if (have.has(file.id)) continue;
      if (!(await fileRefOf(db, userId, orgId, file.id))) throw new NotFoundError("File not found");
    }
  };

  /**
   * After a person changed a card: its task follows at once instead of at the worker's next pass, and an agent the
   * person just put first on it starts on the task (ADR 9001 §11). Never fails the change: the worker's pass repairs.
   */
  const inStep = async (
    orgId: string,
    userId: string,
    cardId: string,
    leadBefore: string | null,
    lead: string | null,
  ) => {
    const portal = adapters.approvalPortal;
    if (!portal) return;
    const taskDeps = { db, pubsub: adapters.pubsub, log: deps.log };
    try {
      await syncPortalTasks(taskDeps, portal, orgId, { cardId });
      if (lead && lead !== leadBefore) {
        const ref = (await portalTaskRefs(db, orgId)).get(cardId);
        if (ref?.assignee?.type === "agent" && ref.assignee.id === lead) {
          await startPortalAgent(taskDeps, userId, orgId, cardId, lead);
          deps.wakeWorkers?.();
        }
      }
    } catch (error) {
      deps.log?.warn("approval portal: a card's task could not follow it", {
        card: cardId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/tasks",
      tags,
      security,
      summary: "Each card's task: its id and number, to open it from the board (members)",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            tasks: z.array(
              z.object({
                cardId: z.string(),
                id: z.string(),
                number: z.number().int(),
                work: z
                  .object({
                    agentId: z.string(),
                    state: z.enum(["working", "queued"]),
                    place: z.number().int().nullable(),
                  })
                  .nullable()
                  .openapi({
                    description:
                      "The agent on the card at work on it now, or the task waiting its turn in the agent's queue (`place`: 1 is next, by production day); null: neither.",
                  }),
              }),
            ),
          }),
        ),
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      if (!adapters.approvalPortal) return portalOff(c);
      const [refs, work] = await Promise.all([portalTaskRefs(db, orgId), portalAgentWork(db, orgId)]);
      return c.json(
        {
          tasks: [...refs].map(([cardId, ref]) => ({
            cardId,
            id: ref.id,
            number: ref.number,
            work: work.get(ref.id) ?? null,
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal",
      tags,
      security,
      summary: "The approval portal's clients, each with its counts per column (members)",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            clients: z.array(
              z.object({
                client: z.string(),
                counts: Counts,
                open: z.number().int(),
                next: z.string().nullable(),
                color: z.enum(PORTAL_CLIENT_COLORS).nullable(),
                logo: z.string().nullable().openapi({ description: "Where the client's logo is read; null: none." }),
                name: z
                  .string()
                  .nullable()
                  .openapi({ description: "The name the team gave the client; null: the one its id reads as." }),
                mode: z.enum(PORTAL_BOARD_MODES).openapi({
                  description:
                    "`schedule`: the strategic schedule, by week and date. `production`: a board of the work's states, no dates (ADR 9001 §21).",
                }),
                madeAs: z.enum(PORTAL_MADE_AS).nullable().openapi({
                  description: "What it was made as in Gestão de projetos; null: it came from the portal.",
                }),
              }),
            ),
            hidden: z
              .array(z.object({ client: z.string(), name: z.string().nullable() }))
              .openapi({ description: "Clients the team hid: out of `clients` and every list, until shown again." }),
            state: State,
          }),
        ),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        const [{ summaries, naming }, state] = await Promise.all([
          portalClientNaming(db, orgId).then(async (naming) => ({
            naming,
            summaries: await portalOverview(portal, reviewsOf(orgId), naming.made.keys()),
          })),
          portal.state(),
        ]);
        return c.json(
          {
            clients: summaries
              .filter((summary) => !naming.hidden.has(summary.client))
              .map((summary) => ({
                ...summary,
                logo: summary.logo ? portalLogoPath(orgId, summary.client, summary.logo) : null,
                name: naming.names.get(summary.client) ?? null,
                mode: naming.modes.get(summary.client) ?? ("schedule" as const),
                madeAs: naming.made.get(summary.client) ?? null,
              })),
            hidden: [...naming.hidden].sort().map((client) => ({ client, name: naming.names.get(client) ?? null })),
            state,
          },
          200,
        );
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/clients/{client}",
      tags,
      security,
      summary: "One client's board: the team's cards and the portal's posts by column (members)",
      request: { params: OrgParams.extend({ client: ClientId }) },
      responses: {
        200: json(
          z.object({
            client: z.string(),
            state: State,
            cards: z.object({ todo: z.array(BoardCard), doing: z.array(BoardCard) }),
            items: z.object({
              approval: z.array(Item),
              adjusting: z.array(Item),
              approved: z.array(Item),
              scheduled: z.array(Item),
              posted: z.array(Item),
            }),
          }),
        ),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return await (async () => c.json(await portalBoard(portal, client, reviewsOf(orgId)), 200))();
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/cards",
      tags,
      security,
      summary: "Create a card: a post the team still has to make (assign_work)",
      request: {
        params: OrgParams,
        body: body(
          z
            .object({ client: ClientId, ...CardFields })
            .partial()
            .required({ client: true, title: true }),
        ),
      },
      responses: { 200: json(z.object({ card: Card })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { client, ...input } = c.req.valid("json");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return await (async () => {
          await requireReadableFiles(orgId, user.id, input.files);
          const card = await portal.createCard(client, input, user.id);
          await inStep(orgId, user.id, card.id, null, card.members[0] ?? null);
          return c.json({ card }, 200);
        })();
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/portal/cards/{cardId}",
      tags,
      security,
      summary: "Change a card or move it between `todo` and `doing` (assign_work)",
      request: { params: OrgParams.extend({ cardId: CardId }), body: body(z.object(CardFields).partial()) },
      responses: { 200: json(z.object({ card: Card })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return await (async () => {
          const patch = c.req.valid("json");
          const before =
            patch.members || patch.files ? (await portal.cards()).find((card) => card.id === cardId) : undefined;
          await requireReadableFiles(orgId, user.id, patch.files, before?.files);
          const card = await portal.updateCard(cardId, patch, user.id);
          await inStep(orgId, user.id, card.id, before?.members[0] ?? null, card.members[0] ?? null);
          return c.json({ card }, 200);
        })();
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal/cards/{cardId}",
      tags,
      security,
      summary: "Delete a card (assign_work)",
      request: { params: OrgParams.extend({ cardId: CardId }) },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return await (async () => {
          await safeDeleteCard(db, portal, orgId, cardId, user.id);
          await cancelPortalTask(
            { db, pubsub: adapters.pubsub, log: deps.log },
            { type: "person", userId: user.id },
            orgId,
            cardId,
          ).catch(() => {});
          return c.body(null, 204);
        })();
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/send",
      tags,
      security,
      summary: "Send Drive files to a client's approval (assign_work)",
      description:
        "Each file is read as the caller may download it, then goes to the portal through the bridge. Only the client, the type and the files are required: what a post still lacks comes back in the job's `missing`. Answers at once with the job; read `GET …/portal/jobs/{jobId}` until it is `done` or `failed` (a video takes minutes). `card`: the board's card this send finishes, removed once it is done. The same `key` never sends twice. 429 past 30 sends a minute.",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            client: ClientId,
            type: z.enum(PORTAL_TYPES),
            artifactIds: z.array(z.uuid()).min(1).max(PORTAL_SEND_FILES),
            coverArtifactId: z.uuid().optional(),
            title: z.string().max(120).optional(),
            caption: z.string().max(5000).optional(),
            editor: z.string().max(40).optional(),
            card: CardId.optional(),
            key: z.string().max(120).optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ job: Job })),
        429: errorResponse("Too many sends"),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const input = c.req.valid("json");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const artifacts = deps.extras?.artifacts;
      if (!artifacts) throw new Error("artifacts are not configured on this server");
      if (!(await adapters.rateLimiter.consume(`portal-send:${user.id}`, PORTAL_SENDS_PER_PERSON)).allowed) {
        return apiError(c, 429, "rate_limited", "Slow down");
      }
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return await (async () => {
          const job = await sendForApproval(portal, personPortalReader(artifacts, user.id, orgId, portalVideoCopies), {
            ...input,
            // The agent that made the art holds the post when the person names nobody (doug-0105 §1).
            editor: input.editor || (await portalAuthorOf(db, orgId, input.artifactIds)) || undefined,
            key: input.key ? `${orgId}:${input.key}` : undefined,
            by: user.id,
          });
          if (job.state !== "failed" && (input.card || job.item)) {
            await syncPortalTaskForItem({ db, pubsub: adapters.pubsub, log: deps.log }, portal, orgId, {
              cardId: input.card,
              client: input.client,
              itemId: job.item ?? undefined,
            });
          }
          return c.json({ job }, 200);
        })();
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/jobs/{jobId}",
      tags,
      security,
      summary: "How a send is going (members)",
      request: { params: OrgParams.extend({ jobId: z.string().regex(/^[0-9a-f]{8,32}$/) }) },
      responses: { 200: json(z.object({ job: Job })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, jobId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return await (async () => {
          const job = await portal.job(jobId);
          if (!job) return apiError(c, 404, "not_found", "No such send");
          const verified = await verifyDonePortalJob(portal, job, c.get("user").id);
          return c.json({ job: verified }, 200);
        })();
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  // Everything the client said on a post and its history, for the team (docs/adr/doug-0105-client-portal-loop.md §4):
  // each version's points with words, voice notes, prints and links. The installation's own portal only; a bridge's
  // posts are not kept here, so they read as none.
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}/history",
      tags,
      security,
      summary: "What the client said on a post and what happened to it, oldest first",
      request: { params: OrgParams.extend({ client: ClientId, itemId: ItemId }) },
      responses: {
        200: json(z.object({ notes: z.array(PostNote), events: z.array(PostEvent) })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const history = await teamPostHistory(db, orgId, client, itemId);
      if (!history) return apiError(c, 404, "portal.no_history", "This post has no history here");
      return c.json(history, 200);
    },
  );

  // A voice note (`voice`) or a print the client sent with a note, played or opened by the team. Its own type, never a
  // page: `sandbox` and `nosniff`, as the thumbnails.
  app.get("/organizations/:orgId/portal/notes/:noteId/files/:fileId", async (c) => {
    const orgId = c.req.param("orgId");
    await requirePermission(db, c.get("user").id, orgId, "read");
    const fileId = c.req.param("fileId");
    if (fileId !== "voice" && !z.uuid().safeParse(fileId).success) {
      return apiError(c, 404, "portal.no_file", "No such file");
    }
    const file = await teamNoteFile({ db, blobs: adapters.platformBlobs }, orgId, c.req.param("noteId"), fileId);
    if (!file) return apiError(c, 404, "portal.no_file", "No such file");
    return new Response(file.body as Uint8Array<ArrayBuffer>, {
      headers: {
        "content-type": file.contentType,
        "content-length": String(file.body.length),
        "content-disposition": contentDisposition(file.name),
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
        "cache-control": "private, max-age=3600",
      },
    });
  });

  // A post's thumbnail for the apps' lists (Decisões' rows): its cover, first picture or video's first frame as a small
  // WebP (`portalItemThumbnail`), for the workspace's members as every portal read; its Review files read as their
  // full copies are. `v` (the post's version) names it, so a phone keeps it for good; 404 when there is nothing to show
  // and the app keeps its icon. Shown in an <img>: its own type, never sniffed, never a page.
  app.get("/organizations/:orgId/portal/clients/:client/items/:itemId/thumbnail", async (c) => {
    const orgId = c.req.param("orgId");
    const userId = c.get("user").id;
    await requirePermission(db, userId, orgId, "read");
    const files = deps.extras?.artifacts;
    if (!adapters.approvalPortal || !files) return portalOff(c);
    const thumb = await portalItemThumbnail(
      { db, artifacts: files, blobs: adapters.platformBlobs },
      userId,
      orgId,
      c.req.param("client"),
      c.req.param("itemId"),
    );
    if (!thumb) return apiError(c, 404, "portal.no_thumbnail", "This post has no picture to show");
    return new Response(thumb.body, {
      headers: {
        "content-type": thumb.contentType,
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox",
        "cache-control": c.req.query("v") ? "private, max-age=31536000, immutable" : "private, max-age=300",
      },
    });
  });

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}",
      tags,
      security,
      summary: "Complete or change a post at the portal: title, caption, date, status, editor (assign_work)",
      request: {
        params: OrgParams.extend({ client: ClientId, itemId: ItemId }),
        body: body(
          z
            .object({
              title: z.string().trim().min(1).max(120),
              caption: z.string().max(5000),
              // A date is only cleared here; it is set by scheduling the post (ADR 9001, addendum 2026-11-17).
              scheduledFor: z.null(),
              // Scheduled and posted come from the portal itself, never from an edit.
              status: z.enum(PORTAL_STATUSES).exclude(["scheduled", "published"]),
              editor: z.string().max(40),
            })
            .partial(),
        ),
      },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return await (async () => {
          await portal.editItem(client, itemId, c.req.valid("json"), user.id);
          await syncPortalTaskForItem({ db, pubsub: adapters.pubsub, log: deps.log }, portal, orgId, {
            client,
            itemId,
          });
          return c.body(null, 204);
        })();
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}",
      tags,
      security,
      summary: "Delete a post sent to the portal, before it is scheduled (assign_work)",
      description:
        "Waiting on the client, in adjustment or approved: the client no longer sees it. A post already released to the publishing service is refused (409). The card it was sent from goes with it, and that card's task is canceled.",
      request: { params: OrgParams.extend({ client: ClientId, itemId: ItemId }) },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        const sentFrom = (await portal.cards(client).catch(() => [])).filter((card) => card.item === itemId);
        await portal.deleteItem(client, itemId, user.id);
        // The card that became this post would come back to the board as work to do: it leaves with it (files backed up).
        for (const card of sentFrom) {
          await safeDeleteCard(db, portal, orgId, card.id, user.id).catch(() => {});
          await cancelPortalTask(
            { db, pubsub: adapters.pubsub, log: deps.log },
            { type: "person", userId: user.id },
            orgId,
            card.id,
          ).catch(() => {});
        }
        return c.body(null, 204);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  // Take a post off the portal without deleting it, list taken-off posts, and bring one back.
  const ArchivedItem = Item.extend({ archivedAt: z.string().nullable(), archivedBy: z.string().nullable() });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/clients/{client}/archived",
      tags,
      security,
      summary: "A client's posts taken off the portal, the latest first (members)",
      request: { params: OrgParams.extend({ client: ClientId }) },
      responses: { 200: json(z.object({ items: z.array(ArchivedItem) })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        return c.json({ items: portal.archivedItems ? await portal.archivedItems(client) : [] }, 200);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}/archive",
      tags,
      security,
      summary: "Take a post off the portal without deleting it, undone by restore (assign_work)",
      description:
        "The client no longer sees it, nor is told of it. Its files, notes and card stay. A post already released for publication is refused.",
      request: {
        params: OrgParams.extend({ client: ClientId, itemId: ItemId }),
        body: body(z.object({ reason: z.string().max(300).optional() })),
      },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal?.archiveItem) return portalOff(c);
      try {
        await portal.archiveItem(client, itemId, user.id, c.req.valid("json").reason);
        return c.body(null, 204);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}/restore",
      tags,
      security,
      summary: "Bring back a post taken off the portal, as it was (assign_work)",
      request: { params: OrgParams.extend({ client: ClientId, itemId: ItemId }) },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal?.restoreItem) return portalOff(c);
      try {
        await portal.restoreItem(client, itemId, user.id);
        return c.body(null, 204);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}/schedule",
      tags,
      security,
      summary:
        "Schedule an approved post: released at the portal, which takes it to the publishing service (assign_work)",
      description:
        "Only a post the client approved, at a time in the future. The post turns `scheduled` once the publishing service has it, usually within minutes; until then it stays `approved` with its date.",
      request: {
        params: OrgParams.extend({ client: ClientId, itemId: ItemId }),
        body: body(z.object({ scheduledFor: z.string().regex(PORTAL_WHEN).max(40) })),
      },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      try {
        await portal.scheduleItem(client, itemId, c.req.valid("json").scheduledFor, user.id);
        await syncPortalTaskForItem({ db, pubsub: adapters.pubsub, log: deps.log }, portal, orgId, {
          client,
          itemId,
        });
        return c.body(null, 204);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}/approve",
      tags,
      security,
      summary: "Approve a post in the client's place, when the client stopped answering (administrator)",
      description:
        "ADR 9001 §19. Only a post waiting on the client (sent, seen, or its new version sent). It turns `approved` at the portal, as a client's approval would, and the card it came from says who approved it and why.",
      request: {
        params: OrgParams.extend({ client: ClientId, itemId: ItemId }),
        body: body(z.object({ note: z.string().trim().max(TEAM_APPROVAL_NOTE).optional() })),
      },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "administrator");
      const portal = await portalFor(c);
      if (!portal) return portalOff(c);
      const note = c.req.valid("json").note || undefined;
      try {
        const post = await approveForClient(portal, { client, item: itemId, note, by: user.id, byName: user.name });
        await recordAudit(db, {
          orgId,
          actor: { type: "person", id: user.id },
          action: "portal.approved_for_client",
          target: { type: "portal_post", id: `${client}/${itemId}` },
          details: { title: post.title, client, ...(note ? { note } : {}) },
        });
        await syncPortalTaskForItem({ db, pubsub: adapters.pubsub, log: deps.log }, portal, orgId, {
          client,
          itemId,
        });
        return c.body(null, 204);
      } catch (error) {
        return refused(c, error);
      }
    },
  );

  // ── The strategic schedule (ADR 9001 §8) ──────────────────────────────────────────────────────────────────────

  /** One typed handler for a portal call: off, the call, or the portal's refusal as an answer. */
  const guarded = async <C extends Context<AppEnv>, T>(
    c: C,
    run: (portal: NonNullable<typeof adapters.approvalPortal>) => Promise<T>,
  ) => {
    const portal = await portalFor(c);
    if (!portal) return { ok: false as const, response: portalOff(c) };
    try {
      return { ok: true as const, value: await run(portal) };
    } catch (error) {
      return { ok: false as const, response: refused(c, error) };
    }
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/pipeline",
      tags,
      security,
      summary: "Everything not posted yet across every client, one entry each: the overview's pipeline (members)",
      description:
        "A team's card or a post at the portal no card stands for, with its stage, the members on it, its production and post dates, whether it is late, and the client's note when it waits on an adjustment (and when it was written), and a card's first file.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            day: z.string(),
            state: State,
            entries: z.array(
              z.object({
                client: z.string(),
                kind: z.enum(["card", "post"]),
                id: z.string(),
                title: z.string(),
                type: z.enum(PORTAL_TYPES),
                stage: z.enum(PORTAL_COLUMNS),
                members: z.array(z.string()),
                produceOn: z.string().nullable(),
                postOn: z.string().nullable(),
                late: z.boolean(),
                note: z.string().nullable(),
                noteAt: z.string().nullable(),
                file: z.object({ id: z.string(), name: z.string() }).nullable(),
                picture: z.string().nullable().openapi({
                  description:
                    "A post with no Drive file (sent with no card): its picture at this server's portal, read at `…/portal/pictures/{picture}`; null: none.",
                }),
                link: z.string().nullable(),
                review: CardReview,
                updatedAt: z.number(),
              }),
            ),
          }),
        ),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const out = await guarded(c, (portal) => portalPipeline(portal, undefined, undefined, reviewsOf(orgId)));
      if (!out.ok) return out.response;
      const { hidden } = await portalClientNaming(db, orgId);
      const entries = out.value.entries.filter((e) => !hidden.has(e.client));
      const pictures = await portalPostPictures(
        db,
        orgId,
        entries.filter((e) => e.kind === "post" && !e.file).map((e) => e.id),
      );
      return c.json(
        {
          ...out.value,
          entries: entries.map((e) => ({ ...e, picture: e.file ? null : (pictures.get(e.id) ?? null) })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/to-schedule",
      tags,
      security,
      summary: "Approved posts nobody scheduled yet, across every client, the longest waiting first (members)",
      description:
        "What waits for a person of the team to schedule by hand: Home lists them under Waiting on you. A post only gets a date when someone schedules it (ADR 9001, addendum 2026-11-17).",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ items: z.array(Item) })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const out = await guarded(c, async (portal) => ({ items: await portalToSchedule(portal) }));
      if (!out.ok) return out.response;
      const { hidden } = await portalClientNaming(db, orgId);
      return c.json({ items: out.value.items.filter((item) => !hidden.has(item.client)) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/clients/{client}/plan",
      tags,
      security,
      summary:
        "A client's strategic schedule: its lists with their cards, the labels, and posts no card stands for (members)",
      request: { params: OrgParams.extend({ client: ClientId }) },
      responses: {
        200: json(
          z.object({
            client: z.string(),
            state: State,
            lists: z.array(List.extend({ cards: z.array(PlanCard) })),
            unlisted: z.array(PlanCard),
            loose: z.array(Item),
            labels: z.array(Label),
          }),
        ),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const out = await guarded(c, (portal) => portalPlan(portal, client, reviewsOf(orgId)));
      return out.ok ? c.json(out.value, 200) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/mine",
      tags,
      security,
      summary: "What the caller has to make: the cards they are on that aren't out yet, by production date (members)",
      description:
        "`late` (production date before today), `today`, `next` and `undated`. Today is the portal's own day. A card leaves once its post is with the client, approved or out.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            day: z.string(),
            late: z.array(PlanCard),
            today: z.array(PlanCard),
            next: z.array(PlanCard),
            undated: z.array(PlanCard),
            inReview: z.array(PlanCard).optional(),
          }),
        ),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      await requirePermission(db, user.id, orgId, "read");
      const queue = await portalQueueOf(db, orgId, user.id);
      const out = await guarded(c, (portal) =>
        myPortalWork(portal, user.id, undefined, undefined, reviewsOf(orgId), queue),
      );
      if (!out.ok) return out.response;
      const work = out.value;
      const { hidden } = await portalClientNaming(db, orgId);
      const shown = <T extends { client: string }>(cards: T[]) => cards.filter((card) => !hidden.has(card.client));
      return c.json(
        {
          day: work.today,
          late: shown(work.late),
          today: shown(work.today_),
          next: shown(work.next),
          undated: shown(work.undated),
          inReview: shown(work.inReview),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/clients/{client}/lists",
      tags,
      security,
      summary: "Add a list to a client's schedule; a name it already has answers that list (assign_work)",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(z.object({ name: ListName, kind: ListKind.optional(), week: Week.nullable().optional() })),
      },
      responses: { 200: json(z.object({ list: List })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const { name, kind, week } = c.req.valid("json");
      const out = await guarded(c, (portal) => portal.createList(client, name, kind, week ?? null));
      return out.ok ? c.json({ list: out.value }, 200) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal/clients/{client}/lists/order",
      tags,
      security,
      summary: "Reorder a client's lists: every list once, in the new order (assign_work)",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(z.object({ ids: z.array(ListId).max(200) })),
      },
      responses: { 200: json(z.object({ lists: z.array(List) })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const out = await guarded(c, (portal) => portal.orderLists(client, c.req.valid("json").ids));
      return out.ok ? c.json({ lists: out.value }, 200) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/portal/lists/{listId}",
      tags,
      security,
      summary: "Rename a list, set its week, or move it between the schedule and the client's materials (assign_work)",
      request: {
        params: OrgParams.extend({ listId: ListId }),
        body: body(
          z
            .object({ name: ListName.optional(), kind: ListKind.optional(), week: Week.nullable().optional() })
            .refine((v) => v.name !== undefined || v.kind !== undefined || v.week !== undefined, {
              message: "Give a name, a kind or a week",
            }),
        ),
      },
      responses: { 200: json(z.object({ list: List })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, listId } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const { name, kind, week } = c.req.valid("json");
      const out = await guarded(c, async (portal) => {
        // The week goes first: an outside portal from before weeks answers without it (its write changed nothing),
        // and then nothing else is written either, so the request is applied whole or refused whole.
        let list = week !== undefined ? await portal.setListWeek(listId, week) : null;
        if (week && !list?.week) return null;
        if (name !== undefined) list = await portal.renameList(listId, name);
        if (kind !== undefined) list = await portal.setListKind(listId, kind);
        return list as NonNullable<typeof list>;
      });
      if (!out.ok) return out.response;
      // Said in plain words, never a silent save.
      if (!out.value) return apiError(c, 409, "portal.no_weeks", "This approval portal doesn't keep a list's week");
      return c.json({ list: out.value }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal/lists/{listId}",
      tags,
      security,
      summary: "Delete a list; its cards stay, in no list (assign_work)",
      request: { params: OrgParams.extend({ listId: ListId }) },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, listId } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const out = await guarded(c, (portal) => portal.deleteList(listId));
      return out.ok ? c.body(null, 204) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/labels",
      tags,
      security,
      summary: "The team's labels, the same for every client (members)",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ labels: z.array(Label) })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const out = await guarded(c, (portal) => portal.labels());
      return out.ok ? c.json({ labels: out.value }, 200) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/labels",
      tags,
      security,
      summary: "Create a label (assign_work)",
      request: {
        params: OrgParams,
        body: body(z.object({ name: LabelName, color: z.enum(PORTAL_LABEL_COLORS) })),
      },
      responses: { 200: json(z.object({ label: Label })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const { name, color } = c.req.valid("json");
      const out = await guarded(c, (portal) => portal.createLabel(name, color));
      return out.ok ? c.json({ label: out.value }, 200) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/portal/labels/{labelId}",
      tags,
      security,
      summary: "Rename or recolour a label (assign_work)",
      request: {
        params: OrgParams.extend({ labelId: LabelId }),
        body: body(z.object({ name: LabelName, color: z.enum(PORTAL_LABEL_COLORS) }).partial()),
      },
      responses: { 200: json(z.object({ label: Label })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, labelId } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const out = await guarded(c, (portal) => portal.updateLabel(labelId, c.req.valid("json")));
      return out.ok ? c.json({ label: out.value }, 200) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal/labels/{labelId}",
      tags,
      security,
      summary: "Delete a label; it leaves every card (assign_work)",
      request: { params: OrgParams.extend({ labelId: LabelId }) },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, labelId } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const out = await guarded(c, (portal) => portal.deleteLabel(labelId));
      return out.ok ? c.body(null, 204) : out.response;
    },
  );

  // What an approval in the Revisor means for each client (docs/adr/doug-0010-design-review.md §8).
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal/client-settings",
      tags,
      security,
      summary:
        "What an approved design piece does for each client: goes to the client (`portal`) or `direct` (members)",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            settings: z.array(z.object({ client: z.string(), afterApprove: z.enum(AFTER_APPROVE) })),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      await requirePermission(db, c.get("user").id, orgId, "read");
      const rows = await portalClientSettingsOf(db, orgId);
      return c.json(
        {
          settings: rows.map(
            (r) => ({ client: r.client, afterApprove: r.afterApprove === "direct" ? "direct" : "portal" }) as const,
          ),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal/clients/{client}/after-approve",
      tags,
      security,
      summary:
        "Set what an approved design piece does for a client: to the client's approval (`portal`) or approved and scheduled on its card's day (`direct`) (assign_work)",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(z.object({ afterApprove: z.enum(AFTER_APPROVE) })),
      },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      await setAfterApprove(db, orgId, client, c.req.valid("json").afterApprove, user.id);
      return c.body(null, 204);
    },
  );

  /** A change to how a client is known (its colour, its logo), in the audit log like its name and hiding. */
  const auditLook = (orgId: string, userId: string, client: string, action: string, details: Record<string, unknown>) =>
    recordAudit(db, {
      orgId,
      actor: { type: "person", id: userId },
      action,
      target: { type: "portal_client", id: client },
      details: { client, ...details },
    });

  // A client or a project made in Gestão de projetos (docs/adr/doug-0111-project-management-name.md). Where the server
  // keeps the portal itself, its side gets the client too, with its link; a bridge's portal makes its own clients.
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/clients",
      tags,
      security,
      summary: "Make a client or a project in Gestão de projetos (assign_work)",
      description: "Answers the id of its board, made from the name. A project starts on the production board.",
      request: {
        params: OrgParams,
        body: body(z.object({ name: z.string().trim().min(1).max(60), as: z.enum(PORTAL_MADE_AS) })),
      },
      responses: {
        200: json(z.object({ client: z.string(), name: z.string() })),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const { name, as } = c.req.valid("json");
      const out = await guarded(c, async (portal) => {
        const known = (await portalOverview(portal)).map((s) => s.client);
        const made = await makePortalBoard(db, orgId, { name, as, known }, user.id);
        if (adapters.approvalPortalEmbedded) {
          await upsertPortalClient(clientDeps(), orgId, { client: made.client, name: made.name }, user.id);
        }
        return made;
      });
      return out.ok ? c.json(out.value, 200) : out.response;
    },
  );

  // The portal has no rename or delete for a client: the team's name and hiding are kept here (ADR 9001, addendum
  // 2026-11-18), and change nothing at the portal.
  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal/clients/{client}/name",
      tags,
      security,
      summary: "Give a client the name the team shows, or back to the one its id reads as with null (assign_work)",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(z.object({ name: z.string().max(200).nullable() })),
      },
      responses: { 200: json(z.object({ name: z.string().nullable() })), ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      if (!adapters.approvalPortal) return portalOff(c);
      const name = await setPortalClientName(db, orgId, client, c.req.valid("json").name, user.id);
      return c.json({ name }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal/clients/{client}/hidden",
      tags,
      security,
      summary: "Hide a client from every list and count, or show it again (assign_work)",
      description: "Nothing changes at the portal: its posts and cards stay there, and showing it brings them back.",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(z.object({ hidden: z.boolean() })),
      },
      responses: { ...noContent, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      if (!adapters.approvalPortal) return portalOff(c);
      await setPortalClientHidden(db, orgId, client, c.req.valid("json").hidden, user.id);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal/clients/{client}/mode",
      tags,
      security,
      summary: "Set a client's board: the strategic schedule by week, or production states with no dates (assign_work)",
      description:
        "ADR 9001 §21. Only how the apps draw the client's lists changes: its lists and cards stay as they are.",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(z.object({ mode: z.enum(PORTAL_BOARD_MODES) })),
      },
      responses: { 200: json(z.object({ mode: z.enum(PORTAL_BOARD_MODES) })), ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      if (!adapters.approvalPortal) return portalOff(c);
      const mode = await setPortalClientMode(db, orgId, client, c.req.valid("json").mode, user.id);
      return c.json({ mode }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal/clients/{client}/color",
      tags,
      security,
      summary: "Give a client its colour, or take it away with null (assign_work)",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(z.object({ color: z.enum(PORTAL_CLIENT_COLORS).nullable() })),
      },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const { color } = c.req.valid("json");
      const out = await guarded(c, (portal) => portal.setClientColor(client, color));
      if (!out.ok) return out.response;
      await auditLook(orgId, user.id, client, "portal.client_color_set", { color });
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal/clients/{client}/logo",
      tags,
      security,
      summary: "Set a client's logo: a square JPEG, PNG or WebP up to 2 MB (assign_work)",
      request: {
        params: OrgParams.extend({ client: ClientId }),
        body: body(
          z.object({
            imageBase64: z
              .string()
              .min(1)
              .max(3_000_000)
              .openapi({ description: "The image bytes in base64 (a data: URL prefix is accepted)." }),
            contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
          }),
        ),
      },
      responses: {
        200: json(z.object({ logo: z.string() })),
        429: errorResponse("Too many logo changes"),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const limit = await adapters.rateLimiter.consume(`portal-logo:${orgId}`, { limit: 40, windowMs: 3600_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many logo changes. Try again later.");
      const out = await guarded(c, (portal) =>
        setPortalClientLogo({ blobs: adapters.platformBlobs, portal }, orgId, client, c.req.valid("json")),
      );
      if (!out.ok) return out.response;
      await auditLook(orgId, c.get("user").id, client, "portal.client_logo_set", {});
      return c.json(out.value, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal/clients/{client}/logo",
      tags,
      security,
      summary: "Remove a client's logo: back to its initials (assign_work)",
      request: { params: OrgParams.extend({ client: ClientId }) },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      await requireChangePermission(db, c.get("user").id, orgId, "assign_work");
      const out = await guarded(c, (portal) =>
        removePortalClientLogo({ blobs: adapters.platformBlobs, portal }, orgId, client),
      );
      if (!out.ok) return out.response;
      await auditLook(orgId, c.get("user").id, client, "portal.client_logo_removed", {});
      return c.body(null, 204);
    },
  );

  // A post's picture at this server's portal, for the workspace's members: the overview's picture of a post sent with
  // no card (`picture` in the pipeline). A file id names one version's file, which never changes: cached for good.
  app.get("/organizations/:orgId/portal/pictures/:fileId", async (c) => {
    const orgId = c.req.param("orgId");
    await requirePermission(db, c.get("user").id, orgId, "read");
    const file = await memberPortalPicture({ db, blobs: adapters.platformBlobs }, orgId, c.req.param("fileId"));
    return file ? imageFile(file) : c.json({ error: { code: "not_found", message: "No such picture" } }, 404);
  });

  // The logo's file, for the org's members, like a channel's photo. The name is a content hash: cached for good.
  app.get("/portal-logos/:orgId/:client/:file", async (c) =>
    imageFile(
      await portalClientLogoFile(
        { db, blobs: adapters.platformBlobs },
        c.get("user").id,
        c.req.param("orgId"),
        c.req.param("client"),
        c.req.param("file"),
      ),
    ),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/cards/{cardId}/comments",
      tags,
      security,
      summary: "Comment on a card (members who may post)",
      request: {
        params: OrgParams.extend({ cardId: CardId }),
        body: body(z.object({ text: z.string().trim().min(1).max(5000) })),
      },
      responses: { 200: json(z.object({ card: Card })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "post");
      const out = await guarded(c, (portal) => portal.comment(cardId, c.req.valid("json").text, user.id));
      return out.ok ? c.json({ card: out.value }, 200) : out.response;
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/cards/{cardId}/thread",
      tags,
      security,
      summary: "The card's conversation in its client's group, made on first use (members who may post)",
      description:
        "Where a request about the card is said: one thread per card in the client's group channel, so the group keeps every request and what was done. `thread` is null when the client has no group the person reads.",
      request: { params: OrgParams.extend({ cardId: CardId }) },
      responses: {
        200: json(
          z.object({
            thread: z.object({ channelId: z.string(), rootId: z.string(), created: z.boolean() }).nullable(),
          }),
        ),
        502: unavailable,
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "post");
      const out = await guarded(c, async (portal) => (await portal.cards()).find((card) => card.id === cardId) ?? null);
      if (!out.ok) return out.response;
      if (!out.value) return apiError(c, 404, "not_found", "No such card");
      const thread = await portalCardThread({ db, pubsub: adapters.pubsub, log: deps.log }, user.id, orgId, out.value);
      return c.json({ thread }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal/cards/{cardId}/comments/{commentId}",
      tags,
      security,
      summary: "Delete a comment: one's own, or any with assign_work",
      request: {
        params: OrgParams.extend({ cardId: CardId, commentId: portalId("m") }),
      },
      responses: { 200: json(z.object({ card: Card })), 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, cardId, commentId } = c.req.valid("param");
      const user = c.get("user");
      const membership = await requireChangePermission(db, user.id, orgId, "post");
      const out = await guarded(c, async (portal) => {
        const card = (await portal.cards()).find((found) => found.id === cardId);
        const comment = card?.comments.find((m) => m.id === commentId);
        if (!comment) return null;
        if (comment.by !== user.id && !can(membership, "assign_work")) return "forbidden" as const;
        return portal.deleteComment(cardId, commentId);
      });
      if (!out.ok) return out.response;
      if (out.value === null) return apiError(c, 404, "not_found", "No such comment");
      if (out.value === "forbidden") return apiError(c, 403, "forbidden", "That comment isn't yours");
      return c.json({ card: out.value }, 200);
    },
  );

  // ---------- the installation's own portal: its clients and their links ----------

  // Who may see the clients and their links: only where this server keeps its own portal (a bridge's clients live at
  // that service). Every route below answers `404 portal.off` on a server with a bridge or with no portal.
  const ownPortal = () => Boolean(adapters.approvalPortalEmbedded && adapters.approvalPortal);
  const clientDeps = () => ({ db, publicUrl: config.PUBLIC_URL, secret: config.AGENTES_SECRET });
  /**
   * The portal is one workspace's (ADR 9001 §18, `portalBelongsTo`): every other workspace on the same server answers
   * `404 portal.off` on each of these, so a second business never sees or makes a client of the first. Read on every
   * request, not cached: a client made here is the workspace's from then on.
   */
  const itsPortal = async <C extends Context>(c: C, orgId: string) => {
    if (!ownPortal() || !(await portalBelongsTo(db, orgId))) {
      return portalOff(c);
    }
    return null;
  };
  /** What a change of a client or its link leaves in the log (audit.ts): who, what, and which one. */
  const auditClient = async (
    orgId: string,
    userId: string,
    action:
      | "portal.client_created"
      | "portal.client_updated"
      | "portal.client_removed"
      | "portal.link_made"
      | "portal.link_revoked",
    client: string,
    details: Record<string, unknown> = {},
  ) =>
    recordAudit(db, {
      orgId,
      actor: { type: "person", id: userId },
      action,
      target: { type: "portal_client", id: client },
      details,
    });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal-clients",
      tags,
      security,
      summary: "The installation's portal clients, each with its contacts and its own link (members)",
      description:
        "On a server that keeps its own approval portal (no bridge): each client the team makes work for, its name, its contacts told when a post waits on them, and the address of its link, `<PUBLIC_URL>/p/<token>`. 404 `portal.off` when the portal is a bridge's or absent.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            clients: z.array(PortalClient.omit({ link: true })),
            /** The clients' links, shown only to who may manage the portal (`assign_work`), by the client's id. */
            links: z
              .record(z.string(), z.string())
              .openapi({ description: "Each client's live address; a client the caller can't manage is absent." }),
          }),
        ),
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      const membership = await requirePermission(db, c.get("user").id, orgId, "read");
      const clients = await listPortalClients(clientDeps(), orgId);
      // A client's link is its own address: a member who may read the clients sees the names and contacts, and only
      // someone who may manage the portal (`assign_work`) is given the links to send.
      const mayManage = can(membership, "assign_work");
      const links: Record<string, string> = {};
      for (const client of clients) if (mayManage && client.link) links[client.client] = client.link;
      return c.json({ clients: clients.map(({ link: _link, ...row }) => row), links }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal-clients/{client}",
      tags,
      security,
      summary: "Make a client, or change its name, contacts and colour (assign_work)",
      description:
        "The installation's own portal: a client's name, its contacts (each an `id`, a `name`, an `email` and/or a `whatsapp` with the country code) and a colour. A new client starts with a link of its own. What the team's clients are called by is `client` (lowercase letters, digits, hyphens).",
      request: {
        params: OrgParams.extend({ client: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }),
        body: body(
          z.object({
            name: z.string().trim().min(1).max(80),
            contacts: z
              .array(
                z.object({
                  id: z.string().max(80).optional(),
                  name: z.string().trim().min(1).max(80),
                  email: z.string().trim().max(200).nullish(),
                  whatsapp: z.string().trim().max(24).nullish(),
                }),
              )
              .max(10)
              .optional(),
            color: z.enum(PORTAL_CLIENT_COLORS).nullable().optional(),
            /** The language its notices are written in; null (or absent): the workspace owner's own. */
            locale: z.enum(USER_LOCALES).nullable().optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ client: PortalClient })),
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const input = c.req.valid("json");
      const existed = Boolean(await getPortalClient(db, orgId, client));
      const saved = await upsertPortalClient(clientDeps(), orgId, { client, ...input }, user.id);
      await auditClient(orgId, user.id, existed ? "portal.client_updated" : "portal.client_created", client, {
        name: saved.name,
      });
      return c.json({ client: saved }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal-clients/{client}",
      tags,
      security,
      summary: "Remove a client and its links (assign_work)",
      request: { params: OrgParams.extend({ client: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }) },
      responses: { ...noContent, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const found = await getPortalClient(db, orgId, client);
      await removePortalClient(db, orgId, client);
      if (found) await auditClient(orgId, user.id, "portal.client_removed", client, { name: found.name });
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal-clients/{client}/link",
      tags,
      security,
      summary: "Make a new link for a client, revoking the one before (assign_work)",
      description:
        "The client's old address stops working as the new one is made. Answers the new address, `<PUBLIC_URL>/p/<token>`, to copy and send.",
      request: { params: OrgParams.extend({ client: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }) },
      responses: {
        200: json(z.object({ link: z.string() })),
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const found = await getPortalClient(db, orgId, client);
      if (!found) return apiError(c, 404, "not_found", "No such client");
      const link = await makeClientLink(clientDeps(), orgId, found.id, user.id);
      await auditClient(orgId, user.id, "portal.link_made", client);
      return c.json({ link }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/portal-clients/{client}/link",
      tags,
      security,
      summary: "Revoke a client's link: the address answers nothing from then on (assign_work)",
      request: { params: OrgParams.extend({ client: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/) }) },
      responses: { ...noContent, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      await revokeClientLink({ db }, orgId, client);
      await auditClient(orgId, user.id, "portal.link_revoked", client);
      return c.body(null, 204);
    },
  );

  // The number the portal's notices go out as, and the connected ones to pick from (docs/adr/doug-0031 §7).
  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/portal-notices",
      tags,
      security,
      summary: "Which of the workspace's WhatsApp numbers tells the portal's clients, and the ones it may be (members)",
      description:
        "The approval portal's notices go out by e-mail to a client's contacts, and by WhatsApp from the number chosen here, when there is one: with none, nothing goes by WhatsApp. `numbers` are the workspace's connected numbers.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            number: z.string().nullable(),
            numbers: z.array(z.object({ id: z.string(), label: z.string(), phone: z.string().nullable() })),
          }),
        ),
        ...errors,
        404: off,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      await requirePermission(db, c.get("user").id, orgId, "read");
      const actor = await portalNoticeActorOf(db, c.get("user").id, orgId);
      return c.json(await portalNoticeSettingsOf(db, orgId, actor), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/portal-notices",
      tags,
      security,
      summary: "Set the number the portal's notices go out as, or none with null (assign_work)",
      request: {
        params: OrgParams,
        body: body(z.object({ number: z.string().nullable() })),
      },
      responses: { ...noContent, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const actor = await portalNoticeActorOf(db, user.id, orgId);
      await setPortalNoticeNumber(db, orgId, c.req.valid("json").number, actor);
      await recordAudit(db, {
        orgId,
        actor: { type: "person", id: user.id },
        action: "portal.notice_number_set",
        target: { type: "portal", id: orgId },
        details: { number: c.req.valid("json").number },
      });
      return c.body(null, 204);
    },
  );

  // A person says a scheduled post is out (the way out of `scheduled` that this server has no publisher for). The
  // installation's own portal's alone: a bridge's portal publishes through its own publisher, and nothing here says a
  // post of its went out.
  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/portal/clients/{client}/items/{itemId}/published",
      tags,
      security,
      summary: "Mark a scheduled post posted: when it went out, and where, when known (assign_work)",
      description:
        "A post approved and scheduled turns `published` here, with its date and (when the team wrote one) its address: this server has no publishing service, so a person says it went out. Only a `scheduled` post takes it. The installation's own portal's alone: a bridge's answers `404 portal.off`.",
      request: {
        params: OrgParams.extend({ client: ClientId, itemId: ItemId }),
        body: body(
          z
            .object({
              at: z.string().max(40).nullable().optional(),
              postUrl: z.string().url().max(2000).nullable().optional(),
            })
            .strict(),
        ),
      },
      responses: { ...noContent, 502: unavailable, ...errors, 404: off },
    }),
    async (c) => {
      const { orgId, client, itemId } = c.req.valid("param");
      const refused = await itsPortal(c, orgId);
      if (refused) return refused;
      const user = c.get("user");
      await requireChangePermission(db, user.id, orgId, "assign_work");
      const input = c.req.valid("json");
      const out = await guarded(c, (portal) => portal.markPublished(client, itemId, input, user.id));
      if (!out.ok) return out.response;
      await recordAudit(db, {
        orgId,
        actor: { type: "person", id: user.id },
        action: "portal.published",
        target: { type: "portal_post", id: `${client}/${itemId}` },
        details: { ...(input.postUrl ? { postUrl: input.postUrl } : {}) },
      });
      if (adapters.approvalPortal) {
        await syncPortalTaskForItem({ db, pubsub: adapters.pubsub, log: deps.log }, adapters.approvalPortal, orgId, {
          client,
          itemId,
        });
      }
      return c.body(null, 204);
    },
  );

  return app;
}
