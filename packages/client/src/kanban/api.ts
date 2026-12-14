import { enc, type FileRequester, type Requester } from "../api/http";
import type {
  CreateKanbanBoardInput,
  CreateKanbanCardInput,
  KanbanBoard,
  KanbanBoardSummary,
  KanbanCard,
  KanbanCardActivity,
  KanbanCardPatch,
  KanbanList,
  KanbanStageKind,
  SearchKanbanCardsQuery,
  UpdateKanbanBoardInput,
} from "./types";

/** Boards & Flexible CRM (docs/adr/doug-0050-boards.md, doug-0088), `/api/app/organizations/{orgId}/kanban…`. */
export interface KanbanApi {
  list(orgId: string): Promise<{ boards: KanbanBoardSummary[] }>;
  get(orgId: string, boardId: string, options?: { includeArchived?: boolean }): Promise<KanbanBoard>;
  create(orgId: string, input: CreateKanbanBoardInput): Promise<KanbanBoard>;
  update(orgId: string, boardId: string, patch: UpdateKanbanBoardInput): Promise<KanbanBoard>;
  remove(orgId: string, boardId: string): Promise<void>;
  createList(
    orgId: string,
    boardId: string,
    input: {
      name: string;
      position?: number;
      stageKind?: KanbanStageKind | null;
      wipLimit?: number | null;
      staleAfterHours?: number | null;
    },
  ): Promise<KanbanList>;
  updateList(
    orgId: string,
    listId: string,
    patch: {
      name?: string;
      position?: number;
      stageKind?: KanbanStageKind | null;
      wipLimit?: number | null;
      staleAfterHours?: number | null;
    },
  ): Promise<void>;
  removeList(orgId: string, listId: string): Promise<void>;
  createCard(orgId: string, boardId: string, input: CreateKanbanCardInput): Promise<KanbanCard>;
  card(orgId: string, cardId: string): Promise<KanbanCard>;
  updateCard(orgId: string, cardId: string, patch: KanbanCardPatch): Promise<KanbanCard>;
  removeCard(orgId: string, cardId: string): Promise<void>;
  comment(orgId: string, cardId: string, text: string): Promise<KanbanCard>;
  removeComment(orgId: string, cardId: string, commentId: string): Promise<KanbanCard>;
  searchCards(
    orgId: string,
    boardId: string,
    query?: SearchKanbanCardsQuery,
  ): Promise<{ cards: KanbanCard[]; total: number; hasMore: boolean }>;
  cardActivity(
    orgId: string,
    cardId: string,
    query?: { limit?: number; offset?: number },
  ): Promise<{ items: KanbanCardActivity[]; total: number }>;
  exportCsv(orgId: string, boardId: string, options?: { includeArchived?: boolean }): Promise<string>;
  importCsv(
    orgId: string,
    boardId: string,
    input: { csv: string; listId?: string; mapping?: Record<string, string> },
  ): Promise<{ created: number; errors: { row: number; message: string }[] }>;
}

const org = (orgId: string) => `/api/app/organizations/${enc(orgId)}`;

export function createKanbanApi(request: Requester, files?: Pick<FileRequester, "text">): KanbanApi {
  const board = (orgId: string, id: string) => `${org(orgId)}/kanban/${enc(id)}`;
  const list = (orgId: string, id: string) => `${org(orgId)}/kanban-lists/${enc(id)}`;
  const card = (orgId: string, id: string) => `${org(orgId)}/kanban-cards/${enc(id)}`;
  return {
    list: (orgId) => request<{ boards: KanbanBoardSummary[] }>(`${org(orgId)}/kanban`),
    get: (orgId, id, options) =>
      request<KanbanBoard>(board(orgId, id), {
        query:
          options?.includeArchived !== undefined ? { includeArchived: String(options.includeArchived) } : undefined,
      }),
    create: (orgId, input) => request<KanbanBoard>(`${org(orgId)}/kanban`, { json: input }),
    update: (orgId, id, patch) => request<KanbanBoard>(board(orgId, id), { method: "PATCH", json: patch }),
    remove: (orgId, id) => request<void>(board(orgId, id), { method: "DELETE" }),
    createList: (orgId, boardId, input) => request<KanbanList>(`${board(orgId, boardId)}/lists`, { json: input }),
    updateList: (orgId, id, patch) => request<void>(list(orgId, id), { method: "PATCH", json: patch }),
    removeList: (orgId, id) => request<void>(list(orgId, id), { method: "DELETE" }),
    createCard: (orgId, boardId, input) => request<KanbanCard>(`${board(orgId, boardId)}/cards`, { json: input }),
    card: (orgId, id) => request<KanbanCard>(card(orgId, id)),
    updateCard: (orgId, id, patch) => request<KanbanCard>(card(orgId, id), { method: "PATCH", json: patch }),
    removeCard: (orgId, id) => request<void>(card(orgId, id), { method: "DELETE" }),
    comment: (orgId, id, text) => request<KanbanCard>(`${card(orgId, id)}/comments`, { json: { text } }),
    removeComment: (orgId, id, commentId) =>
      request<KanbanCard>(`${card(orgId, id)}/comments/${enc(commentId)}`, { method: "DELETE" }),
    searchCards: (orgId, boardId, query) =>
      request<{ cards: KanbanCard[]; total: number; hasMore: boolean }>(`${board(orgId, boardId)}/cards`, {
        query: query
          ? {
              ...(query.q !== undefined && { q: query.q }),
              ...(query.listId !== undefined && { listId: query.listId }),
              ...(query.label !== undefined && { label: query.label }),
              ...(query.memberId !== undefined && { memberId: query.memberId }),
              ...(query.done !== undefined && { done: String(query.done) }),
              ...(query.archived !== undefined && { archived: String(query.archived) }),
              ...(query.staleOnly !== undefined && { staleOnly: String(query.staleOnly) }),
              ...(query.contactId !== undefined && { contactId: query.contactId }),
              ...(query.companyId !== undefined && { companyId: query.companyId }),
              ...(query.fieldFilters &&
                Object.keys(query.fieldFilters).length > 0 && {
                  fieldFilters: JSON.stringify(query.fieldFilters),
                }),
              ...(query.sortBy !== undefined && { sortBy: query.sortBy }),
              ...(query.sortDir !== undefined && { sortDir: query.sortDir }),
              ...(query.limit !== undefined && { limit: query.limit }),
              ...(query.offset !== undefined && { offset: query.offset }),
            }
          : undefined,
      }),
    cardActivity: (orgId, cardId, query) =>
      request<{ items: KanbanCardActivity[]; total: number }>(`${card(orgId, cardId)}/activity`, {
        query: query
          ? {
              ...(query.limit !== undefined && { limit: query.limit }),
              ...(query.offset !== undefined && { offset: query.offset }),
            }
          : undefined,
      }),
    exportCsv: (orgId, boardId, options) => {
      if (!files) throw new Error("CSV export requires HTTP file requester");
      return files.text(
        `${board(orgId, boardId)}/export.csv`,
        options?.includeArchived !== undefined ? { includeArchived: String(options.includeArchived) } : undefined,
      );
    },
    importCsv: (orgId, boardId, input) =>
      request<{ created: number; errors: { row: number; message: string }[] }>(`${board(orgId, boardId)}/import-csv`, {
        json: input,
      }),
  };
}
