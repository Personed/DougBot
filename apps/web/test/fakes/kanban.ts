/**
 * Test fake — boards (Quadros, docs/adr/doug-0050-boards.md), the same shapes as the server's `…/kanban*`,
 * `…/kanban-lists/*` and `…/kanban-cards/*` routes. Empty until a test adds a board (`fake.addBoard`) or the app makes
 * one. Writes are logged (`log`); reads are not. Positions are renumbered as the server does: a card moved to
 * `position` lands at that index among the list's other cards, the end when absent.
 */
import type {
  ApiClient,
  CreateKanbanBoardListInput,
  KanbanAuthor,
  KanbanBoard,
  KanbanBoardAggregations,
  KanbanBoardAudience,
  KanbanBoardKind,
  KanbanBoardSummary,
  KanbanCard,
  KanbanCardActivity,
  KanbanCardPatch,
  KanbanFieldDef,
  KanbanList,
  KanbanListAggregation,
  KanbanStageKind,
  KanbanViewDef,
} from "@talos/client";
import { ApiError } from "@talos/client";
import { clone, mockId } from "./context";

export interface FakeKanban {
  client: ApiClient["kanban"];
  boards: KanbanBoard[];
  /** A board with its lists (names or objects) and cards (each `[listIndex, partial card]`). */
  addBoard(input: {
    id?: string;
    name: string;
    description?: string;
    kind?: KanbanBoardKind;
    lists?: (
      | string
      | {
          id?: string;
          name: string;
          stageKind?: KanbanStageKind | null;
          wipLimit?: number | null;
          staleAfterHours?: number | null;
        }
    )[];
    labels?: { id?: string; name: string; color: string }[];
    fields?: KanbanFieldDef[];
    views?: KanbanViewDef[];
    audience?: KanbanBoardAudience;
    canManageAccess?: boolean;
    cards?: [number, Partial<KanbanCard> & { title: string }][];
  }): KanbanBoard;
}

const notFound = () => new ApiError(404, "kanban.not_found", "Not found");

function csvCell(raw: string): string {
  const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export function createFakeKanban(
  log: (method: string, ...args: unknown[]) => void,
  now: () => Date,
  me: () => string | null,
): FakeKanban {
  const boards: KanbanBoard[] = [];
  const activities = new Map<string, KanbanCardActivity[]>();
  const by = (): KanbanAuthor => ({ type: "person", id: me() ?? "u-me" });
  const stamp = () => now().toISOString();
  const pushActivity = (boardId: string, cardId: string, kind: string, diff: Record<string, unknown> = {}) => {
    const list = activities.get(cardId) ?? [];
    list.unshift({
      id: mockId("kact"),
      boardId,
      cardId,
      actorType: "person",
      actorId: me() ?? "u-me",
      kind,
      diff,
      createdAt: stamp(),
    });
    activities.set(cardId, list);
  };
  const isStaleCard = (card: KanbanCard, list: KanbanList): boolean => {
    if (
      card.done ||
      card.archivedAt ||
      !list.staleAfterHours ||
      list.stageKind === "won" ||
      list.stageKind === "lost"
    ) {
      return false;
    }
    const since = Date.parse(card.stageEnteredAt ?? card.updatedAt);
    return Number.isFinite(since) && now().getTime() - since > list.staleAfterHours * 3_600_000;
  };
  const computeAggregations = (board: KanbanBoard): KanbanBoardAggregations => {
    const numericFields = (board.fields ?? []).filter((f) => f.type === "currency" || f.type === "number");
    const byList: Record<string, KanbanListAggregation> = {};
    const byStageKind: KanbanBoardAggregations["byStageKind"] = {
      open: { count: 0, fields: {} },
      won: { count: 0, fields: {} },
      lost: { count: 0, fields: {} },
    };
    const totals: Record<string, { sum: number; count: number }> = {};
    for (const f of numericFields) totals[f.id] = { sum: 0, count: 0 };
    let totalCards = 0;
    let archivedCount = 0;
    let staleCount = 0;
    for (const list of board.lists) {
      const active = list.cards.filter((c) => !c.archivedAt);
      archivedCount += list.cards.length - active.length;
      totalCards += active.length;
      const listFields: Record<string, { sum: number; avg: number | null; count: number }> = {};
      for (const f of numericFields) listFields[f.id] = { sum: 0, avg: null, count: 0 };
      let doneCount = 0;
      let listStale = 0;
      const stage = list.stageKind ?? "open";
      byStageKind[stage].count += active.length;
      for (const c of active) {
        if (c.done) doneCount++;
        if (isStaleCard(c, list)) {
          staleCount++;
          listStale++;
        }
        for (const f of numericFields) {
          const val = c.values?.[f.id];
          if (typeof val === "number" && Number.isFinite(val)) {
            listFields[f.id]!.sum += val;
            listFields[f.id]!.count += 1;
            totals[f.id]!.sum += val;
            totals[f.id]!.count += 1;
            byStageKind[stage].fields[f.id] = (byStageKind[stage].fields[f.id] ?? 0) + val;
          }
        }
      }
      for (const f of numericFields) {
        const entry = listFields[f.id]!;
        entry.avg = entry.count > 0 ? entry.sum / entry.count : null;
      }
      byList[list.id] = {
        listId: list.id,
        count: active.length,
        doneCount,
        staleCount: listStale,
        wipExceeded: list.wipLimit != null && active.length > list.wipLimit,
        fields: listFields,
      };
    }
    return {
      totalCards,
      archivedCount,
      staleCount,
      byList,
      byStageKind,
      fields: numericFields.map((f) => {
        const t = totals[f.id]!;
        return {
          fieldId: f.id,
          fieldName: f.name,
          type: f.type as "currency" | "number",
          ...(f.currency ? { currency: f.currency } : {}),
          sum: t.sum,
          avg: t.count > 0 ? t.sum / t.count : null,
          count: t.count,
        };
      }),
    };
  };
  const boardOf = (id: string) => {
    const board = boards.find((b) => b.id === id);
    if (!board) throw notFound();
    return board;
  };
  const listOf = (id: string) => {
    for (const b of boards) {
      const list = b.lists.find((l) => l.id === id);
      if (list) return { board: b, list };
    }
    throw notFound();
  };
  const cardOf = (id: string) => {
    for (const b of boards)
      for (const l of b.lists) {
        const card = l.cards.find((c) => c.id === id);
        if (card) return { board: b, list: l, card };
      }
    throw notFound();
  };
  const renumber = <T extends { position: number }>(items: T[]) =>
    items.forEach((item, i) => {
      item.position = i;
    });
  const touch = (b: KanbanBoard) => {
    b.updatedAt = stamp();
    b.aggregations = computeAggregations(b);
  };
  const boardView = (b: KanbanBoard, includeArchived = false): KanbanBoard => {
    const out = clone(b);
    out.aggregations = computeAggregations(b);
    if (!includeArchived) {
      for (const l of out.lists) {
        l.cards = l.cards.filter((c) => !c.archivedAt);
      }
    }
    return out;
  };
  const summary = (b: KanbanBoard): KanbanBoardSummary => {
    const cards = b.lists.flatMap((l) => l.cards).filter((c) => !c.archivedAt);
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      kind: b.kind ?? "board",
      fields: b.fields ?? [],
      views: b.views ?? [],
      audience: b.audience ?? { mode: "everyone", userIds: [], roleIds: [] },
      canManageAccess: b.canManageAccess ?? true,
      lists: b.lists.length,
      cards: cards.length,
      done: cards.filter((c) => c.done).length,
      createdBy: b.createdBy,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
    };
  };
  const newCard = (board: KanbanBoard, list: KanbanList, fields: Partial<KanbanCard> & { title: string }) => {
    const nowIso = stamp();
    const card: KanbanCard = {
      id: mockId("kcard"),
      boardId: board.id,
      listId: list.id,
      description: "",
      position: list.cards.length,
      due: null,
      labels: [],
      members: [],
      checklist: [],
      comments: [],
      done: false,
      values: {},
      stageEnteredAt: nowIso,
      archivedAt: null,
      contactId: null,
      companyId: null,
      links: [],
      createdBy: by(),
      createdAt: nowIso,
      updatedAt: nowIso,
      ...fields,
    };
    list.cards.push(card);
    pushActivity(board.id, card.id, "card_created", { listId: list.id, title: card.title });
    return card;
  };
  const patchCard = (cardId: string, patch: KanbanCardPatch) => {
    const { board, list, card } = cardOf(cardId);
    const { listId, position, checklist, archived, ...rest } = patch;
    Object.assign(card, rest);
    if (archived !== undefined) {
      card.archivedAt = archived ? stamp() : null;
      pushActivity(board.id, card.id, archived ? "card_archived" : "card_restored", {});
    }
    if (checklist)
      card.checklist = checklist.map((i) => ({ id: i.id ?? mockId("kcheck"), text: i.text, done: i.done === true }));
    if (listId !== undefined || position !== undefined) {
      const to = listId ? board.lists.find((l) => l.id === listId) : list;
      if (!to) throw new ApiError(400, "kanban.list", "That list is on another board");
      const movedList = to.id !== list.id;
      list.cards = list.cards.filter((c) => c.id !== card.id);
      renumber(list.cards);
      const at = position === undefined ? to.cards.length : Math.max(0, Math.min(to.cards.length, position));
      card.listId = to.id;
      if (movedList) {
        card.stageEnteredAt = stamp();
        pushActivity(board.id, card.id, "card_moved", { fromListId: list.id, toListId: to.id });
      }
      to.cards.splice(at, 0, card);
      renumber(to.cards);
    } else if (patch.values || patch.title || patch.done !== undefined) {
      pushActivity(board.id, card.id, "card_updated", {});
    }
    card.updatedAt = stamp();
    touch(board);
    return clone(card);
  };

  const toListEntry = (
    item:
      | CreateKanbanBoardListInput
      | {
          id?: string;
          name: string;
          stageKind?: KanbanStageKind | null;
          wipLimit?: number | null;
          staleAfterHours?: number | null;
        },
    position: number,
  ): KanbanList => {
    if (typeof item === "string")
      return {
        id: mockId("klist"),
        name: item,
        position,
        stageKind: null,
        wipLimit: null,
        staleAfterHours: null,
        cards: [],
      };
    return {
      id: "id" in item && item.id ? item.id : mockId("klist"),
      name: item.name,
      position,
      stageKind: item.stageKind ?? null,
      wipLimit: item.wipLimit ?? null,
      staleAfterHours: item.staleAfterHours ?? null,
      cards: [],
    };
  };

  const fake: FakeKanban = {
    boards,
    addBoard(input) {
      const board: KanbanBoard = {
        id: input.id ?? mockId("kboard"),
        name: input.name,
        description: input.description ?? "",
        kind: input.kind ?? "board",
        labels: (input.labels ?? []).map((l) => ({ id: l.id ?? mockId("klabel"), name: l.name, color: l.color })),
        fields: (input.fields ?? []).map((f) => ({ ...f })),
        views: (input.views ?? []).map((v) => ({ ...v })),
        audience: input.audience ?? { mode: "everyone", userIds: [], roleIds: [] },
        canManageAccess: input.canManageAccess ?? true,
        lists: [],
        createdBy: by(),
        createdAt: stamp(),
        updatedAt: stamp(),
      };
      board.lists = (input.lists ?? []).map((item, position) => toListEntry(item, position));
      for (const [at, fields] of input.cards ?? []) {
        const list = board.lists[at];
        if (list) newCard(board, list, fields);
      }
      board.aggregations = computeAggregations(board);
      boards.push(board);
      return board;
    },
    client: {
      list: async () => ({ boards: boards.map(summary) }),
      get: async (_orgId, id, options) => boardView(boardOf(id), options?.includeArchived === true),
      create: async (orgId, input) => {
        log("kanban.create", orgId, input);
        const created = fake.addBoard({
          name: input.name,
          description: input.description,
          kind: input.kind,
          lists: input.lists,
          labels: input.labels,
          fields: input.fields?.map((f) => ({
            ...f,
            id: f.id ?? mockId("kfld"),
            options: f.options?.map((o) => ({
              id: o.id ?? mockId("kopt"),
              label: o.label,
              ...(o.color ? { color: o.color } : {}),
            })),
          })),
          views: input.views,
          audience: input.audience
            ? {
                mode: input.audience.mode,
                userIds: input.audience.userIds ?? [],
                roleIds: input.audience.roleIds ?? [],
              }
            : undefined,
        });
        return boardView(created);
      },
      update: async (orgId, id, patch) => {
        log("kanban.update", orgId, id, patch);
        const board = boardOf(id);
        if (patch.name !== undefined) board.name = patch.name;
        if (patch.description !== undefined) board.description = patch.description;
        if (patch.kind !== undefined) board.kind = patch.kind;
        if (patch.labels !== undefined) {
          board.labels = patch.labels.map((l) => ({ id: l.id ?? mockId("klabel"), name: l.name, color: l.color }));
          const kept = new Set(board.labels.map((l) => l.id));
          for (const c of board.lists.flatMap((l) => l.cards)) c.labels = c.labels.filter((l) => kept.has(l));
        }
        if (patch.fields !== undefined) {
          board.fields = patch.fields.map((f) => ({
            ...f,
            id: f.id ?? mockId("kfld"),
            options: f.options?.map((o) => ({
              id: o.id ?? mockId("kopt"),
              label: o.label,
              ...(o.color ? { color: o.color } : {}),
            })),
          }));
          const keptFields = new Set(board.fields.map((f) => f.id));
          for (const c of board.lists.flatMap((l) => l.cards)) {
            if (!c.values) continue;
            for (const key of Object.keys(c.values)) {
              if (!keptFields.has(key)) delete c.values[key];
            }
          }
        }
        if (patch.views !== undefined) board.views = clone(patch.views);
        if (patch.audience !== undefined) {
          board.audience = {
            mode: patch.audience.mode,
            userIds: [...(patch.audience.userIds ?? [])],
            roleIds: [...(patch.audience.roleIds ?? [])],
          };
        }
        touch(board);
        return boardView(board);
      },
      remove: async (orgId, id) => {
        log("kanban.remove", orgId, id);
        const at = boards.findIndex((b) => b.id === id);
        if (at < 0) throw notFound();
        boards.splice(at, 1);
      },
      createList: async (orgId, boardId, input) => {
        log("kanban.createList", orgId, boardId, input);
        const board = boardOf(boardId);
        const list: KanbanList = {
          id: mockId("klist"),
          name: input.name,
          position: 0,
          stageKind: input.stageKind ?? null,
          wipLimit: input.wipLimit ?? null,
          staleAfterHours: input.staleAfterHours ?? null,
          cards: [],
        };
        const at = input.position === undefined ? board.lists.length : input.position;
        board.lists.splice(at, 0, list);
        renumber(board.lists);
        touch(board);
        return clone(list);
      },
      updateList: async (orgId, listId, patch) => {
        log("kanban.updateList", orgId, listId, patch);
        const { board, list } = listOf(listId);
        if (patch.name !== undefined) list.name = patch.name;
        if (patch.stageKind !== undefined) list.stageKind = patch.stageKind;
        if (patch.wipLimit !== undefined) list.wipLimit = patch.wipLimit;
        if (patch.staleAfterHours !== undefined) list.staleAfterHours = patch.staleAfterHours;
        if (patch.position !== undefined) {
          const rest = board.lists.filter((l) => l.id !== listId);
          rest.splice(Math.max(0, Math.min(rest.length, patch.position)), 0, list);
          board.lists = rest;
          renumber(board.lists);
        }
        touch(board);
      },
      removeList: async (orgId, listId) => {
        log("kanban.removeList", orgId, listId);
        const { board } = listOf(listId);
        board.lists = board.lists.filter((l) => l.id !== listId);
        renumber(board.lists);
        touch(board);
      },
      createCard: async (orgId, boardId, input) => {
        log("kanban.createCard", orgId, boardId, input);
        const board = boardOf(boardId);
        const list = board.lists.find((l) => l.id === input.listId);
        if (!list) throw new ApiError(400, "kanban.list", "That list is on another board");
        const { listId: _list, position: _position, checklist, ...fields } = input;
        const card = newCard(board, list, {
          ...fields,
          ...(checklist && {
            checklist: checklist.map((i) => ({ id: i.id ?? mockId("kcheck"), text: i.text, done: i.done === true })),
          }),
        });
        touch(board);
        return clone(card);
      },
      card: async (_orgId, cardId) => clone(cardOf(cardId).card),
      updateCard: async (orgId, cardId, patch) => {
        log("kanban.updateCard", orgId, cardId, patch);
        return patchCard(cardId, patch);
      },
      removeCard: async (orgId, cardId) => {
        log("kanban.removeCard", orgId, cardId);
        const { board, list } = cardOf(cardId);
        list.cards = list.cards.filter((c) => c.id !== cardId);
        renumber(list.cards);
        touch(board);
      },
      comment: async (orgId, cardId, text) => {
        log("kanban.comment", orgId, cardId, text);
        const { board, card } = cardOf(cardId);
        card.comments.push({ id: mockId("kcomment"), by: by(), text, at: now().getTime() });
        pushActivity(board.id, card.id, "comment_added", {});
        return clone(card);
      },
      removeComment: async (orgId, cardId, commentId) => {
        log("kanban.removeComment", orgId, cardId, commentId);
        const { card } = cardOf(cardId);
        card.comments = card.comments.filter((c) => c.id !== commentId);
        return clone(card);
      },
      searchCards: async (_orgId, boardId, query = {}) => {
        const board = boardOf(boardId);
        const q = query.q?.trim().toLowerCase() ?? "";
        const pairs = board.lists.flatMap((l) => l.cards.map((c) => ({ list: l, card: c })));
        let filtered = pairs.filter(({ list, card }) => {
          if (
            query.archived === true
              ? !card.archivedAt
              : query.archived === false || query.archived === undefined
                ? Boolean(card.archivedAt)
                : false
          ) {
            return false;
          }
          if (query.listId && card.listId !== query.listId) return false;
          if (query.label && !card.labels.includes(query.label)) return false;
          if (query.memberId && !card.members.some((m) => m.id === query.memberId)) return false;
          if (query.done !== undefined && card.done !== query.done) return false;
          if (query.staleOnly && !isStaleCard(card, list)) return false;
          if (query.contactId && card.contactId !== query.contactId) return false;
          if (query.companyId && card.companyId !== query.companyId) return false;
          if (q && !card.title.toLowerCase().includes(q) && !card.description.toLowerCase().includes(q)) return false;
          if (query.fieldFilters) {
            for (const [fid, want] of Object.entries(query.fieldFilters)) {
              const raw = card.values?.[fid];
              if (Array.isArray(raw)) {
                if (!raw.includes(want)) return false;
              } else if (String(raw ?? "") !== want) {
                return false;
              }
            }
          }
          return true;
        });
        const dir = query.sortDir === "desc" ? -1 : 1;
        if (query.sortBy) {
          filtered = filtered.toSorted((a, b) => {
            const key = query.sortBy!;
            const av = key.startsWith("field:")
              ? a.card.values?.[key.slice(6)]
              : (a.card as unknown as Record<string, unknown>)[key];
            const bv = key.startsWith("field:")
              ? b.card.values?.[key.slice(6)]
              : (b.card as unknown as Record<string, unknown>)[key];
            return String(av ?? "").localeCompare(String(bv ?? "")) * dir;
          });
        }
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 100;
        const slice = filtered.slice(offset, offset + limit).map((x) => clone(x.card));
        return { cards: slice, total: filtered.length, hasMore: offset + slice.length < filtered.length };
      },
      cardActivity: async (_orgId, cardId, query = {}) => {
        cardOf(cardId);
        const list = activities.get(cardId) ?? [];
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 50;
        return { items: clone(list.slice(offset, offset + limit)), total: list.length };
      },
      exportCsv: async (orgId, boardId, options) => {
        log("kanban.exportCsv", orgId, boardId, options);
        const board = boardOf(boardId);
        const fields = board.fields ?? [];
        const headers = ["title", "list", "description", "due", "done", ...fields.map((f) => f.name)];
        const lines = [headers.map(csvCell).join(",")];
        for (const list of board.lists) {
          for (const card of list.cards) {
            if (!options?.includeArchived && card.archivedAt) continue;
            const row = [
              card.title,
              list.name,
              card.description,
              card.due ?? "",
              String(card.done),
              ...fields.map((f) => {
                const v = card.values?.[f.id];
                return Array.isArray(v) ? v.join("; ") : v == null ? "" : String(v);
              }),
            ];
            lines.push(row.map(csvCell).join(","));
          }
        }
        return lines.join("\n");
      },
      importCsv: async (orgId, boardId, input) => {
        log("kanban.importCsv", orgId, boardId, input);
        const board = boardOf(boardId);
        const targetList =
          (input.listId ? board.lists.find((l) => l.id === input.listId) : board.lists[0]) ?? board.lists[0];
        if (!targetList) return { created: 0, errors: [{ row: 1, message: "Board has no lists" }] };
        const rows = parseCsvLines(input.csv);
        if (rows.length < 2) return { created: 0, errors: [] };
        const header = rows[0]!.map((h) => h.trim().toLowerCase());
        const map = input.mapping ?? {};
        let created = 0;
        for (let i = 1; i < rows.length; i++) {
          const cols = rows[i]!;
          const record: Record<string, string> = {};
          header.forEach((h, idx) => {
            record[h] = cols[idx] ?? "";
          });
          const titleKey =
            Object.entries(map)
              .find(([, target]) => target === "title")?.[0]
              ?.toLowerCase() ?? "title";
          const title = (record[titleKey] || record["titulo"] || record["name"] || cols[0] || "").trim();
          if (!title) continue;
          newCard(board, targetList, { title, description: record["description"] || "" });
          created++;
        }
        touch(board);
        return { created, errors: [] };
      },
    },
  };
  return fake;
}
