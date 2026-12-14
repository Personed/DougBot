import type {
  KanbanBoard,
  KanbanBoardKind,
  KanbanCard,
  KanbanCardPatch,
  KanbanColor,
  KanbanFieldDef,
  KanbanFieldInput,
  KanbanList,
  KanbanStageKind,
} from "./types";

/**
 * Pure rules of boards & flexible CRM (docs/adr/doug-0050-boards.md, doug-0088).
 */

export type KanbanTemplateId = "schedule" | "actions" | "content" | "sales_crm" | "onboarding" | "support" | "blank";

export interface KanbanTemplateListMeta {
  stageKind?: KanbanStageKind;
  staleAfterHours?: number;
  wipLimit?: number;
}

export interface KanbanTemplateField {
  key: string;
  id: string;
  type: KanbanFieldDef["type"];
  currency?: string;
  showOnCard?: boolean;
  optionKeys?: { id: string; key: string; color?: KanbanColor }[];
}

export interface KanbanTemplate {
  id: KanbanTemplateId;
  kind?: KanbanBoardKind;
  /** Keys of its lists, in order. */
  lists: readonly string[];
  /** Stage metadata for CRM/workflow templates. */
  listMeta?: Record<string, KanbanTemplateListMeta>;
  /** Keys of its labels and their colors. */
  labels: readonly { key: string; color: KanbanColor }[];
  /** Custom fields preconfigured for CRM/workflow templates. */
  fields?: readonly KanbanTemplateField[];
}

export const KANBAN_TEMPLATES: readonly KanbanTemplate[] = [
  {
    id: "sales_crm",
    kind: "crm",
    lists: ["lead", "qualification", "proposal", "negotiation", "won", "lost"],
    listMeta: {
      lead: { stageKind: "open", staleAfterHours: 72 },
      qualification: { stageKind: "open", staleAfterHours: 96 },
      proposal: { stageKind: "open", staleAfterHours: 120 },
      negotiation: { stageKind: "open", staleAfterHours: 120 },
      won: { stageKind: "won" },
      lost: { stageKind: "lost" },
    },
    labels: [
      { key: "inbound", color: "blue" },
      { key: "outbound", color: "purple" },
      { key: "urgent", color: "red" },
    ],
    fields: [
      { key: "value", id: "value", type: "currency", currency: "BRL", showOnCard: true },
      {
        key: "source",
        id: "source",
        type: "select",
        showOnCard: true,
        optionKeys: [
          { id: "whatsapp", key: "whatsapp", color: "green" },
          { id: "referral", key: "referral", color: "blue" },
          { id: "website", key: "website", color: "purple" },
          { id: "outbound", key: "outbound", color: "orange" },
        ],
      },
      { key: "next_step", id: "next_step", type: "text" },
      {
        key: "temperature",
        id: "temperature",
        type: "select",
        showOnCard: true,
        optionKeys: [
          { id: "hot", key: "hot", color: "red" },
          { id: "warm", key: "warm", color: "yellow" },
          { id: "cold", key: "cold", color: "blue" },
        ],
      },
    ],
  },
  {
    id: "onboarding",
    kind: "crm",
    lists: ["new_client", "kickoff", "implementation", "go_live", "paused"],
    listMeta: {
      new_client: { stageKind: "open", staleAfterHours: 48 },
      kickoff: { stageKind: "open", staleAfterHours: 72 },
      implementation: { stageKind: "open", staleAfterHours: 168 },
      go_live: { stageKind: "won" },
      paused: { stageKind: "lost" },
    },
    labels: [
      { key: "vip", color: "purple" },
      { key: "blocked", color: "red" },
    ],
    fields: [
      {
        key: "plan",
        id: "plan",
        type: "select",
        showOnCard: true,
        optionKeys: [
          { id: "starter", key: "starter", color: "gray" },
          { id: "pro", key: "pro", color: "blue" },
          { id: "enterprise", key: "enterprise", color: "purple" },
        ],
      },
      { key: "mrr", id: "mrr", type: "currency", currency: "BRL", showOnCard: true },
      { key: "target_date", id: "target_date", type: "date", showOnCard: true },
    ],
  },
  {
    id: "support",
    kind: "crm",
    lists: ["triage", "in_progress", "waiting_customer", "resolved", "closed"],
    listMeta: {
      triage: { stageKind: "open", staleAfterHours: 24 },
      in_progress: { stageKind: "open", staleAfterHours: 48 },
      waiting_customer: { stageKind: "open", staleAfterHours: 96 },
      resolved: { stageKind: "won" },
      closed: { stageKind: "lost" },
    },
    labels: [
      { key: "bug", color: "red" },
      { key: "question", color: "blue" },
      { key: "request", color: "teal" },
    ],
    fields: [
      {
        key: "priority",
        id: "priority",
        type: "select",
        showOnCard: true,
        optionKeys: [
          { id: "low", key: "low", color: "gray" },
          { id: "medium", key: "medium", color: "yellow" },
          { id: "high", key: "high", color: "red" },
        ],
      },
      {
        key: "channel",
        id: "channel",
        type: "select",
        optionKeys: [
          { id: "whatsapp", key: "whatsapp", color: "green" },
          { id: "email", key: "email", color: "blue" },
          { id: "app", key: "app", color: "purple" },
        ],
      },
      { key: "sla", id: "sla", type: "datetime", showOnCard: true },
    ],
  },
  {
    id: "schedule",
    lists: ["week1", "week2", "week3", "week4"],
    labels: [
      { key: "priority", color: "red" },
      { key: "meeting", color: "blue" },
      { key: "delivery", color: "green" },
    ],
  },
  {
    id: "actions",
    lists: ["todo", "doing", "done"],
    labels: [
      { key: "urgent", color: "red" },
      { key: "waiting", color: "yellow" },
    ],
  },
  {
    id: "content",
    lists: ["ideas", "making", "approval", "scheduled", "posted"],
    labels: [
      { key: "reel", color: "purple" },
      { key: "carousel", color: "blue" },
      { key: "story", color: "orange" },
    ],
  },
  { id: "blank", lists: [], labels: [] },
];

/** Build translated `CreateKanbanBoardInput` payload from a template. Keeps legacy templates concise. */
export function buildBoardFromTemplate(template: KanbanTemplate, name: string, t: (key: string) => string) {
  const baseLists = template.lists.map((k) => t(`kanban.templates.${template.id}.lists.${k}`));
  const labels = template.labels.map((l) => ({
    name: t(`kanban.templates.${template.id}.labels.${l.key}`),
    color: l.color,
  }));

  if (!template.kind && !template.fields?.length && !template.listMeta) {
    return { name, lists: baseLists, labels };
  }

  const lists = template.lists.map((k, idx) => {
    const label = baseLists[idx] ?? k;
    const meta = template.listMeta?.[k];
    return meta ? { name: label, ...meta } : label;
  });

  const fields: KanbanFieldInput[] | undefined = template.fields?.map((f) => ({
    id: f.id,
    name: t(`kanban.templates.${template.id}.fields.${f.key}`),
    type: f.type,
    ...(f.currency ? { currency: f.currency } : {}),
    ...(f.showOnCard ? { showOnCard: true } : {}),
    ...(f.optionKeys
      ? {
          options: f.optionKeys.map((o) => ({
            id: o.id,
            label: t(`kanban.templates.${template.id}.options.${o.key}`),
            ...(o.color ? { color: o.color } : {}),
          })),
        }
      : {}),
  }));

  return {
    name,
    kind: template.kind,
    lists,
    labels,
    ...(fields && fields.length > 0 ? { fields } : {}),
  };
}

export function isCardStale(
  card: Pick<KanbanCard, "stageEnteredAt" | "done" | "archivedAt">,
  list: Pick<KanbanList, "staleAfterHours" | "stageKind">,
  nowMs = Date.now(),
): boolean {
  if (card.archivedAt || card.done) return false;
  if (list.stageKind === "won" || list.stageKind === "lost") return false;
  if (!list.staleAfterHours || list.staleAfterHours <= 0 || !card.stageEnteredAt) return false;
  const entered = Date.parse(card.stageEnteredAt);
  if (Number.isNaN(entered)) return false;
  return nowMs - entered > list.staleAfterHours * 3_600_000;
}

export function formatFieldValue(field: KanbanFieldDef, value: unknown, locale = "pt-BR"): string {
  if (value === null || value === undefined || value === "") return "";
  switch (field.type) {
    case "currency": {
      if (typeof value !== "number" || !Number.isFinite(value)) return String(value);
      try {
        return new Intl.NumberFormat(locale, {
          style: "currency",
          currency: field.currency || "BRL",
          maximumFractionDigits: 2,
        }).format(value);
      } catch {
        return `${field.currency || "BRL"} ${value.toFixed(2)}`;
      }
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return String(value);
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
    }
    case "select": {
      const opt = field.options?.find((o) => o.id === value);
      return opt ? opt.label : String(value);
    }
    case "multi_select": {
      if (!Array.isArray(value)) return String(value);
      const map = new Map(field.options?.map((o) => [o.id, o.label]) ?? []);
      return value.map((v) => map.get(String(v)) ?? String(v)).join(", ");
    }
    case "checkbox":
      return value === true ? "✓" : "—";
    case "datetime": {
      const d = new Date(String(value));
      return Number.isNaN(d.getTime())
        ? String(value)
        : d.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
    }
    case "date": {
      const s = String(value);
      const parts = s.split("-");
      return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : s;
    }
    default:
      return String(value);
  }
}

const renumber = <T extends { position: number }>(items: T[]): T[] => items.map((i, position) => ({ ...i, position }));

/** The board with one card placed at `listId` and `index` (the end when absent). */
export function moveCardIn(board: KanbanBoard, cardId: string, listId: string, index?: number): KanbanBoard {
  const card = cardOf(board, cardId);
  if (!card) return board;
  const stageChanged = card.listId !== listId;
  const moved: KanbanCard = {
    ...card,
    listId,
    ...(stageChanged && { stageEnteredAt: new Date().toISOString() }),
  };
  return {
    ...board,
    lists: board.lists.map((l) => {
      const rest = l.cards.filter((c) => c.id !== cardId);
      if (l.id !== listId) return { ...l, cards: renumber(rest) };
      const at = index === undefined ? rest.length : Math.max(0, Math.min(rest.length, index));
      return { ...l, cards: renumber([...rest.slice(0, at), moved, ...rest.slice(at)]) };
    }),
  };
}

/** The board with one list moved to `index`. */
export function moveListIn(board: KanbanBoard, listId: string, index: number): KanbanBoard {
  const list = board.lists.find((l) => l.id === listId);
  if (!list) return board;
  const rest = board.lists.filter((l) => l.id !== listId);
  const at = Math.max(0, Math.min(rest.length, index));
  return { ...board, lists: renumber([...rest.slice(0, at), list, ...rest.slice(at)]) };
}

/** The board with a card's fields changed in place (a move goes through `moveCardIn`). */
export function patchCardIn(board: KanbanBoard, cardId: string, patch: KanbanCardPatch): KanbanBoard {
  const { listId, position, checklist, values, archived, ...rest } = patch;
  let next: KanbanBoard = {
    ...board,
    lists: board.lists.map((l) => ({
      ...l,
      cards: l.cards
        .filter((c) => !(c.id === cardId && archived === true))
        .map((c) =>
          c.id === cardId
            ? {
                ...c,
                ...rest,
                ...(values !== undefined && { values: { ...(c.values ?? {}), ...values } }),
                ...(archived === false && { archivedAt: null }),
                ...(checklist && {
                  checklist: checklist.map((i, n) => ({ id: i.id ?? `new-${n}`, text: i.text, done: i.done === true })),
                }),
              }
            : c,
        ),
    })),
  };
  if (listId !== undefined || position !== undefined) {
    const current = board.lists.find((l) => l.cards.some((c) => c.id === cardId));
    next = moveCardIn(next, cardId, listId ?? current?.id ?? "", position);
  }
  return next;
}

/** A card wherever it is on the board. */
export function cardOf(board: KanbanBoard | undefined, cardId: string): KanbanCard | undefined {
  for (const l of board?.lists ?? []) {
    const card = l.cards.find((c) => c.id === cardId);
    if (card) return card;
  }
  return undefined;
}

/** "3/5" of a checklist, or null when it has none. */
export function checklistCount(card: Pick<KanbanCard, "checklist">): { done: number; total: number } | null {
  if (!card.checklist.length) return null;
  return { done: card.checklist.filter((i) => i.done).length, total: card.checklist.length };
}

/** Whether a due day is past (`late`), today or tomorrow (`soon`), in the viewer's own day. */
export function dueState(due: string | null, done: boolean, now = new Date()): "late" | "soon" | "later" | null {
  if (!due) return null;
  if (done) return "later";
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const next = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
  if (due < today) return "late";
  if (due === today || due === next) return "soon";
  return "later";
}
