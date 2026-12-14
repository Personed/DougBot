/**
 * An element or region on the person's screen pointed at from the desktop floating overlay.
 * The server keeps it as `meta.screen`.
 */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScreenRefItem {
  app: string;
  bundleId?: string;
  windowTitle?: string;
  role?: string;
  label?: string;
  text?: string;
  selection?: string;
  surroundingText?: string;
  rect?: ScreenRect;
}

export interface ScreenRef extends ScreenRefItem {
  items?: ScreenRefItem[];
}

const nonEmpty = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  return v ? v.slice(0, max) : undefined;
};

function parseItem(raw: unknown): ScreenRefItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const app = nonEmpty(s.app, 120);
  if (!app) return null;
  const bundleId = nonEmpty(s.bundleId, 200);
  const windowTitle = nonEmpty(s.windowTitle, 300);
  const role = nonEmpty(s.role, 80);
  const label = nonEmpty(s.label, 300);
  const text = nonEmpty(s.text, 8_000);
  const selection = nonEmpty(s.selection, 4_000);
  const surroundingText = nonEmpty(s.surroundingText, 8_000);
  return {
    app,
    ...(bundleId ? { bundleId } : {}),
    ...(windowTitle ? { windowTitle } : {}),
    ...(role ? { role } : {}),
    ...(label ? { label } : {}),
    ...(text ? { text } : {}),
    ...(selection ? { selection } : {}),
    ...(surroundingText ? { surroundingText } : {}),
  };
}

/** `meta.screen` read back, or null. */
export function screenRefOf(meta: Record<string, unknown> | null | undefined): ScreenRef | null {
  const raw = meta?.screen;
  const base = parseItem(raw);
  if (!base || !raw || typeof raw !== "object") return null;
  const rawItems = (raw as Record<string, unknown>).items;
  const items = Array.isArray(rawItems)
    ? rawItems
        .slice(0, 5)
        .map(parseItem)
        .filter((x): x is ScreenRefItem => x !== null)
    : [];
  return {
    ...base,
    ...(items.length > 0 ? { items } : {}),
  };
}

/** Short single-line snippet for chips and message badges. */
export function screenSnippet(ref: ScreenRef, max = 64): string {
  const raw = ref.selection || ref.label || ref.text || ref.windowTitle || "";
  const flat = raw.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
