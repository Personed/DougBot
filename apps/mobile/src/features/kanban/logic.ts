import {
  type CreateKanbanBoardInput,
  formatFieldValue,
  type KanbanAuthor,
  type KanbanBoard,
  type KanbanColor,
  type KanbanComment,
  type KanbanFieldInput,
  type KanbanLabel,
  type KanbanLabelInput,
  type KanbanList,
  type KanbanTemplate,
} from "@talos/client";

/**
 * Pure rules of the phone's boards (Quadros, docs/adr/doug-0050-boards.md): label colors, what a template sends, where
 * a card can still move, and the words of a due day. The screens give the words; these say what shows where.
 */

/** A label's fill per color, as the web's board paints them. */
export const LABEL_HEX: Record<KanbanColor, string> = {
  gray: "#7d838f",
  red: "#d93a3a",
  orange: "#e8772e",
  yellow: "#d9a406",
  green: "#22a34a",
  teal: "#2bb39a",
  blue: "#2f7fe0",
  purple: "#7b4bd6",
  pink: "#d9468f",
};

/** A label's fill; a color the phone doesn't know yet reads gray. */
export const labelHex = (color: string): string => LABEL_HEX[color as KanbanColor] ?? LABEL_HEX.gray;

/** WCAG's contrast ratio between two #RRGGBB colors. */
export function contrastOf(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** The words on a label's fill: white where it reads at 4.5:1, else near black (yellow, orange, teal). */
export const labelInk = (color: string): string =>
  contrastOf(labelHex(color), "#FFFFFF") >= 4.5 ? "#FFFFFF" : "#111111";

/** A card's labels as the board names them, in the board's order; one the board no longer has is left out. */
export function labelsOn(labelIds: readonly string[], labels: readonly KanbanLabel[]): KanbanLabel[] {
  return labels.filter((l) => labelIds.includes(l.id));
}

/** `ids` with `id` put on, or taken off when it was there. */
export const toggled = (ids: readonly string[], id: string): string[] =>
  ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];

/** Whether two card members are the same one. */
export const sameMember = (a: KanbanAuthor, b: KanbanAuthor) => a.type === b.type && a.id === b.id;

/** The card's members with `who` put on, or taken off when on. */
export const toggledMember = (members: readonly KanbanAuthor[], who: KanbanAuthor): KanbanAuthor[] =>
  members.some((m) => sameMember(m, who)) ? members.filter((m) => !sameMember(m, who)) : [...members, who];

/**
 * What a new board sends from its template: the lists and labels (plus stage metadata and fields for CRM templates)
 * named in the person's language (`word` gives the words of `lists.<key>`, `labels.<key>`, `fields.<key>`, `options.<key>`).
 */
export function templateInput(
  template: KanbanTemplate,
  word: (group: "lists" | "labels" | "fields" | "options", key: string) => string,
): Omit<CreateKanbanBoardInput, "name"> & {
  lists: NonNullable<CreateKanbanBoardInput["lists"]>;
  labels: KanbanLabelInput[];
} {
  const labels = template.labels.map((l) => ({ name: word("labels", l.key), color: l.color }));
  if (!template.kind && !template.fields?.length && !template.listMeta) {
    return {
      lists: template.lists.map((key) => word("lists", key)),
      labels,
    };
  }
  const lists = template.lists.map((key) => {
    const name = word("lists", key);
    const meta = template.listMeta?.[key];
    return meta ? { name, ...meta } : name;
  });
  const fields: KanbanFieldInput[] | undefined = template.fields?.map((f) => ({
    id: f.id,
    name: word("fields", f.key),
    type: f.type,
    ...(f.currency ? { currency: f.currency } : {}),
    ...(f.showOnCard ? { showOnCard: true } : {}),
    ...(f.optionKeys
      ? {
          options: f.optionKeys.map((o) => ({
            id: o.id,
            label: word("options", o.key),
            ...(o.color ? { color: o.color } : {}),
          })),
        }
      : {}),
  }));
  return {
    ...(template.kind ? { kind: template.kind } : {}),
    lists,
    labels,
    ...(fields && fields.length > 0 ? { fields } : {}),
  };
}

/** First currency/number field total for a list column (from server aggregations or cards). */
export function columnTotalsText(board: KanbanBoard, list: KanbanList, locale: string): string | null {
  const numeric = (board.fields ?? []).find((f) => f.type === "currency" || f.type === "number");
  if (!numeric) return null;
  const agg = board.aggregations?.byList[list.id]?.fields[numeric.id];
  let sum = agg?.sum;
  let count = agg?.count;
  if (sum === undefined || count === undefined) {
    let localSum = 0;
    let localCount = 0;
    for (const c of list.cards) {
      if (c.archivedAt) continue;
      const val = c.values?.[numeric.id];
      if (typeof val === "number" && Number.isFinite(val)) {
        localSum += val;
        localCount++;
      }
    }
    sum = localSum;
    count = localCount;
  }
  if (!count) return null;
  return formatFieldValue(numeric, sum, locale);
}

/** Where a card is on its board: its list (and the list's place), its own place there, and how many share it. */
export interface CardPlace {
  listId: string;
  listIndex: number;
  index: number;
  count: number;
}

export function placeOf(board: KanbanBoard | undefined, cardId: string): CardPlace | null {
  for (const [listIndex, list] of (board?.lists ?? []).entries()) {
    const index = list.cards.findIndex((c) => c.id === cardId);
    if (index >= 0) return { listId: list.id, listIndex, index, count: list.cards.length };
  }
  return null;
}

/**
 * The moves a card has in its list, each as the place to send (`position` counts among the others, the card left
 * out, as the server reads it): up and down one, to the top and the bottom. Null where it is already there.
 */
export function cardSteps(place: CardPlace | null): {
  up: number | null;
  down: number | null;
  top: number | null;
  bottom: number | null;
} {
  if (!place) return { up: null, down: null, top: null, bottom: null };
  const last = place.count - 1;
  return {
    up: place.index > 0 ? place.index - 1 : null,
    down: place.index < last ? place.index + 1 : null,
    top: place.index > 0 ? 0 : null,
    bottom: place.index < last ? last : null,
  };
}

/** A list's moves sideways on its board: the place to the left and to the right, null at an end. */
export function listSteps(
  board: KanbanBoard | undefined,
  listId: string,
): { left: number | null; right: number | null } {
  const lists = board?.lists ?? [];
  const at = lists.findIndex((l) => l.id === listId);
  if (at < 0) return { left: null, right: null };
  return { left: at > 0 ? at - 1 : null, right: at < lists.length - 1 ? at + 1 : null };
}

/** Which column is in front for a sideways scroll `x`, `step` apart, held to the `count` columns. */
export function columnAt(x: number, step: number, count: number): number {
  if (count <= 0 || step <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(x / step)));
}

/** The board's columns: as wide as the screen less the margins and a peek at the next one, held between 260 and 400. */
export const COLUMN = { side: 16, gap: 8, peek: 32, min: 260, max: 400 } as const;

export const columnWidth = (screen: number) =>
  Math.round(Math.min(COLUMN.max, Math.max(COLUMN.min, screen - COLUMN.side - COLUMN.gap - COLUMN.peek)));

/** A `YYYY-MM-DD` day as a date in the phone's own day (no time zone shift), or null when it isn't one. */
export function dayDate(day: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** A due day short ("21 de nov."), with the year only when it isn't this year's. */
export function dueText(day: string | null, language: string, now = new Date()): string | null {
  const date = dayDate(day);
  if (!date) return null;
  return new Intl.DateTimeFormat(language, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

/** Comments newest first. */
export const newestFirst = (comments: readonly KanbanComment[]): KanbanComment[] =>
  [...comments].sort((a, b) => b.at - a.at);

/** The author of a comment or a card as the phone's faces take it (a person is a `user` there). */
export const faceOf = (who: KanbanAuthor): { type: "user" | "agent"; id: string } => ({
  type: who.type === "agent" ? "agent" : "user",
  id: who.id,
});

/** A board's or a list's name as typed: trimmed, at most the server's 120. */
export const cleanName = (text: string) => text.trim().slice(0, 120);

/** The boards' screens: `kanban…`, apart from the dashboards' `board…` routes. */
export const kanbanHref = (boardId: string) => `/kanban/${encodeURIComponent(boardId)}`;
export const kanbanCardHref = (boardId: string, cardId: string) =>
  `/kanban/card/${encodeURIComponent(cardId)}?board=${encodeURIComponent(boardId)}`;
