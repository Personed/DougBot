import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { crmCompanies, crmContacts } from "./crm";
import { organizations } from "./tenancy";

/**
 * Boards and Flexible CRM (Quadros, docs/adr/doug-0050-boards.md, docs/adr/doug-0088-flexible-crm-boards.md):
 * a workspace's boards, sales pipelines, lists of cards with typed custom fields, stage metadata, privacy audiences,
 * CRM links and immutable card activity log. Created by the SQLite baseline (`packages/db/src/client.ts`), outside the
 * numbered migrations, as every table of this instance's own features.
 */

export type KanbanBoardKind = "board" | "crm";
export type KanbanBoardAudienceMode = "everyone" | "people" | "owner";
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

export interface KanbanViewDef {
  id: string;
  name: string;
  kind: "board" | "table" | "calendar";
  filters?: Record<string, unknown>;
  sort?: { field: string; dir: "asc" | "desc" };
  columns?: string[];
}

export type KanbanStageKind = "open" | "won" | "lost";
export type KanbanLinkKind = "whatsapp" | "issue" | "artifact" | "mail" | "calendar" | "url";

export interface KanbanCardLink {
  kind: KanbanLinkKind;
  id: string;
  label?: string;
}

export type KanbanCardValues = Record<string, string | number | boolean | string[] | null>;

export type KanbanActivityKind =
  | "created"
  | "moved"
  | "updated"
  | "values_changed"
  | "archived"
  | "restored"
  | "commented"
  | "linked"
  | "unlinked";

/** A label of a board's: a name and one of the kit's colors. */
export interface KanbanLabel {
  id: string;
  name: string;
  color: string;
}

/** Who a card is with: a person or an agent of the workspace. */
export interface KanbanMember {
  type: "person" | "agent";
  id: string;
}

export interface KanbanCheckItem {
  id: string;
  text: string;
  done: boolean;
}

export interface KanbanComment {
  id: string;
  by: KanbanMember;
  text: string;
  /** Epoch milliseconds. */
  at: number;
}

export const kanbanBoards = pgTable(
  "kanban_boards",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text().notNull().default(""),
    kind: text().$type<KanbanBoardKind>().notNull().default("board"),
    labels: jsonb().$type<KanbanLabel[]>().notNull().default([]),
    fields: jsonb().$type<KanbanFieldDef[]>().notNull().default([]),
    views: jsonb().$type<KanbanViewDef[]>().notNull().default([]),
    audienceMode: text().$type<KanbanBoardAudienceMode>().notNull().default("everyone"),
    audienceUserIds: text().array().notNull().default(sql`'{}'::text[]`),
    audienceRoleIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    createdByType: text().$type<"person" | "agent">().notNull(),
    createdById: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("kanban_boards_org").on(t.orgId, t.updatedAt)],
);

export const kanbanLists = pgTable(
  "kanban_lists",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    boardId: uuid()
      .notNull()
      .references(() => kanbanBoards.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Its place on the board: lower first. */
    position: integer().notNull().default(0),
    stageKind: text().$type<KanbanStageKind | null>(),
    wipLimit: integer(),
    staleAfterHours: integer(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("kanban_lists_board").on(t.boardId, t.position)],
);

export const kanbanCards = pgTable(
  "kanban_cards",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    boardId: uuid()
      .notNull()
      .references(() => kanbanBoards.id, { onDelete: "cascade" }),
    listId: uuid()
      .notNull()
      .references(() => kanbanLists.id, { onDelete: "cascade" }),
    title: text().notNull(),
    description: text().notNull().default(""),
    /** Its place in the list: lower first. */
    position: integer().notNull().default(0),
    /** The day it is due (`YYYY-MM-DD`). */
    due: text(),
    /** Ids of the board's labels. */
    labels: jsonb().$type<string[]>().notNull().default([]),
    members: jsonb().$type<KanbanMember[]>().notNull().default([]),
    checklist: jsonb().$type<KanbanCheckItem[]>().notNull().default([]),
    comments: jsonb().$type<KanbanComment[]>().notNull().default([]),
    done: boolean().notNull().default(false),
    values: jsonb().$type<KanbanCardValues>().notNull().default({}),
    stageEnteredAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp({ withTimezone: true }),
    contactId: uuid().references(() => crmContacts.id, { onDelete: "set null" }),
    companyId: uuid().references(() => crmCompanies.id, { onDelete: "set null" }),
    links: jsonb().$type<KanbanCardLink[]>().notNull().default([]),
    createdByType: text().$type<"person" | "agent">().notNull(),
    createdById: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("kanban_cards_list").on(t.listId, t.position),
    index("kanban_cards_board").on(t.boardId),
    index("kanban_cards_contact").on(t.orgId, t.contactId),
    index("kanban_cards_company").on(t.orgId, t.companyId),
    index("kanban_cards_board_archived").on(t.boardId, t.archivedAt),
  ],
);

export const kanbanCardActivity = pgTable(
  "kanban_card_activity",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    boardId: uuid()
      .notNull()
      .references(() => kanbanBoards.id, { onDelete: "cascade" }),
    cardId: uuid()
      .notNull()
      .references(() => kanbanCards.id, { onDelete: "cascade" }),
    actorType: text().$type<"person" | "agent" | "system">().notNull(),
    actorId: text().notNull(),
    kind: text().$type<KanbanActivityKind>().notNull(),
    diff: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("kanban_card_activity_card").on(t.cardId, t.createdAt),
    index("kanban_card_activity_board").on(t.orgId, t.boardId, t.createdAt),
  ],
);
