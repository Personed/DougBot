import { and, asc, type Database, eq, gte, inArray, lt, schema } from "@talos/db";
import {
  aiInventory,
  getAccessReview,
  humanOversight,
  listAccessReviews,
  listAiIncidents,
  monthKey,
  OVERSIGHT_MONTHS_MAX,
  providerDataFlows,
  requireGovernanceReader,
  reviewDueAt,
  scoreImpactAssessment,
} from "../ai-governance";
import { type AuditSigningKey, verifyAuditChain } from "../audit-chain";
import type { EvidenceRange, EvidenceSignature, EvidenceSources } from "./sources";

/*
 * The evidence pack's sources from parts 1 and 2 of docs/adr/doug-0152-auditable-ai-governance.md, for one reader:
 * the chain checked with this server's checkpoint key, the manifest signed with that key, and the AI management
 * system's records as the governance hub shows them to that reader (who exports the audit reads the hub,
 * `canAccessGovernance`).
 */

/** The months (`2026-12`, UTC) a period touches, `to` exclusive. */
export function monthsOf(range: EvidenceRange): string[] {
  const out: string[] = [];
  const last = new Date(range.to.getTime() - 1);
  const at = new Date(Date.UTC(range.from.getUTCFullYear(), range.from.getUTCMonth(), 1));
  while (at <= last) {
    out.push(monthKey(at));
    at.setUTCMonth(at.getUTCMonth() + 1);
  }
  return out;
}

/** How many months back from `now`'s the monthly readers must look to reach the period's first, within their cap. */
const monthsBack = (range: EvidenceRange, now: Date) => {
  const n =
    (now.getUTCFullYear() - range.from.getUTCFullYear()) * 12 + (now.getUTCMonth() - range.from.getUTCMonth()) + 1;
  return Math.min(Math.max(n, 1), OVERSIGHT_MONTHS_MAX);
};

/** An access review open at some moment of the period. */
const overlaps = (r: { openedAt: string; closedAt: string | null }, range: EvidenceRange) =>
  new Date(r.openedAt) < range.to && (r.closedAt === null || new Date(r.closedAt) >= range.from);

export const DATA_FLOWS_NOTE =
  "The data classes are what the agents that used each provider can reach through their connections and tools, " +
  "not a reading of what their calls held.";

/** Signs with the server's audit key (Ed25519): the manifest's UTF-8 text as the key signs a checkpoint's. */
export function signerOf(key: () => Promise<AuditSigningKey>): EvidenceSources["sign"] {
  return async (bytes): Promise<EvidenceSignature> => {
    const k = await key();
    return {
      algorithm: "ed25519",
      signature: k.sign(new TextDecoder().decode(bytes)),
      keyId: k.keyId,
      publicKey: k.publicKey,
    };
  };
}

export function governanceEvidenceSources(
  db: Database,
  ctx: { actorId: string; signingKey: () => Promise<AuditSigningKey>; now?: () => Date },
): Pick<
  EvidenceSources,
  | "integrity"
  | "inventory"
  | "impactAssessments"
  | "accessReviews"
  | "oversight"
  | "providerDataFlows"
  | "incidents"
  | "sign"
> {
  const { actorId } = ctx;
  const now = () => ctx.now?.() ?? new Date();
  // The agents this reader sees, asked once per pack: the assessments are theirs.
  const inventories = new Map<string, ReturnType<typeof aiInventory>>();
  const seenIn = (orgId: string) => {
    let read = inventories.get(orgId);
    if (!read) {
      read = aiInventory(db, actorId, orgId, now());
      inventories.set(orgId, read);
    }
    return read;
  };
  return {
    integrity: async (orgId) => {
      await requireGovernanceReader(db, actorId, orgId);
      const key = await ctx.signingKey();
      return { available: true, ...(await verifyAuditChain(db, orgId, {}, { publicKey: key.publicKey })) };
    },
    inventory: async (orgId) => ({ available: true, agents: await seenIn(orgId) }),
    impactAssessments: async (orgId, range) => {
      const ids = (await seenIn(orgId)).map((a) => a.agentId);
      const { aiImpactAssessments: t } = schema;
      const rows = ids.length
        ? await db
            .select()
            .from(t)
            .where(
              and(
                eq(t.orgId, orgId),
                inArray(t.agentId, ids),
                gte(t.assessedAt, range.from),
                lt(t.assessedAt, range.to),
              ),
            )
            .orderBy(asc(t.assessedAt), asc(t.id))
        : [];
      return {
        available: true,
        assessments: rows.map((r) => ({
          id: r.id,
          agentId: r.agentId,
          answers: r.answers,
          riskTier: r.riskTier,
          score: scoreImpactAssessment(r.answers).score,
          reviewEveryDays: r.reviewEveryDays,
          assessedBy: r.assessedBy,
          assessedAt: r.assessedAt.toISOString(),
          reviewDueAt: reviewDueAt(r).toISOString(),
        })),
      };
    },
    accessReviews: async (orgId, range) => {
      const summaries = (await listAccessReviews(db, actorId, orgId)).filter((r) => overlaps(r, range));
      const reviews = [];
      for (const s of summaries.reverse()) {
        const detail = await getAccessReview(db, actorId, orgId, s.id);
        reviews.push({
          review: detail.review,
          items: detail.items.map(({ canDecide, cuttable, currentlyGranted, ...item }) => item),
        });
      }
      return { available: true, reviews };
    },
    oversight: async (orgId, range) => {
      const months = monthsOf(range);
      const o = await humanOversight(db, actorId, orgId, { months: monthsBack(range, now()) }, now());
      return {
        available: true,
        ...o,
        months: o.months.filter((m) => months.includes(m)),
        rows: o.rows.filter((r) => months.includes(r.month)),
      };
    },
    providerDataFlows: async (orgId, range) => {
      const months = monthsOf(range);
      const f = await providerDataFlows(db, actorId, orgId, { months: monthsBack(range, now()) }, now());
      return {
        available: true,
        note: DATA_FLOWS_NOTE,
        months: f.months.filter((m) => months.includes(m)),
        flows: f.flows.filter((r) => months.includes(r.month)),
      };
    },
    incidents: async (orgId) => ({ available: true, incidents: await listAiIncidents(db, actorId, orgId) }),
    sign: signerOf(ctx.signingKey),
  };
}
