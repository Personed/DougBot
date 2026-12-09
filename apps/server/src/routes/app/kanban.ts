import { ValidationError } from "@dougbot/engine/errors";
import {
  addCardComment,
  createBoard,
  createCard,
  createList,
  deleteBoard,
  deleteCard,
  deleteCardComment,
  deleteList,
  exportBoardCsv,
  getBoard,
  getCard,
  importBoardCsv,
  KANBAN_BOARD_KINDS,
  KANBAN_COLORS,
  KANBAN_FIELD_TYPES,
  KANBAN_LIMITS,
  KANBAN_LINK_KINDS,
  KANBAN_STAGE_KINDS,
  type KanbanDeps,
  listBoards,
  listCardActivity,
  searchBoardCards,
  updateBoard,
  updateCard,
  updateList,
} from "@dougbot/engine/kanban";
import { KANBAN_AUDIENCE_MAX, KANBAN_AUDIENCE_MODES, type KanbanActor } from "@dougbot/engine/kanban-access";
import { createRoute, z } from "@hono/zod-openapi";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

/**
 * Boards & Flexible CRM (Quadros, docs/adr/doug-0050-boards.md, docs/adr/doug-0088-flexible-crm-boards.md).
 */
const tags = ["Boards"];

const id = (name: string) => z.uuid().openapi({ param: { name, in: "path" } });
const BoardParams = OrgParams.extend({ boardId: id("boardId") });
const ListParams = OrgParams.extend({ listId: id("listId") });
const CardParams = OrgParams.extend({ cardId: id("cardId") });
const CommentParams = CardParams.extend({
  commentId: z
    .string()
    .regex(/^[\w-]{1,64}$/)
    .openapi({ param: { name: "commentId", in: "path" } }),
});

const Author = z.object({ type: z.enum(["person", "agent"]), id: z.string() });
const Label = z.object({ id: z.string(), name: z.string(), color: z.string() });
const CheckItem = z.object({ id: z.string(), text: z.string(), done: z.boolean() });
const Comment = z.object({ id: z.string(), by: Author, text: z.string(), at: z.number() });
const FieldOption = z.object({ id: z.string(), label: z.string(), color: z.string().optional() });
const FieldDef = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(KANBAN_FIELD_TYPES),
  options: z.array(FieldOption).optional(),
  currency: z.string().optional(),
  required: z.boolean().optional(),
  showOnCard: z.boolean().optional(),
});
const ViewDef = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["board", "table", "calendar"]),
  filters: z.record(z.string(), z.unknown()).optional(),
  sort: z.object({ field: z.string(), dir: z.enum(["asc", "desc"]) }).optional(),
  columns: z.array(z.string()).optional(),
});
const Audience = z.object({
  mode: z.enum(KANBAN_AUDIENCE_MODES),
  userIds: z.array(z.string()),
  roleIds: z.array(z.string()),
});
const CardLink = z.object({
  kind: z.enum(KANBAN_LINK_KINDS),
  id: z.string(),
  label: z.string().optional(),
});
const CardValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]);
const CardContactSummary = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  companyId: z.string().nullable(),
  companyName: z.string().nullable(),
});
const CardCompanySummary = z.object({
  id: z.string(),
  name: z.string(),
  domain: z.string().nullable(),
});

const Card = z
  .object({
    id: z.string(),
    boardId: z.string(),
    listId: z.string(),
    title: z.string(),
    description: z.string(),
    position: z.number().int(),
    due: z.string().nullable().openapi({ description: "YYYY-MM-DD" }),
    labels: z.array(z.string()).openapi({ description: "Ids of the board's labels." }),
    members: z.array(Author),
    checklist: z.array(CheckItem),
    comments: z.array(Comment),
    done: z.boolean(),
    values: z.record(z.string(), CardValue),
    stageEnteredAt: z.string(),
    archivedAt: z.string().nullable(),
    contactId: z.string().nullable(),
    companyId: z.string().nullable(),
    links: z.array(CardLink),
    contact: CardContactSummary.nullable().optional(),
    company: CardCompanySummary.nullable().optional(),
    createdBy: Author,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("KanbanCard");

const List = z
  .object({
    id: z.string(),
    name: z.string(),
    position: z.number().int(),
    stageKind: z.enum(KANBAN_STAGE_KINDS).nullable(),
    wipLimit: z.number().int().nullable(),
    staleAfterHours: z.number().int().nullable(),
    cards: z.array(Card),
  })
  .openapi("KanbanList");

const FieldMetric = z.object({ sum: z.number(), avg: z.number().nullable(), count: z.number().int() });
const ListAggregation = z.object({
  listId: z.string(),
  count: z.number().int(),
  doneCount: z.number().int(),
  staleCount: z.number().int(),
  wipExceeded: z.boolean(),
  fields: z.record(z.string(), FieldMetric),
});
const StageKindTotal = z.object({ count: z.number().int(), fields: z.record(z.string(), z.number()) });
const FieldAggregation = z.object({
  fieldId: z.string(),
  fieldName: z.string(),
  type: z.enum(["currency", "number"]),
  currency: z.string().optional(),
  sum: z.number(),
  avg: z.number().nullable(),
  count: z.number().int(),
});
const BoardAggregations = z.object({
  totalCards: z.number().int(),
  archivedCount: z.number().int(),
  staleCount: z.number().int(),
  byList: z.record(z.string(), ListAggregation),
  byStageKind: z.object({ open: StageKindTotal, won: StageKindTotal, lost: StageKindTotal }),
  fields: z.array(FieldAggregation),
});

const Board = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    kind: z.enum(KANBAN_BOARD_KINDS),
    labels: z.array(Label),
    fields: z.array(FieldDef),
    views: z.array(ViewDef),
    audience: Audience,
    canManageAccess: z.boolean(),
    aggregations: BoardAggregations,
    lists: z.array(List),
    createdBy: Author,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("KanbanBoard");

const BoardSummary = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    kind: z.enum(KANBAN_BOARD_KINDS),
    fields: z.array(FieldDef),
    views: z.array(ViewDef),
    audience: Audience,
    canManageAccess: z.boolean(),
    lists: z.number().int(),
    cards: z.number().int(),
    done: z.number().int(),
    createdBy: Author,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("KanbanBoardSummary");

const CardActivity = z
  .object({
    id: z.string(),
    boardId: z.string(),
    cardId: z.string(),
    actorType: z.enum(["person", "agent", "system"]),
    actorId: z.string(),
    kind: z.string(),
    diff: z.record(z.string(), z.unknown()),
    createdAt: z.string(),
  })
  .openapi("KanbanCardActivity");

const name = z.string().min(1).max(400);
const LabelInput = z.object({
  id: z.string().max(64).optional(),
  name: z.string().max(200),
  color: z.enum(KANBAN_COLORS),
});
const FieldInput = z.object({
  id: z.string().max(64).optional(),
  name: z.string().min(1).max(160),
  type: z.enum(KANBAN_FIELD_TYPES),
  options: z
    .array(
      z.object({ id: z.string().max(64).optional(), label: z.string().min(1).max(160), color: z.string().optional() }),
    )
    .max(KANBAN_LIMITS.fieldOptions)
    .optional(),
  currency: z.string().max(8).optional(),
  required: z.boolean().optional(),
  showOnCard: z.boolean().optional(),
});
const ViewInput = z.object({
  id: z.string().max(64),
  name: z.string().min(1).max(160),
  kind: z.enum(["board", "table", "calendar"]),
  filters: z.record(z.string(), z.unknown()).optional(),
  sort: z.object({ field: z.string(), dir: z.enum(["asc", "desc"]) }).optional(),
  columns: z.array(z.string()).max(50).optional(),
});
const AudienceInput = z.object({
  mode: z.enum(KANBAN_AUDIENCE_MODES),
  userIds: z.array(z.string().max(120)).max(KANBAN_AUDIENCE_MAX).optional(),
  roleIds: z.array(z.uuid()).max(KANBAN_AUDIENCE_MAX).optional(),
});
const ListInput = z.union([
  name,
  z.object({
    name,
    stageKind: z.enum(KANBAN_STAGE_KINDS).nullable().optional(),
    wipLimit: z.number().int().min(1).max(1000).nullable().optional(),
    staleAfterHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 365)
      .nullable()
      .optional(),
  }),
]);
const CardPatch = z.object({
  title: z.string().min(1).max(2000).optional(),
  description: z
    .string()
    .max(KANBAN_LIMITS.description * 2)
    .optional(),
  due: z.string().max(10).nullable().optional(),
  labels: z.array(z.string().max(64)).max(KANBAN_LIMITS.labels).optional(),
  members: z
    .array(z.object({ type: z.enum(["person", "agent"]), id: z.string().max(64) }))
    .max(KANBAN_LIMITS.members)
    .optional(),
  checklist: z
    .array(z.object({ id: z.string().max(64).optional(), text: z.string().max(2000), done: z.boolean().optional() }))
    .max(KANBAN_LIMITS.checklist)
    .optional(),
  done: z.boolean().optional(),
  listId: z.uuid().optional(),
  position: z.number().int().min(0).optional(),
  values: z.record(z.string(), z.unknown()).optional(),
  contactId: z.uuid().nullable().optional(),
  companyId: z.uuid().nullable().optional(),
  links: z
    .array(
      z.object({
        kind: z.enum(KANBAN_LINK_KINDS),
        id: z.string().min(1).max(2048),
        label: z.string().max(200).optional(),
      }),
    )
    .max(KANBAN_LIMITS.links)
    .optional(),
  archived: z.boolean().optional(),
});

const boolQuery = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();

export function kanbanRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const { db } = deps;
  const kd: KanbanDeps = { db, pubsub: deps.adapters.pubsub };
  const me = (userId: string): KanbanActor => ({ type: "person", userId });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/kanban",
      tags,
      security,
      summary: "The workspace's visible boards, the last changed first",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ boards: z.array(BoardSummary) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json({ boards: await listBoards(db, me(c.get("user").id), orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/kanban",
      tags,
      security,
      summary: "Make a board or CRM pipeline, with the lists and fields it starts with",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name,
            description: z
              .string()
              .max(KANBAN_LIMITS.description * 2)
              .optional(),
            kind: z.enum(KANBAN_BOARD_KINDS).optional(),
            lists: z.array(ListInput).max(KANBAN_LIMITS.lists).optional(),
            labels: z.array(LabelInput).max(KANBAN_LIMITS.labels).optional(),
            fields: z.array(FieldInput).max(KANBAN_LIMITS.fields).optional(),
            views: z.array(ViewInput).max(KANBAN_LIMITS.views).optional(),
            audience: AudienceInput.optional(),
          }),
        ),
      },
      responses: { 201: json(Board, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createBoard(kd, me(c.get("user").id), orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/kanban/{boardId}",
      tags,
      security,
      summary: "A board with its lists, custom fields, aggregations and cards",
      request: {
        params: BoardParams,
        query: z.object({ includeArchived: boolQuery }),
      },
      responses: { 200: json(Board), ...errors },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      return c.json(await getBoard(db, me(c.get("user").id), orgId, boardId, c.req.valid("query")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/kanban/{boardId}",
      tags,
      security,
      summary: "Update board metadata, labels, custom fields, saved views, or access audience",
      request: {
        params: BoardParams,
        body: body(
          z.object({
            name: name.optional(),
            description: z
              .string()
              .max(KANBAN_LIMITS.description * 2)
              .optional(),
            kind: z.enum(KANBAN_BOARD_KINDS).optional(),
            labels: z.array(LabelInput).max(KANBAN_LIMITS.labels).optional(),
            fields: z.array(FieldInput).max(KANBAN_LIMITS.fields).optional(),
            views: z.array(ViewInput).max(KANBAN_LIMITS.views).optional(),
            audience: AudienceInput.optional(),
          }),
        ),
      },
      responses: { 200: json(Board), ...errors },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      return c.json(await updateBoard(kd, me(c.get("user").id), orgId, boardId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/kanban/{boardId}",
      tags,
      security,
      summary: "Delete a board with its lists and cards",
      request: { params: BoardParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      await deleteBoard(kd, me(c.get("user").id), orgId, boardId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/kanban/{boardId}/cards",
      tags,
      security,
      summary: "Search, filter, and sort cards on a board with pagination",
      request: {
        params: BoardParams,
        query: z.object({
          q: z.string().max(200).optional(),
          listId: z.uuid().optional(),
          label: z.string().max(64).optional(),
          memberId: z.string().max(120).optional(),
          done: boolQuery,
          archived: boolQuery,
          staleOnly: boolQuery,
          contactId: z.uuid().optional(),
          companyId: z.uuid().optional(),
          fieldFilters: z.string().max(4000).optional(),
          sortBy: z.string().max(80).optional(),
          sortDir: z.enum(["asc", "desc"]).optional(),
          limit: z.coerce.number().int().min(1).max(200).optional(),
          offset: z.coerce.number().int().min(0).optional(),
        }),
      },
      responses: {
        200: json(z.object({ cards: z.array(Card), total: z.number().int(), hasMore: z.boolean() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      const raw = c.req.valid("query");
      let parsedFilters: Record<string, string> | undefined;
      if (raw.fieldFilters) {
        try {
          const obj = JSON.parse(raw.fieldFilters);
          if (obj && typeof obj === "object" && !Array.isArray(obj)) {
            parsedFilters = Object.fromEntries(
              Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, String(v ?? "")]),
            );
          }
        } catch {
          throw new ValidationError("fieldFilters must be JSON object", "kanban.field_filters");
        }
      }
      return c.json(
        await searchBoardCards(db, me(c.get("user").id), orgId, boardId, {
          ...raw,
          fieldFilters: parsedFilters,
        }),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/kanban/{boardId}/export.csv",
      tags,
      security,
      summary: "Export board cards to CSV",
      request: {
        params: BoardParams,
        query: z.object({ includeArchived: boolQuery }),
      },
      responses: {
        200: {
          description: "CSV export",
          content: { "text/csv": { schema: z.string() } },
        },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      const { filename, csv } = await exportBoardCsv(db, me(c.get("user").id), orgId, boardId, c.req.valid("query"));
      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header("Content-Disposition", `attachment; filename="${filename}"`);
      return c.body(csv, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/kanban/{boardId}/import-csv",
      tags,
      security,
      summary: "Import cards from CSV into a board",
      request: {
        params: BoardParams,
        body: body(
          z.object({
            csv: z.string().min(1).max(2_000_000),
            listId: z.uuid().optional(),
            mapping: z.record(z.string(), z.string()).optional(),
          }),
        ),
      },
      responses: {
        200: json(
          z.object({
            created: z.number().int(),
            errors: z.array(z.object({ row: z.number().int(), message: z.string() })),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      return c.json(await importBoardCsv(kd, me(c.get("user").id), orgId, boardId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/kanban/{boardId}/lists",
      tags,
      security,
      summary: "Add a list or funnel stage (at the end, or at `position`)",
      request: {
        params: BoardParams,
        body: body(
          z.object({
            name,
            position: z.number().int().min(0).optional(),
            stageKind: z.enum(KANBAN_STAGE_KINDS).nullable().optional(),
            wipLimit: z.number().int().min(1).max(1000).nullable().optional(),
            staleAfterHours: z
              .number()
              .int()
              .min(1)
              .max(24 * 365)
              .nullable()
              .optional(),
          }),
        ),
      },
      responses: { 201: json(List, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      return c.json(await createList(kd, me(c.get("user").id), orgId, boardId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/kanban-lists/{listId}",
      tags,
      security,
      summary: "Rename, reorder, or configure stage settings of a list",
      request: {
        params: ListParams,
        body: body(
          z.object({
            name: name.optional(),
            position: z.number().int().min(0).optional(),
            stageKind: z.enum(KANBAN_STAGE_KINDS).nullable().optional(),
            wipLimit: z.number().int().min(1).max(1000).nullable().optional(),
            staleAfterHours: z
              .number()
              .int()
              .min(1)
              .max(24 * 365)
              .nullable()
              .optional(),
          }),
        ),
      },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, listId } = c.req.valid("param");
      await updateList(kd, me(c.get("user").id), orgId, listId, c.req.valid("json"));
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/kanban-lists/{listId}",
      tags,
      security,
      summary: "Delete a list with its cards",
      request: { params: ListParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, listId } = c.req.valid("param");
      await deleteList(kd, me(c.get("user").id), orgId, listId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/kanban/{boardId}/cards",
      tags,
      security,
      summary: "Add a card to one of the board's lists",
      request: {
        params: BoardParams,
        body: body(CardPatch.extend({ title: z.string().min(1).max(2000), listId: z.uuid() })),
      },
      responses: { 201: json(Card, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId, boardId } = c.req.valid("param");
      return c.json(await createCard(kd, me(c.get("user").id), orgId, boardId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/kanban-cards/{cardId}",
      tags,
      security,
      summary: "A card",
      request: { params: CardParams },
      responses: { 200: json(Card), ...errors },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      return c.json(await getCard(db, me(c.get("user").id), orgId, cardId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/kanban-cards/{cardId}/activity",
      tags,
      security,
      summary: "Immutable activity timeline for a card",
      request: {
        params: CardParams,
        query: z.object({
          limit: z.coerce.number().int().min(1).max(200).optional(),
          offset: z.coerce.number().int().min(0).optional(),
        }),
      },
      responses: {
        200: json(z.object({ items: z.array(CardActivity), total: z.number().int() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      return c.json(await listCardActivity(db, me(c.get("user").id), orgId, cardId, c.req.valid("query")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/kanban-cards/{cardId}",
      tags,
      security,
      summary: "Change a card, archive/restore it, or move it (`listId`, `position`)",
      request: { params: CardParams, body: body(CardPatch) },
      responses: { 200: json(Card), ...errors },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      return c.json(await updateCard(kd, me(c.get("user").id), orgId, cardId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/kanban-cards/{cardId}",
      tags,
      security,
      summary: "Delete a card",
      request: { params: CardParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      await deleteCard(kd, me(c.get("user").id), orgId, cardId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/kanban-cards/{cardId}/comments",
      tags,
      security,
      summary: "Comment on a card",
      request: {
        params: CardParams,
        body: body(
          z.object({
            text: z
              .string()
              .min(1)
              .max(KANBAN_LIMITS.comment * 2),
          }),
        ),
      },
      responses: { 201: json(Card, "Created"), ...errors },
    }),
    async (c) => {
      const { orgId, cardId } = c.req.valid("param");
      return c.json(await addCardComment(kd, me(c.get("user").id), orgId, cardId, c.req.valid("json").text), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/kanban-cards/{cardId}/comments/{commentId}",
      tags,
      security,
      summary: "Take back one of my comments",
      request: { params: CommentParams },
      responses: { 200: json(Card), ...errors },
    }),
    async (c) => {
      const { orgId, cardId, commentId } = c.req.valid("param");
      return c.json(await deleteCardComment(kd, me(c.get("user").id), orgId, cardId, commentId), 200);
    },
  );

  return app;
}
