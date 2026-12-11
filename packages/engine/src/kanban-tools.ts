import { runPerson } from "./authority";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import {
  addCardComment,
  type BoardFieldInput,
  type CardInput,
  type CreateBoardListInput,
  createBoard,
  createCard,
  createList,
  getBoard,
  getCard,
  KANBAN_BOARD_KINDS,
  KANBAN_COLORS,
  KANBAN_FIELD_TYPES,
  KANBAN_LINK_KINDS,
  KANBAN_STAGE_KINDS,
  type KanbanActor,
  type KanbanBoardView,
  type KanbanCardView,
  type KanbanDeps,
  listBoards,
  listCardActivity,
  searchBoardCards,
  updateBoard,
  updateCard,
  updateList,
} from "./kanban";
import { stepOutcomeOf } from "./step-outcome";
import type { ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { untrustedBlock } from "./untrusted";

/**
 * The agents' hands on boards & flexible CRM boards (Quadros, docs/adr/doug-0050-boards.md,
 * docs/adr/doug-0088-flexible-crm-boards.md). Built in like dashboard tools (`KANBAN_TOOLS`,
 * group `kanban` in `tools/directory.ts`). Enforces per-board ACL via `runPerson`. Nothing
 * here hard-deletes boards, lists, or cards — agents archive/restore cards only.
 */

const str = (v: unknown) => (typeof v === "string" ? v : "");
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const refusal = (content: string): ToolOutput => ({ content, isError: true });
const explained = (error: unknown) =>
  error instanceof ValidationError || error instanceof ForbiddenError || error instanceof NotFoundError;
const guard = async (run: () => Promise<ToolOutput>): Promise<ToolOutput> => {
  try {
    return await run();
  } catch (error) {
    if (explained(error)) return refusal(`Not done: ${(error as Error).message}`);
    throw error;
  }
};

async function actorFor(ctx: {
  db: KanbanDeps["db"];
  orgId: string;
  agentId: string;
  runId?: string;
}): Promise<KanbanActor> {
  const onBehalfOfUserId = ctx.runId ? await runPerson(ctx.db, ctx.orgId, ctx.runId).catch(() => null) : null;
  return { type: "agent", agentId: ctx.agentId, onBehalfOfUserId };
}

function parseFieldInputs(rawFields: unknown): BoardFieldInput[] | undefined {
  if (!Array.isArray(rawFields)) return undefined;
  const out: BoardFieldInput[] = [];
  for (const item of rawFields) {
    if (!item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    const name = str(f.name);
    const type = str(f.type);
    if (!name || !(KANBAN_FIELD_TYPES as readonly string[]).includes(type)) continue;
    out.push({
      ...(typeof f.id === "string" && { id: f.id }),
      name,
      type: type as BoardFieldInput["type"],
      ...(typeof f.currency === "string" && { currency: f.currency }),
      ...(typeof f.required === "boolean" && { required: f.required }),
      ...(typeof f.showOnCard === "boolean" && { showOnCard: f.showOnCard }),
      ...(Array.isArray(f.options) && {
        options: f.options.flatMap((o) =>
          o && typeof o === "object" && typeof (o as Record<string, unknown>).label === "string"
            ? [
                {
                  ...(typeof (o as Record<string, unknown>).id === "string" && {
                    id: str((o as Record<string, unknown>).id),
                  }),
                  label: str((o as Record<string, unknown>).label),
                  ...(typeof (o as Record<string, unknown>).color === "string" && {
                    color: str((o as Record<string, unknown>).color),
                  }),
                },
              ]
            : [],
        ),
      }),
    });
  }
  return out;
}

function formatCardSummaryLine(
  card: KanbanCardView,
  labels: Map<string, string>,
  fieldNames?: Map<string, string>,
): string {
  const bits = [
    card.done ? "done" : "",
    card.due ? `due ${card.due}` : "",
    card.labels.length ? `labels: ${card.labels.map((id) => labels.get(id) ?? id).join(", ")}` : "",
    card.checklist.length ? `checklist ${card.checklist.filter((i) => i.done).length}/${card.checklist.length}` : "",
    card.comments.length ? `${card.comments.length} comments` : "",
    card.archivedAt ? "archived" : "",
  ].filter(Boolean);
  const lines = [`- ${card.title} (card id ${card.id})${bits.length ? ` [${bits.join("; ")}]` : ""}`];
  if (card.description) lines.push(`  ${card.description.replace(/\s+/g, " ").slice(0, 300)}`);
  const externalBits: string[] = [];
  if (card.contact) externalBits.push(`contact: ${card.contact.name} (id ${card.contact.id})`);
  if (card.company) externalBits.push(`company: ${card.company.name} (id ${card.company.id})`);
  if (card.links.length) {
    externalBits.push(
      `links: ${card.links.map((l) => `${l.kind}:${l.id}${l.label ? ` (${l.label})` : ""}`).join(", ")}`,
    );
  }
  const valueEntries = Object.entries(card.values ?? {});
  if (valueEntries.length > 0) {
    externalBits.push(
      `values: ${valueEntries.map(([k, v]) => `${fieldNames?.get(k) ?? k}=${JSON.stringify(v)}`).join(", ")}`,
    );
  }
  if (externalBits.length > 0) {
    lines.push(`  ${untrustedBlock("crm", externalBits.join(" | "), 1200)}`);
  }
  return lines.join("\n");
}

/** A board as the agent reads it: lists in order, each card with its id and what is set on it. */
export function boardText(board: KanbanBoardView): string {
  const labels = new Map(board.labels.map((l) => [l.id, l.name]));
  const fieldNames = new Map(board.fields.map((f) => [f.id, f.name]));
  const lines = [
    `Board "${board.name}" (id ${board.id}, kind=${board.kind})${board.description ? `: ${board.description}` : ""}`,
  ];
  if (board.labels.length) lines.push(`Labels: ${board.labels.map((l) => `${l.name} (id ${l.id})`).join(", ")}`);
  if (board.fields.length) {
    lines.push(
      `Fields: ${board.fields
        .map(
          (f) =>
            `${f.name} (id ${f.id}, type ${f.type}${f.options?.length ? `, options: ${f.options.map((o) => `${o.label}=${o.id}`).join("/")}` : ""})`,
        )
        .join("; ")}`,
    );
  }
  for (const list of board.lists) {
    const meta = [
      list.stageKind ? `stage=${list.stageKind}` : "",
      list.wipLimit ? `wip=${list.wipLimit}` : "",
      list.staleAfterHours ? `stale>${list.staleAfterHours}h` : "",
    ]
      .filter(Boolean)
      .join(", ");
    lines.push("", `## ${list.name} (list id ${list.id}, ${list.cards.length} cards${meta ? `, ${meta}` : ""})`);
    for (const c of list.cards) {
      lines.push(formatCardSummaryLine(c, labels, fieldNames));
    }
  }
  if (!board.lists.length) lines.push("", "No lists yet.");
  return lines.join("\n");
}

function parseMembers(raw: unknown) {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((m) =>
    m &&
    typeof m === "object" &&
    ((m as Record<string, unknown>).type === "person" || (m as Record<string, unknown>).type === "agent") &&
    typeof (m as Record<string, unknown>).id === "string"
      ? [
          {
            type: (m as Record<string, unknown>).type as "person" | "agent",
            id: str((m as Record<string, unknown>).id),
          },
        ]
      : [],
  );
}

function parseLinks(raw: unknown) {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((l) => {
    if (!l || typeof l !== "object") return [];
    const obj = l as Record<string, unknown>;
    const kind = str(obj.kind);
    const id = str(obj.id);
    if (!(KANBAN_LINK_KINDS as readonly string[]).includes(kind) || !id) return [];
    return [
      {
        kind: kind as (typeof KANBAN_LINK_KINDS)[number],
        id,
        ...(typeof obj.label === "string" && obj.label ? { label: obj.label } : {}),
      },
    ];
  });
}

export function createKanbanToolSource(deps: Omit<KanbanDeps, "db">): ToolSource {
  const listBoardsTool: ToolDefinition = {
    name: "list_boards",
    description:
      "List the boards visible to this run in this workspace, with id, name, kind, list count and card count.",
    scope: "",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    describe: () => ({ title: "Check boards" }),
    execute: (_input, ctx) =>
      guard(async () => {
        const actor = await actorFor(ctx);
        const boards = await listBoards(ctx.db, actor, ctx.orgId);
        if (!boards.length) return { content: "No boards yet." };
        return {
          content: boards
            .map((b) => `- ${b.name} (id ${b.id}, kind=${b.kind}) — ${b.lists} lists, ${b.cards} cards, ${b.done} done`)
            .join("\n"),
        };
      }),
  };

  const readBoard: ToolDefinition = {
    name: "read_board",
    description:
      "Read one board with all its lists, custom field definitions, cards and their ids. Call before changing a board.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["board_id"],
      properties: { board_id: { type: "string" } },
      additionalProperties: false,
    },
    describe: () => ({ title: "Read a board" }),
    execute: (input, ctx) =>
      guard(async () => ({
        content: boardText(await getBoard(ctx.db, await actorFor(ctx), ctx.orgId, str(input.board_id))),
      })),
  };

  const getBoardCard: ToolDefinition = {
    name: "get_board_card",
    description:
      "Read the full details of a single card without truncation: complete description, checklist, comments, custom values, linked contact/company, external links, and recent activity.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["card_id"],
      properties: { card_id: { type: "string" } },
      additionalProperties: false,
    },
    describe: () => ({ title: "Read full card details" }),
    execute: (input, ctx) =>
      guard(async () => {
        const cardId = str(input.card_id).trim();
        const actor = await actorFor(ctx);
        let card: Awaited<ReturnType<typeof getCard>>;
        try {
          card = await getCard(ctx.db, actor, ctx.orgId, cardId);
        } catch (error) {
          if (/^(c|up)-[a-z0-9_-]+$/i.test(cardId)) {
            return {
              content: `Card ${cardId} is a card or post of Gestão de projetos, not a Kanban board card. Read it in full (with all attachments) using portal_board(card="${cardId}") or portal_work(card="${cardId}").`,
              isError: true,
            };
          }
          throw error;
        }
        const [board, activity] = await Promise.all([
          getBoard(ctx.db, actor, ctx.orgId, card.boardId, { includeArchived: Boolean(card.archivedAt) }),
          listCardActivity(ctx.db, actor, ctx.orgId, card.id, { limit: 25 }),
        ]);
        const list = board.lists.find((l) => l.id === card.listId);
        const labelMap = new Map(board.labels.map((l) => [l.id, l.name]));
        const fieldMap = new Map(board.fields.map((f) => [f.id, f.name]));

        const header = [
          `Card "${card.title}" (id ${card.id}) on board "${board.name}" (${board.id}), list "${list?.name ?? card.listId}"`,
          `Done: ${card.done} | Due: ${card.due ?? "none"} | Stage entered: ${card.stageEnteredAt} | Archived: ${card.archivedAt ?? "no"}`,
          `Labels: ${card.labels.map((id) => labelMap.get(id) ?? id).join(", ") || "none"}`,
          `Members: ${card.members.map((m) => `${m.type}:${m.id}`).join(", ") || "none"}`,
        ];

        const untrustedSections: string[] = [];
        if (card.description) untrustedSections.push(`Description:\n${card.description}`);
        if (card.contact) {
          untrustedSections.push(
            `Contact: ${card.contact.name} (id ${card.contact.id}, email=${card.contact.email ?? ""}, phone=${card.contact.phone ?? ""}, company=${card.contact.companyName ?? ""})`,
          );
        }
        if (card.company) {
          untrustedSections.push(
            `Company: ${card.company.name} (id ${card.company.id}, domain=${card.company.domain ?? ""})`,
          );
        }
        if (Object.keys(card.values).length > 0) {
          const vals = Object.entries(card.values)
            .map(([k, v]) => `- ${fieldMap.get(k) ?? k} (${k}): ${JSON.stringify(v)}`)
            .join("\n");
          untrustedSections.push(`Custom values:\n${vals}`);
        }
        if (card.links.length > 0) {
          untrustedSections.push(
            `Links:\n${card.links.map((l) => `- [${l.kind}] ${l.id}${l.label ? ` (${l.label})` : ""}`).join("\n")}`,
          );
        }
        if (card.checklist.length > 0) {
          untrustedSections.push(
            `Checklist:\n${card.checklist.map((i) => `- [${i.done ? "x" : " "}] ${i.text} (id ${i.id})`).join("\n")}`,
          );
        }
        if (card.comments.length > 0) {
          untrustedSections.push(
            `Comments:\n${card.comments.map((c) => `- (${c.by.type}:${c.by.id} @ ${new Date(c.at).toISOString()}) ${c.text}`).join("\n")}`,
          );
        }
        const safeExternal =
          untrustedSections.length > 0 ? `\n${untrustedBlock("crm", untrustedSections.join("\n\n"), 8000)}` : "";
        const actText =
          activity.items.length > 0
            ? `\n\nRecent activity:\n${activity.items
                .map((a) => `- ${a.createdAt} ${a.kind} by ${a.actorType}:${a.actorId} ${JSON.stringify(a.diff)}`)
                .join("\n")}`
            : "";

        return {
          content: `${header.join("\n")}${safeExternal}${actText}`,
          data: { cardId: card.id, boardId: card.boardId },
        };
      }),
  };

  const searchCardsTool: ToolDefinition = {
    name: "search_board_cards",
    description:
      "Search, filter, and sort cards on a board (including CRM fields, stale deals, contact or company links).",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["board_id"],
      properties: {
        board_id: { type: "string" },
        q: { type: "string" },
        list_id: { type: "string" },
        label: { type: "string" },
        member_id: { type: "string" },
        done: { type: "boolean" },
        archived: { type: "boolean" },
        stale_only: { type: "boolean" },
        contact_id: { type: "string" },
        company_id: { type: "string" },
        sort_by: {
          type: "string",
          description: "position, title, due, updatedAt, createdAt, stageEnteredAt, or field:<id>",
        },
        sort_dir: { type: "string", enum: ["asc", "desc"] },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.q ? `Search board for ${str(input.q)}` : "Search board cards" }),
    execute: (input, ctx) =>
      guard(async () => {
        const actor = await actorFor(ctx);
        const boardId = str(input.board_id);
        const board = await getBoard(ctx.db, actor, ctx.orgId, boardId);
        const res = await searchBoardCards(ctx.db, actor, ctx.orgId, boardId, {
          ...(typeof input.q === "string" && { q: input.q }),
          ...(typeof input.list_id === "string" && { listId: input.list_id }),
          ...(typeof input.label === "string" && { label: input.label }),
          ...(typeof input.member_id === "string" && { memberId: input.member_id }),
          ...(typeof input.done === "boolean" && { done: input.done }),
          ...(typeof input.archived === "boolean" && { archived: input.archived }),
          ...(typeof input.stale_only === "boolean" && { staleOnly: input.stale_only }),
          ...(typeof input.contact_id === "string" && { contactId: input.contact_id }),
          ...(typeof input.company_id === "string" && { companyId: input.company_id }),
          ...(typeof input.sort_by === "string" && { sortBy: input.sort_by }),
          ...(input.sort_dir === "asc" || input.sort_dir === "desc" ? { sortDir: input.sort_dir } : {}),
          ...(typeof input.limit === "number" && { limit: input.limit }),
          ...(typeof input.offset === "number" && { offset: input.offset }),
        });
        const labelMap = new Map(board.labels.map((l) => [l.id, l.name]));
        const fieldMap = new Map(board.fields.map((f) => [f.id, f.name]));
        const body = res.cards.length
          ? res.cards.map((c) => formatCardSummaryLine(c, labelMap, fieldMap)).join("\n")
          : "No matching cards found.";
        return {
          content: `Found ${res.total} matching cards (showing ${res.cards.length}):\n${body}`,
          data: { total: res.total, hasMore: res.hasMore, outcome: stepOutcomeOf("results_found", res.cards.length) },
        };
      }),
  };

  const createBoardTool: ToolDefinition = {
    name: "create_board",
    description:
      "Make a board or CRM pipeline with its lists in order and optional typed custom fields. Write names in the language the people here use. Add cards after with save_board_card.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        kind: { type: "string", enum: [...KANBAN_BOARD_KINDS] },
        lists: {
          type: "array",
          items: {
            type: ["string", "object"],
            properties: {
              name: { type: "string" },
              stage_kind: { type: "string", enum: [...KANBAN_STAGE_KINDS] },
              wip_limit: { type: "integer", minimum: 1 },
              stale_after_hours: { type: "integer", minimum: 1 },
            },
            additionalProperties: false,
          },
        },
        labels: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "color"],
            properties: {
              name: { type: "string" },
              color: { type: "string", enum: [...KANBAN_COLORS] },
            },
            additionalProperties: false,
          },
        },
        fields: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "type"],
            properties: {
              name: { type: "string" },
              type: { type: "string", enum: [...KANBAN_FIELD_TYPES] },
              currency: { type: "string" },
              required: { type: "boolean" },
              showOnCard: { type: "boolean" },
              options: {
                type: "array",
                items: {
                  type: "object",
                  required: ["label"],
                  properties: { label: { type: "string" }, color: { type: "string" } },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Create the board ${str(input.name)}` }),
    execute: (input, ctx) =>
      guard(async () => {
        const actor = await actorFor(ctx);
        const lists = Array.isArray(input.lists)
          ? input.lists.flatMap<CreateBoardListInput>((item) => {
              if (typeof item === "string") return [item];
              if (item && typeof item === "object" && typeof (item as Record<string, unknown>).name === "string") {
                const o = item as Record<string, unknown>;
                return [
                  {
                    name: str(o.name),
                    ...(typeof o.stage_kind === "string" && {
                      stageKind: o.stage_kind as (typeof KANBAN_STAGE_KINDS)[number],
                    }),
                    ...(typeof o.wip_limit === "number" && { wipLimit: o.wip_limit }),
                    ...(typeof o.stale_after_hours === "number" && { staleAfterHours: o.stale_after_hours }),
                  },
                ];
              }
              return [];
            })
          : undefined;
        const labels = Array.isArray(input.labels)
          ? input.labels.flatMap((l) =>
              l && typeof l === "object"
                ? [{ name: str((l as Record<string, unknown>).name), color: str((l as Record<string, unknown>).color) }]
                : [],
            )
          : undefined;
        const fields = parseFieldInputs(input.fields);
        const board = await createBoard(withDb(deps, ctx), actor, ctx.orgId, {
          name: str(input.name),
          description: str(input.description),
          ...(typeof input.kind === "string" && { kind: input.kind as (typeof KANBAN_BOARD_KINDS)[number] }),
          lists,
          labels,
          ...(fields && { fields }),
        });
        return { content: `Created.\n${boardText(board)}`, data: { boardId: board.id } };
      }),
  };

  const updateBoardTool: ToolDefinition = {
    name: "update_board",
    description:
      "Update a board's name, description, kind ('board' | 'crm'), labels, or custom field definitions (board_id required). Privacy audience is managed by people only.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["board_id"],
      properties: {
        board_id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        kind: { type: "string", enum: [...KANBAN_BOARD_KINDS] },
        labels: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "color"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              color: { type: "string", enum: [...KANBAN_COLORS] },
            },
            additionalProperties: false,
          },
        },
        fields: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "type"],
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              type: { type: "string", enum: [...KANBAN_FIELD_TYPES] },
              currency: { type: "string" },
              required: { type: "boolean" },
              showOnCard: { type: "boolean" },
              options: {
                type: "array",
                items: {
                  type: "object",
                  required: ["label"],
                  properties: { id: { type: "string" }, label: { type: "string" }, color: { type: "string" } },
                  additionalProperties: false,
                },
              },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    describe: () => ({ title: "Update a board" }),
    execute: (input, ctx) =>
      guard(async () => {
        const actor = await actorFor(ctx);
        const labels = Array.isArray(input.labels)
          ? input.labels.flatMap((l) =>
              l && typeof l === "object"
                ? [
                    {
                      ...(typeof (l as Record<string, unknown>).id === "string" && {
                        id: str((l as Record<string, unknown>).id),
                      }),
                      name: str((l as Record<string, unknown>).name),
                      color: str((l as Record<string, unknown>).color),
                    },
                  ]
                : [],
            )
          : undefined;
        const fields = parseFieldInputs(input.fields);
        const board = await updateBoard(withDb(deps, ctx), actor, ctx.orgId, str(input.board_id), {
          ...(typeof input.name === "string" && { name: input.name }),
          ...(typeof input.description === "string" && { description: input.description }),
          ...(typeof input.kind === "string" && { kind: input.kind as (typeof KANBAN_BOARD_KINDS)[number] }),
          ...(labels !== undefined && { labels }),
          ...(fields !== undefined && { fields }),
        });
        return { content: `Updated.\n${boardText(board)}`, data: { boardId: board.id } };
      }),
  };

  const addList: ToolDefinition = {
    name: "add_board_list",
    description: "Add a list (or funnel stage) to an existing board.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["board_id", "name"],
      properties: {
        board_id: { type: "string" },
        name: { type: "string" },
        position: { type: "integer", minimum: 0 },
        stage_kind: { type: "string", enum: [...KANBAN_STAGE_KINDS] },
        wip_limit: { type: "integer", minimum: 1 },
        stale_after_hours: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Add the list ${str(input.name)}` }),
    execute: (input, ctx) =>
      guard(async () => {
        const list = await createList(withDb(deps, ctx), await actorFor(ctx), ctx.orgId, str(input.board_id), {
          name: str(input.name),
          position: typeof input.position === "number" ? input.position : undefined,
          ...(typeof input.stage_kind === "string" && {
            stageKind: input.stage_kind as (typeof KANBAN_STAGE_KINDS)[number],
          }),
          ...(typeof input.wip_limit === "number" && { wipLimit: input.wip_limit }),
          ...(typeof input.stale_after_hours === "number" && { staleAfterHours: input.stale_after_hours }),
        });
        return { content: `Added list "${list.name}" (list id ${list.id}).`, data: { listId: list.id } };
      }),
  };

  const updateListTool: ToolDefinition = {
    name: "update_board_list",
    description:
      "Rename, reorder, or configure stage settings (stage_kind, wip_limit, stale_after_hours) of a board list.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["list_id"],
      properties: {
        list_id: { type: "string" },
        name: { type: "string" },
        position: { type: "integer", minimum: 0 },
        stage_kind: { type: ["string", "null"], enum: [...KANBAN_STAGE_KINDS, null] },
        wip_limit: { type: ["integer", "null"], minimum: 1 },
        stale_after_hours: { type: ["integer", "null"], minimum: 1 },
      },
      additionalProperties: false,
    },
    describe: () => ({ title: "Update a board list" }),
    execute: (input, ctx) =>
      guard(async () => {
        await updateList(withDb(deps, ctx), await actorFor(ctx), ctx.orgId, str(input.list_id), {
          ...(typeof input.name === "string" && { name: input.name }),
          ...(typeof input.position === "number" && { position: input.position }),
          ...((input.stage_kind === null || typeof input.stage_kind === "string") && {
            stageKind: input.stage_kind as (typeof KANBAN_STAGE_KINDS)[number] | null,
          }),
          ...((input.wip_limit === null || typeof input.wip_limit === "number") && {
            wipLimit: input.wip_limit as number | null,
          }),
          ...((input.stale_after_hours === null || typeof input.stale_after_hours === "number") && {
            staleAfterHours: input.stale_after_hours as number | null,
          }),
        });
        return { content: `Updated list ${str(input.list_id)}.`, data: { listId: str(input.list_id) } };
      }),
  };

  const saveCard: ToolDefinition = {
    name: "save_board_card",
    description:
      "Add a card to a board's list, or change one (with card_id): title, description, due (YYYY-MM-DD or null), labels, members ([{type:'person'|'agent', id}]), checklist, done, values (custom fields object by field id), contact_id, company_id, links, list_id, position.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        board_id: { type: "string" },
        list_id: { type: "string" },
        card_id: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        due: { type: ["string", "null"] },
        labels: { type: "array", items: { type: "string" } },
        members: {
          type: "array",
          items: {
            type: "object",
            required: ["type", "id"],
            properties: {
              type: { type: "string", enum: ["person", "agent"] },
              id: { type: "string" },
            },
            additionalProperties: false,
          },
        },
        checklist: {
          type: "array",
          items: {
            type: "object",
            required: ["text"],
            properties: { text: { type: "string" }, done: { type: "boolean" } },
            additionalProperties: false,
          },
        },
        done: { type: "boolean" },
        values: { type: "object", additionalProperties: true },
        contact_id: { type: ["string", "null"] },
        company_id: { type: ["string", "null"] },
        links: {
          type: "array",
          items: {
            type: "object",
            required: ["kind", "id"],
            properties: {
              kind: { type: "string", enum: [...KANBAN_LINK_KINDS] },
              id: { type: "string" },
              label: { type: "string" },
            },
            additionalProperties: false,
          },
        },
        position: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.card_id ? "Update a card" : `Add the card ${str(input.title)}` }),
    execute: (input, ctx) =>
      guard(async () => {
        const actor = await actorFor(ctx);
        const members = parseMembers(input.members);
        const links = parseLinks(input.links);
        const values =
          input.values && typeof input.values === "object" && !Array.isArray(input.values)
            ? (input.values as Record<string, unknown>)
            : undefined;
        const patch: CardInput = {
          ...(typeof input.title === "string" && { title: input.title }),
          ...(typeof input.description === "string" && { description: input.description }),
          ...((typeof input.due === "string" || input.due === null) && { due: input.due as string | null }),
          ...(Array.isArray(input.labels) && { labels: strings(input.labels) }),
          ...(members !== undefined && { members }),
          ...(Array.isArray(input.checklist) && {
            checklist: input.checklist.flatMap((i) =>
              i && typeof i === "object"
                ? [
                    {
                      text: str((i as Record<string, unknown>).text),
                      done: (i as Record<string, unknown>).done === true,
                    },
                  ]
                : [],
            ),
          }),
          ...(typeof input.done === "boolean" && { done: input.done }),
          ...(values !== undefined && { values }),
          ...((typeof input.contact_id === "string" || input.contact_id === null) && {
            contactId: input.contact_id as string | null,
          }),
          ...((typeof input.company_id === "string" || input.company_id === null) && {
            companyId: input.company_id as string | null,
          }),
          ...(links !== undefined && { links }),
          ...(typeof input.list_id === "string" && { listId: input.list_id }),
          ...(typeof input.position === "number" && { position: input.position }),
        };
        const kd = withDb(deps, ctx);
        if (str(input.card_id)) {
          const card = await updateCard(kd, actor, ctx.orgId, str(input.card_id), patch);
          const moved = patch.listId !== undefined || patch.position !== undefined;
          return {
            content: `Saved the card "${card.title}" (card id ${card.id}).`,
            data: { cardId: card.id, outcome: stepOutcomeOf(moved ? "cards_moved" : "cards_updated", 1) },
          };
        }
        if (!str(input.board_id) || !patch.listId || !patch.title)
          return refusal("To add a card, send board_id, list_id and title (read_board gives the ids).");
        const card = await createCard(kd, actor, ctx.orgId, str(input.board_id), {
          ...patch,
          title: patch.title,
          listId: patch.listId,
        });
        return {
          content: `Added the card "${card.title}" (card id ${card.id}).`,
          data: { cardId: card.id, outcome: stepOutcomeOf("cards_created", 1) },
        };
      }),
  };

  const archiveCard: ToolDefinition = {
    name: "archive_board_card",
    description: "Archive (or restore with archived=false) a card on a board without deleting its history.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["card_id"],
      properties: {
        card_id: { type: "string" },
        archived: { type: "boolean" },
      },
      additionalProperties: false,
    },
    describe: (input) => ({ title: input.archived === false ? "Restore a card" : "Archive a card" }),
    execute: (input, ctx) =>
      guard(async () => {
        const archived = input.archived !== false;
        const card = await updateCard(withDb(deps, ctx), await actorFor(ctx), ctx.orgId, str(input.card_id), {
          archived,
        });
        return {
          content: `${archived ? "Archived" : "Restored"} card "${card.title}" (card id ${card.id}).`,
          data: { cardId: card.id, outcome: stepOutcomeOf("cards_updated", 1) },
        };
      }),
  };

  const comment: ToolDefinition = {
    name: "comment_board_card",
    description: "Leave a short comment on a board card.",
    scope: "",
    inputSchema: {
      type: "object",
      required: ["card_id", "text"],
      properties: { card_id: { type: "string" }, text: { type: "string" } },
      additionalProperties: false,
    },
    describe: () => ({ title: "Comment on a card" }),
    execute: (input, ctx) =>
      guard(async () => {
        await addCardComment(withDb(deps, ctx), await actorFor(ctx), ctx.orgId, str(input.card_id), str(input.text));
        return { content: "Commented." };
      }),
  };

  const tools = [
    listBoardsTool,
    readBoard,
    getBoardCard,
    searchCardsTool,
    createBoardTool,
    updateBoardTool,
    addList,
    updateListTool,
    saveCard,
    archiveCard,
    comment,
  ];
  return { name: "kanban", tools: async () => tools };
}

const withDb = (deps: Omit<KanbanDeps, "db">, ctx: { db: KanbanDeps["db"] }): KanbanDeps => ({ ...deps, db: ctx.db });
