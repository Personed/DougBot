import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { crmKeys } from "../crm/queries";
import { moveCardIn, moveListIn, patchCardIn } from "./lib";
import type {
  CreateKanbanBoardInput,
  CreateKanbanCardInput,
  KanbanBoard,
  KanbanCard,
  KanbanCardPatch,
  KanbanStageKind,
  SearchKanbanCardsQuery,
  UpdateKanbanBoardInput,
} from "./types";

/**
 * React Query hooks for boards & flexible CRM (docs/adr/doug-0050-boards.md, doug-0088).
 */

export const kanbanKeys = {
  all: (orgId: string) => ["org", orgId, "kanban"] as const,
  list: (orgId: string) => ["org", orgId, "kanban", "list"] as const,
  board: (orgId: string, boardId: string, includeArchived = false) =>
    ["org", orgId, "kanban", "board", boardId, ...(includeArchived ? ["archived"] : [])] as const,
  search: (orgId: string, boardId: string, query?: SearchKanbanCardsQuery) =>
    ["org", orgId, "kanban", "search", boardId, query ?? {}] as const,
  activity: (orgId: string, cardId: string) => ["org", orgId, "kanban", "activity", cardId] as const,
};

/** `kanban.changed`: someone changed a board; every board read here is read again. */
export function applyKanbanEvent(qc: QueryClient, orgId: string, event: { type: string }) {
  if (event.type !== "kanban.changed") return false;
  void qc.invalidateQueries({ queryKey: kanbanKeys.all(orgId) });
  return true;
}

export function useKanbanBoards(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: kanbanKeys.list(orgId),
    queryFn: async () => (await api.kanban.list(orgId)).boards,
    enabled,
    staleTime: 15_000,
  });
}

export function useKanbanBoard(
  orgId: string,
  boardId: string | null | undefined,
  options?: { includeArchived?: boolean },
) {
  const api = useApi();
  const includeArchived = Boolean(options?.includeArchived);
  return useQuery({
    queryKey: kanbanKeys.board(orgId, boardId ?? "", includeArchived),
    queryFn: () => api.kanban.get(orgId, boardId ?? "", includeArchived ? { includeArchived: true } : undefined),
    enabled: Boolean(boardId),
    staleTime: 15_000,
  });
}

export function useKanbanCardActivity(orgId: string, cardId: string | null | undefined, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: kanbanKeys.activity(orgId, cardId ?? ""),
    queryFn: () => api.kanban.cardActivity(orgId, cardId ?? ""),
    enabled: Boolean(cardId) && enabled,
    staleTime: 10_000,
  });
}

/** Runs `change` on the cached board at once, puts it back if the server refuses, reads it again after. */
function useBoardChange<V>(
  orgId: string,
  boardId: string,
  run: (v: V) => Promise<unknown>,
  change?: (b: KanbanBoard, v: V) => KanbanBoard,
) {
  const qc = useQueryClient();
  const key = kanbanKeys.board(orgId, boardId);
  return useMutation({
    meta: { silent: true },
    mutationFn: run,
    onMutate: async (v: V) => {
      if (!change) return { before: undefined };
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<KanbanBoard>(key);
      if (before) qc.setQueryData(key, change(before, v));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: kanbanKeys.all(orgId) });
      void qc.invalidateQueries({ queryKey: crmKeys.all(orgId) });
    },
  });
}

export function useCreateKanbanBoard(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: CreateKanbanBoardInput) => api.kanban.create(orgId, input),
    onSuccess: (board) => {
      qc.setQueryData(kanbanKeys.board(orgId, board.id), board);
      void qc.invalidateQueries({ queryKey: kanbanKeys.list(orgId) });
    },
  });
}

export function useUpdateKanbanBoard(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<UpdateKanbanBoardInput>(
    orgId,
    boardId,
    (patch) => api.kanban.update(orgId, boardId, patch),
    (b, patch) => ({
      ...b,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.kind !== undefined && { kind: patch.kind }),
      ...(patch.labels !== undefined && { labels: patch.labels.map((l, n) => ({ ...l, id: l.id ?? `new-${n}` })) }),
    }),
  );
}

export function useDeleteKanbanBoard(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (boardId: string) => api.kanban.remove(orgId, boardId),
    onSuccess: (_r, boardId) => {
      qc.removeQueries({ queryKey: kanbanKeys.board(orgId, boardId) });
      void qc.invalidateQueries({ queryKey: kanbanKeys.list(orgId) });
    },
  });
}

export function useCreateKanbanList(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<{
    name: string;
    position?: number;
    stageKind?: KanbanStageKind | null;
    wipLimit?: number | null;
    staleAfterHours?: number | null;
  }>(
    orgId,
    boardId,
    (input) => api.kanban.createList(orgId, boardId, input),
    (b, input) => {
      const list = {
        id: `pending-list-${b.lists.length}`,
        name: input.name.trim(),
        position: b.lists.length,
        stageKind: input.stageKind ?? null,
        wipLimit: input.wipLimit ?? null,
        staleAfterHours: input.staleAfterHours ?? null,
        cards: [],
      };
      return moveListIn({ ...b, lists: [...b.lists, list] }, list.id, input.position ?? b.lists.length);
    },
  );
}

export function useUpdateKanbanList(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<{
    listId: string;
    name?: string;
    position?: number;
    stageKind?: KanbanStageKind | null;
    wipLimit?: number | null;
    staleAfterHours?: number | null;
  }>(
    orgId,
    boardId,
    ({ listId, ...patch }) => api.kanban.updateList(orgId, listId, patch),
    (b, { listId, name, position, stageKind, wipLimit, staleAfterHours }) => {
      const named = {
        ...b,
        lists: b.lists.map((l) =>
          l.id === listId
            ? {
                ...l,
                ...(name !== undefined && { name }),
                ...(stageKind !== undefined && { stageKind }),
                ...(wipLimit !== undefined && { wipLimit }),
                ...(staleAfterHours !== undefined && { staleAfterHours }),
              }
            : l,
        ),
      };
      return position === undefined ? named : moveListIn(named, listId, position);
    },
  );
}

export function useDeleteKanbanList(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<string>(
    orgId,
    boardId,
    (listId) => api.kanban.removeList(orgId, listId),
    (b, listId) => ({ ...b, lists: b.lists.filter((l) => l.id !== listId) }),
  );
}

export function useCreateKanbanCard(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<CreateKanbanCardInput>(
    orgId,
    boardId,
    (input) => api.kanban.createCard(orgId, boardId, input),
    // Shows at once under a stand-in id; the board read after the answer brings the real card.
    (b, input) => {
      const list = b.lists.find((l) => l.id === input.listId);
      if (!list) return b;
      const now = new Date().toISOString();
      const card: KanbanCard = {
        id: `pending-${list.cards.length}-${now}`,
        boardId,
        listId: list.id,
        title: input.title.trim(),
        description: input.description ?? "",
        position: list.cards.length,
        due: input.due ?? null,
        labels: input.labels ?? [],
        members: input.members ?? [],
        checklist: (input.checklist ?? []).map((i, n) => ({
          id: i.id ?? `new-${n}`,
          text: i.text,
          done: i.done === true,
        })),
        comments: [],
        done: input.done ?? false,
        values: input.values ?? {},
        stageEnteredAt: now,
        archivedAt: null,
        contactId: input.contactId ?? null,
        companyId: input.companyId ?? null,
        links: input.links ?? [],
        createdBy: { type: "person", id: "" },
        createdAt: now,
        updatedAt: now,
      };
      const lists = b.lists.map((l) => (l.id === list.id ? { ...l, cards: [...l.cards, card] } : l));
      return moveCardIn({ ...b, lists }, card.id, list.id, input.position);
    },
  );
}

/** Edits and moves (`listId`, `position`) alike. */
export function useUpdateKanbanCard(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<{ cardId: string } & KanbanCardPatch>(
    orgId,
    boardId,
    ({ cardId, ...patch }) => api.kanban.updateCard(orgId, cardId, patch),
    (b, { cardId, ...patch }) => patchCardIn(b, cardId, patch),
  );
}

export function useDeleteKanbanCard(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<string>(
    orgId,
    boardId,
    (cardId) => api.kanban.removeCard(orgId, cardId),
    (b, cardId) => ({ ...b, lists: b.lists.map((l) => ({ ...l, cards: l.cards.filter((c) => c.id !== cardId) })) }),
  );
}

export function useKanbanComment(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<{ cardId: string; text: string }>(orgId, boardId, ({ cardId, text }) =>
    api.kanban.comment(orgId, cardId, text),
  );
}

export function useRemoveKanbanComment(orgId: string, boardId: string) {
  const api = useApi();
  return useBoardChange<{ cardId: string; commentId: string }>(
    orgId,
    boardId,
    ({ cardId, commentId }) => api.kanban.removeComment(orgId, cardId, commentId),
    (b, { cardId, commentId }) => ({
      ...b,
      lists: b.lists.map((l) => ({
        ...l,
        cards: l.cards.map((c: KanbanCard) =>
          c.id === cardId ? { ...c, comments: c.comments.filter((m) => m.id !== commentId) } : c,
        ),
      })),
    }),
  );
}

export function useImportKanbanCsv(orgId: string, boardId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (input: { csv: string; listId?: string; mapping?: Record<string, string> }) =>
      api.kanban.importCsv(orgId, boardId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: kanbanKeys.all(orgId) });
    },
  });
}
