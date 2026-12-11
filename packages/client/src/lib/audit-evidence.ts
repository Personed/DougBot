import { useQuery } from "@tanstack/react-query";
import { useApi } from "../api/context";
import type { EvidenceControl, EvidenceSupport } from "../api/types";

/*
 * Governança › Auditoria (docs/adr/doug-0152-auditable-ai-governance.md, part 3): the control map grouped by how much
 * the product evidences, the period a pack covers and the overview's query, for every app.
 */

/** The groups in the order a reader takes them: what the product proves, what it shares, what is the organization's. */
export const EVIDENCE_SUPPORTS: readonly EvidenceSupport[] = ["product", "shared", "organization"];

/** The control map by support, each group in the map's order; empty groups left out. */
export function evidenceGroups(controls: readonly EvidenceControl[]) {
  return EVIDENCE_SUPPORTS.map((support) => ({
    support,
    controls: controls.filter((c) => c.support === support),
  })).filter((g) => g.controls.length > 0);
}

/** A pack's period, as days (`YYYY-MM-DD`, UTC), `to` included. */
export interface EvidencePeriod {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** The last twelve months up to today: what a yearly audit asks for. */
export function defaultEvidencePeriod(now = new Date()): EvidencePeriod {
  const from = new Date(now);
  from.setUTCFullYear(from.getUTCFullYear() - 1);
  from.setUTCDate(from.getUTCDate() + 1);
  return { from: dayOf(from), to: dayOf(now) };
}

/** Why a period can't be asked for, or null: a day missing or unreadable, an end before the start, or too long. */
export function evidencePeriodProblem(
  period: EvidencePeriod,
  maxDays: number,
): "missing" | "invalid" | "too_long" | null {
  if (!period.from || !period.to) return "missing";
  const from = Date.parse(`${period.from}T00:00:00Z`);
  const to = Date.parse(`${period.to}T00:00:00Z`) + DAY_MS;
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from) return "invalid";
  return to - from > maxDays * DAY_MS ? "too_long" : null;
}

/** The file name the download is saved as. */
export const evidencePackName = (period: EvidencePeriod) => `evidence-${period.from}-${period.to}.zip`;

export const auditEvidenceKey = (orgId: string, locale: string) => ["org", orgId, "audit", "evidence", locale] as const;

/** The control map in the reader's words and the trail's integrity (who may export the audit). */
export function useAuditEvidence(orgId: string, locale: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: auditEvidenceKey(orgId, locale),
    queryFn: () => api.orgs.auditEvidence(orgId, locale),
    enabled,
  });
}
