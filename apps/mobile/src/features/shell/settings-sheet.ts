import type { OrgSummary } from "@talos/client";
import { showsAdvanced } from "@talos/client/lib/simple-mode";

/**
 * The settings sheet's rules (rule 4 of the redesign), pure so they are unit-tested. The workspace's simple sections
 * are the sheet's "Pessoas e agentes", "Apps conectados" and "IA e plano" (`members`, `connectors`, `usage`); "Sua
 * conta" and "Geral" are the sheet's own rows. Only the sections this person may open show.
 */
export const SHEET_SECTIONS = ["members", "connectors", "usage"] as const;

export function sheetSections<T extends { id: string }>(main: readonly T[]): T[] {
  return SHEET_SECTIONS.flatMap((id) => main.filter((s) => s.id === id));
}

/**
 * The workspace's settings screen lists the sheet's sections with Governança after "Pessoas e agentes"
 * (docs/adr/doug-0136-guardrails-and-governance.md, the shared `SIMPLE_SETTINGS` order), for who may open it. The sheet
 * itself keeps its three.
 */
export const SCREEN_SECTIONS = ["members", "governance", "connectors", "usage"] as const;

export function screenSections<T extends { id: string }>(main: readonly T[]): T[] {
  return SCREEN_SECTIONS.flatMap((id) => main.filter((s) => s.id === id));
}

/** Each listed section's name: the sheet's words, and Governança the settings entry's (`places.settings.entry`). */
export const screenSectionLabelKey = (id: string) =>
  id === "governance" ? "places.settings.entry.governance" : `mobile.vidro.sheet.${id}`;

/** "Desenvolvedor" shows while Modo Dev is on (`chatPrefs.advanced`), and always on a server that can't keep it. */
export const devSectionShown = (org: Pick<OrgSummary, "chatPrefs"> | null | undefined) => showsAdvanced(org);
