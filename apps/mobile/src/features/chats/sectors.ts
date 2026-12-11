import { bySector, type Sector, sectorOfTab, sectorsWith } from "@talos/client/lib/lab-list";
import { type LabRow, labKeyOf } from "./lab-list";
import type { ConversationRow } from "./logic";

/*
 * The team's sectors in Conversas (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-09), the web's on the phone: a
 * sector (an agent group, ADR 0083) the person sees an agent of is a chip after Todas and Não lidas, its agents alone;
 * on Todas, under the Doug and the pinned rows, each sector is a part that opens and closes, then "Outras conversas".
 * The rules themselves are the web's (`@talos/client/lib/lab-list`); what is here is how the phone keeps a part open
 * or closed, and what a closed part says. Pure, so it is unit-tested.
 */

/** A team with more agents than this starts with its parts closed, as the web's. */
export const PARTS_OPEN_UP_TO = 12;

/** The part that holds every conversation in no sector ("Outras conversas"). */
export const REST_PART = "lab:rest";

/** A sector's part, as the web's sidebar names it (`group:<id>`). */
export const sectorPart = (sectorId: string) => `group:${sectorId}`;

/** Whether a part is open by default: open while the team is small. */
export const partsOpenByDefault = (agents: number) => agents <= PARTS_OPEN_UP_TO;

/**
 * Whether a part is open, from what the person did (`stored`, `STORED.sectorParts`): closed by them (`<id>`), opened
 * by them where it starts closed (`+<id>`), else `byDefault`. The web's rule (`useSidebarSections`).
 */
export function partOpen(stored: readonly string[], id: string, byDefault: boolean): boolean {
  if (stored.includes(id)) return false;
  return stored.includes(`+${id}`) || byDefault;
}

/** A part opened or closed by a tap. */
export function togglePart(stored: readonly string[], id: string, byDefault: boolean): string[] {
  const open = partOpen(stored, id, byDefault);
  const rest = stored.filter((k) => k !== id && k !== `+${id}`);
  if (open) return [...rest, id];
  return byDefault ? rest : [...rest, `+${id}`];
}

/** "Recolher todos" (`open` false) or "Expandir todos" (true): every part said, whatever its default. */
export function setAllParts(stored: readonly string[], ids: readonly string[], open: boolean): string[] {
  const rest = stored.filter((k) => !ids.some((id) => k === id || k === `+${id}`));
  return [...rest, ...ids.map((id) => (open ? `+${id}` : id))];
}

/**
 * The sectors with an agent the list shows, in the workspace's order: a sector of nobody the person sees has no chip
 * and no part. `rows` are the list's conversations (`useLabSource`).
 */
export function sectorsShown<S extends Sector>(sectors: readonly S[], rows: readonly ConversationRow[]): S[] {
  const keys = rows.flatMap((r) => {
    const key = labKeyOf(r);
    return key ? [{ key, name: "", at: null }] : [];
  });
  return sectorsWith(sectors, keys);
}

/** The sector a chip stands for, among the ones shown; null for Todas, Não lidas, a category, or a sector gone. */
export function openSectorOf<S extends Sector>(tab: string | null, sectors: readonly S[]): S | null {
  const id = tab ? sectorOfTab(tab) : null;
  return id ? (sectors.find((s) => s.id === id) ?? null) : null;
}

/**
 * Todas in parts: each sector with its rows (newest first, as they came), then the rest. Null where the list stays one
 * list: no sector has a row in it.
 */
export function labParts<S extends Sector>(
  rows: readonly LabRow[],
  sectors: readonly S[],
): { sectors: { sector: S; rows: LabRow[] }[]; rest: LabRow[] } | null {
  const grouped = bySector(rows, sectors);
  return grouped.sectors.length > 0 ? grouped : null;
}

/** What a closed part's head says: how many messages wait in it, whether one calls on the person, who of it works now. */
export function partSummary(
  rows: readonly LabRow[],
  atWork: ReadonlySet<string>,
): { unread: number; mention: boolean; working: string[] } {
  let unread = 0;
  let mention = false;
  const working: string[] = [];
  for (const { row } of rows) {
    unread += row.unread;
    if (row.kind === "channel" && row.unread > 0 && row.mentions > 0) mention = true;
    if (row.kind === "dm" && row.with.type === "agent" && atWork.has(row.with.id)) working.push(row.with.id);
  }
  return { unread, mention, working };
}
