/**
 * A spreadsheet's preview read as a short list, for the card a message shows: the header row's names, then each row as
 * its label (a short first column, such as a priority or a status), its main words and the rest of its cells. The
 * apps lay it out as a table while the card is wide and as one line per row with the rest under it while it is
 * narrow, so the words are read whole instead of cut by a grid drawn small.
 */
import { PREVIEW_ROWS, type SheetPreview } from "./preview";

export type SheetAlign = "l" | "c" | "r";

/** How a label reads: done, needs attention, late or urgent, or nothing in particular. */
export type SheetTone = "ok" | "warn" | "danger" | "plain";

export interface SheetListRow {
  /** The short first column, shown as a label; empty when the sheet has none. */
  lead: string;
  leadTone: SheetTone;
  main: string;
  mainAlign: SheetAlign;
  /** The other cells, in their columns' order (empty strings kept, so they line up under the header). */
  rest: string[];
  restAlign: SheetAlign[];
}

export interface SheetList {
  /** The names over the columns (label, main, then the rest), when the first row is a header. */
  header: { lead: string; main: string; rest: string[] } | null;
  /** Whether the first column is read as a label. */
  hasLead: boolean;
  rows: SheetListRow[];
  /** Rows the card leaves out: a count, or `atLeast` when the preview stopped before the sheet did. */
  more: { count: number; atLeast: boolean };
}

/** The longest a first column's words may be to be read as a label. */
const LEAD_CHARS = 16;

/** Words of a label that read as done, as urgent and as needing attention (Portuguese, English and Spanish). */
const TONES: [SheetTone, RegExp][] = [
  [
    "ok",
    /^(ok|pronto|pronta|feito|feita|conclu[ií]d[oa]|entregue|aprovad[oa]|pago|paga|done|ready|complete|completed|approved|paid|listo|lista|hecho|completad[oa])$/i,
  ],
  ["danger", /^(urgente|atrasad[oa]|cr[ií]tic[oa]|bloquead[oa]|urgent|late|overdue|critical|blocked)$/i],
  ["warn", /^(hoje|pendente|em andamento|aguardando|today|pending|in progress|waiting|hoy|pendiente)$/i],
];

export function sheetTone(text: string): SheetTone {
  const words = text.trim();
  for (const [tone, re] of TONES) if (re.test(words)) return tone;
  return "plain";
}

/**
 * The preview as a list of at most `max` rows. Rows and columns with nothing in them are left out; a first row all in
 * bold, with rows under it, is the header.
 */
export function sheetList(preview: SheetPreview, max: number): SheetList {
  const grid = preview.rows ?? [];
  const width = Math.max(0, ...grid.map((r) => r.length));
  const cols = Array.from({ length: width }, (_, c) => c).filter((c) => grid.some((r) => (r[c] ?? "").trim() !== ""));
  const lines = grid
    .map((r, i) => ({ i, cells: cols.map((c) => (r[c] ?? "").trim()) }))
    .filter((l) => l.cells.some((t) => t !== ""));
  const alignOf = (i: number, k: number): SheetAlign => preview.align?.[i]?.[cols[k] ?? 0] ?? "l";

  const first = lines[0];
  const isHeader =
    first !== undefined &&
    lines.length > 1 &&
    first.cells.every((t, k) => t === "" || preview.bold?.[first.i]?.[cols[k] ?? 0] === true);
  const body = isHeader ? lines.slice(1) : lines;

  const leads = body.map((l) => l.cells[0] ?? "");
  const hasLead =
    cols.length >= 2 &&
    body.length > 0 &&
    leads.every((t) => t.length <= LEAD_CHARS) &&
    body.every((l) => alignOf(l.i, 0) !== "r") &&
    (new Set(leads).size < leads.length || body.length <= 2);
  const mainAt = hasLead ? 1 : 0;

  const rows = body.slice(0, max).map((l) => ({
    lead: hasLead ? (l.cells[0] ?? "") : "",
    leadTone: hasLead ? sheetTone(l.cells[0] ?? "") : ("plain" as SheetTone),
    main: l.cells[mainAt] ?? "",
    mainAlign: alignOf(l.i, mainAt),
    rest: l.cells.slice(mainAt + 1),
    restAlign: l.cells.slice(mainAt + 1).map((_, k) => alignOf(l.i, mainAt + 1 + k)),
  }));

  const header =
    isHeader && first
      ? {
          lead: hasLead ? (first.cells[0] ?? "") : "",
          main: first.cells[mainAt] ?? "",
          rest: first.cells.slice(mainAt + 1),
        }
      : null;
  const shown = rows.length + (header ? 1 : 0);
  const filled = preview.filled;
  const more =
    filled !== undefined
      ? { count: Math.max(0, filled - shown), atLeast: false }
      : { count: Math.max(0, lines.length - shown), atLeast: grid.length >= PREVIEW_ROWS };
  return { header, hasLead, rows, more };
}
