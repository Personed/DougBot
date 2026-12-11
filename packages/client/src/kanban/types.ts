/** Boards & Flexible CRM (Quadros, docs/adr/doug-0050-boards.md, docs/adr/doug-0088-flexible-crm-boards.md). */

export type KanbanColor = "gray" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple" | "pink";

export const KANBAN_COLORS: readonly KanbanColor[] = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
];

export type KanbanBoardKind = "board" | "crm";
export type KanbanAudienceMode = "everyone" | "people" | "owner";
export type KanbanStageKind = "open" | "won" | "lost";
export type KanbanLinkKind = "whatsapp" | "issue" | "artifact" | "mail" | "calendar" | "url";
export type KanbanFieldType =
  | "currency"
  | "number"
  | "text"
  | "select"
  | "multi_select"
  | "date"
  | "datetime"
  | "email"
  | "phone"
  | "url"
  | "checkbox"
  | "person"
  | "contact";

export interface KanbanFieldOption {
  id: string;
  label: string;
  color?: string;
}

export interface KanbanFieldDef {
  id: string;
  name: string;
  type: KanbanFieldType;
  options?: KanbanFieldOption[];
  currency?: string;
  required?: boolean;
  showOnCard?: boolean;
}

export interface KanbanFieldInput {
  id?: string;
  name: string;
  type: KanbanFieldType;
  options?: { id?: string; label: string; color?: string }[];
  currency?: string;
  required?: boolean;
  showOnCard?: boolean;
}

export interface KanbanViewDef {
  id: string;
  name: string;
  kind: "board" | "table" | "calendar";
  filters?: Record<string, unknown>;
  sort?: { field: string; dir: "asc" | "desc" };
  columns?: string[];
}

export interface KanbanBoardAudience {
  mode: KanbanAudienceMode;
  userIds: string[];
  roleIds: string[];
}

export interface KanbanCardLink {
  kind: KanbanLinkKind;
  id: string;
  label?: string;
}

export type KanbanCardValues = Record<string, string | number | boolean | string[] | null>;

export interface KanbanAuthor {
  type: "person" | "agent";
  id: string;
}

export interface KanbanLabel {
  id: string;
  name: string;
  color: KanbanColor | string;
}

export interface KanbanCheckItem {
  id: string;
  text: string;
  done: boolean;
}

export interface KanbanComment {
  id: string;
  by: KanbanAuthor;
  text: string;
  /** Epoch milliseconds. */
  at: number;
}

export interface KanbanCardContactSummary {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  companyId: string | null;
  companyName: string | null;
}

export interface KanbanCardCompanySummary {
  id: string;
  name: string;
  domain: string | null;
}

export interface KanbanCard {
  id: string;
  boardId: string;
  listId: string;
  title: string;
  description: string;
  position: number;
  /** `YYYY-MM-DD`. */
  due: string | null;
  /** Ids of the board's labels. */
  labels: string[];
  members: KanbanAuthor[];
  checklist: KanbanCheckItem[];
  comments: KanbanComment[];
  done: boolean;
  values?: KanbanCardValues;
  stageEnteredAt?: string;
  archivedAt?: string | null;
  contactId?: string | null;
  companyId?: string | null;
  links?: KanbanCardLink[];
  contact?: KanbanCardContactSummary | null;
  company?: KanbanCardCompanySummary | null;
  createdBy: KanbanAuthor;
  createdAt: string;
  updatedAt: string;
}

export interface KanbanList {
  id: string;
  name: string;
  position: number;
  stageKind?: KanbanStageKind | null;
  wipLimit?: number | null;
  staleAfterHours?: number | null;
  cards: KanbanCard[];
}

export interface KanbanFieldAggregation {
  fieldId: string;
  fieldName: string;
  type: "currency" | "number";
  currency?: string;
  sum: number;
  avg: number | null;
  count: number;
}

export interface KanbanListAggregation {
  listId: string;
  count: number;
  doneCount: number;
  staleCount: number;
  wipExceeded: boolean;
  fields: Record<string, { sum: number; avg: number | null; count: number }>;
}

export interface KanbanBoardAggregations {
  totalCards: number;
  archivedCount: number;
  staleCount: number;
  byList: Record<string, KanbanListAggregation>;
  byStageKind: {
    open: { count: number; fields: Record<string, number> };
    won: { count: number; fields: Record<string, number> };
    lost: { count: number; fields: Record<string, number> };
  };
  fields: KanbanFieldAggregation[];
}

export interface KanbanBoard {
  id: string;
  name: string;
  description: string;
  kind?: KanbanBoardKind;
  labels: KanbanLabel[];
  fields?: KanbanFieldDef[];
  views?: KanbanViewDef[];
  audience?: KanbanBoardAudience;
  canManageAccess?: boolean;
  aggregations?: KanbanBoardAggregations;
  lists: KanbanList[];
  createdBy: KanbanAuthor;
  createdAt: string;
  updatedAt: string;
}

export interface KanbanBoardSummary {
  id: string;
  name: string;
  description: string;
  kind?: KanbanBoardKind;
  fields?: KanbanFieldDef[];
  views?: KanbanViewDef[];
  audience?: KanbanBoardAudience;
  canManageAccess?: boolean;
  lists: number;
  cards: number;
  done: number;
  createdBy: KanbanAuthor;
  createdAt: string;
  updatedAt: string;
}

export interface KanbanCardActivity {
  id: string;
  boardId: string;
  cardId: string;
  actorType: "person" | "agent" | "system";
  actorId: string;
  kind: string;
  diff: Record<string, unknown>;
  createdAt: string;
}

export interface KanbanLabelInput {
  id?: string;
  name: string;
  color: KanbanColor;
}

export type CreateKanbanBoardListInput =
  | string
  | {
      name: string;
      stageKind?: KanbanStageKind | null;
      wipLimit?: number | null;
      staleAfterHours?: number | null;
    };

export interface CreateKanbanBoardInput {
  name: string;
  description?: string;
  kind?: KanbanBoardKind;
  /** The lists it starts with, in order. */
  lists?: CreateKanbanBoardListInput[];
  labels?: KanbanLabelInput[];
  fields?: KanbanFieldInput[];
  views?: KanbanViewDef[];
  audience?: { mode: KanbanAudienceMode; userIds?: string[]; roleIds?: string[] };
}

export interface UpdateKanbanBoardInput {
  name?: string;
  description?: string;
  kind?: KanbanBoardKind;
  labels?: KanbanLabelInput[];
  fields?: KanbanFieldInput[];
  views?: KanbanViewDef[];
  audience?: { mode: KanbanAudienceMode; userIds?: string[]; roleIds?: string[] };
}

export interface KanbanCardPatch {
  title?: string;
  description?: string;
  due?: string | null;
  labels?: string[];
  members?: KanbanAuthor[];
  checklist?: { id?: string; text: string; done?: boolean }[];
  done?: boolean;
  /** Moves it to this list of the same board. */
  listId?: string;
  /** Its place in its (new) list, 0 first; absent on a move: the end. */
  position?: number;
  values?: KanbanCardValues;
  contactId?: string | null;
  companyId?: string | null;
  links?: KanbanCardLink[];
  archived?: boolean;
}

export interface CreateKanbanCardInput extends KanbanCardPatch {
  title: string;
  listId: string;
}

export interface SearchKanbanCardsQuery {
  q?: string;
  listId?: string;
  label?: string;
  memberId?: string;
  done?: boolean;
  archived?: boolean;
  staleOnly?: boolean;
  contactId?: string;
  companyId?: string;
  fieldFilters?: Record<string, string>;
  sortBy?: string;
  sortDir?: "asc" | "desc";
  limit?: number;
  offset?: number;
}
