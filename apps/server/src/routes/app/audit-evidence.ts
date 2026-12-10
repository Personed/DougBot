import { recordAudit } from "@dougbot/engine/audit";
import { auditSigningKey } from "@dougbot/engine/audit-chain";
import { CONTROLS, controlLocale, type EvidenceKey } from "@dougbot/engine/audit-evidence/controls";
import { governanceEvidenceSources } from "@dougbot/engine/audit-evidence/governance";
import {
  buildEvidencePack,
  EVIDENCE_FILES,
  EVIDENCE_MAX_DAYS,
  evidenceRangeProblem,
} from "@dougbot/engine/audit-evidence/pack";
import {
  availableSources,
  createEvidenceSources,
  type EvidenceSources,
  type PluggableSource,
} from "@dougbot/engine/audit-evidence/sources";
import { ValidationError } from "@dougbot/engine/errors";
import { getOrganization, requirePermission } from "@dougbot/engine/organizations";
import { createRoute, z } from "@hono/zod-openapi";
import { type AppDeps, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

/*
 * Evidence on one click (docs/adr/doug-0152-auditable-ai-governance.md, part 3): the control map with what this
 * server can show, and the evidence pack as a ZIP. Who may export the audit (`view_audit`) does both; each download
 * is an audit row.
 */

const tags = ["Audit"];

/**
 * The sources a reader's pack is built from: the trail and the histories (part 3), the chain checked and the manifest
 * signed with the server's checkpoint key (part 1), and the AI governance records as the hub shows them to the reader
 * (part 2).
 */
export function evidenceSourcesFor(deps: AppDeps, actorId: string): EvidenceSources {
  const { keyWrapper, legacyKeyWrappers } = deps.adapters;
  let key: ReturnType<typeof auditSigningKey> | undefined;
  const signingKey = () => {
    key ??= auditSigningKey(deps.db, { keyWrapper, keyWrappers: [keyWrapper, ...legacyKeyWrappers] });
    return key;
  };
  return createEvidenceSources(deps.db, { actorId }, governanceEvidenceSources(deps.db, { actorId, signingKey }));
}

/** The pluggable sources as the evidence they fill. */
const SOURCE_EVIDENCE: Record<PluggableSource, EvidenceKey> = {
  integrity: "audit-integrity",
  inventory: "inventory",
  impactAssessments: "impact-assessments",
  accessReviews: "access-reviews",
  oversight: "oversight",
  providerDataFlows: "provider-data-flows",
  incidents: "incidents",
};

const EvidenceControl = z
  .object({
    standard: z.string(),
    id: z.string(),
    title: z.string().openapi({ description: "The standard's own title, in English." }),
    support: z.enum(["product", "shared", "organization"]),
    evidence: z.array(z.string()).openapi({ description: "The pack's files that evidence it." }),
    how: z.string(),
    orgDuty: z.string().nullable(),
    evidenced: z.boolean().openapi({ description: "Every file it points at is filled on this server." }),
  })
  .openapi("EvidenceControl");

const Integrity = z
  .object({
    available: z.boolean(),
    ok: z.boolean().optional(),
    checked: z.number().int().optional(),
    headSeq: z.number().int().nullable().optional(),
    headHash: z.string().nullable().optional(),
    firstBreak: z.object({ seq: z.number().int(), why: z.string() }).optional(),
    checkpoints: z.array(z.object({ seq: z.number().int(), ok: z.boolean(), signedAt: z.string() })).optional(),
    unchained: z
      .number()
      .int()
      .optional()
      .openapi({ description: "Rows not chained yet (the next tick chains them)." }),
    publicKey: z.string().nullable().optional().openapi({ description: "The key checkpoints are checked with (PEM)." }),
  })
  .openapi("EvidenceIntegrity");

const EvidenceOverview = z
  .object({
    controls: z.array(EvidenceControl),
    integrity: Integrity,
    unavailable: z.array(z.string()).openapi({ description: "The pack's files this server can't fill yet." }),
    maxDays: z.number().int(),
  })
  .openapi("AuditEvidence");

const Locale = z.string().max(20).optional().openapi({ description: "`pt-BR` for Portuguese; anything else English." });

/** A day or a moment; a bare `to` date takes that whole day (UTC). */
function momentOf(value: string, end: boolean): Date {
  const bare = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const at = new Date(bare ? `${value}T00:00:00.000Z` : value);
  return bare && end ? new Date(at.getTime() + 86_400_000) : at;
}

export function auditEvidenceRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/audit/evidence",
      tags,
      security,
      summary: "The ISO/IEC 42001 control map with what this server evidences, and the trail's integrity",
      request: { params: OrgParams, query: z.object({ locale: Locale }) },
      responses: { 200: json(EvidenceOverview), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const user = c.get("user");
      await requirePermission(db, user.id, orgId, "view_audit");
      const lang = controlLocale(c.req.valid("query").locale ?? "en");
      const sources = evidenceSourcesFor(deps, user.id);
      const has = availableSources(sources);
      const missing = (Object.keys(SOURCE_EVIDENCE) as PluggableSource[])
        .filter((s) => !has[s])
        .map((s) => SOURCE_EVIDENCE[s]);
      return c.json(
        {
          controls: CONTROLS.map((ctl) => ({
            standard: ctl.standard,
            id: ctl.id,
            title: ctl.title,
            support: ctl.support,
            evidence: ctl.evidence.map((k) => EVIDENCE_FILES[k]),
            how: ctl.how[lang],
            orgDuty: ctl.orgDuty?.[lang] ?? null,
            evidenced: ctl.evidence.length > 0 && ctl.evidence.every((k) => !missing.includes(k)),
          })),
          integrity: await sources.integrity(orgId),
          unavailable: missing.map((k) => EVIDENCE_FILES[k]),
          maxDays: EVIDENCE_MAX_DAYS,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/audit/evidence-pack",
      tags,
      security,
      summary: "The evidence pack for a period: a ZIP with a manifest of hashes and its signature",
      request: {
        params: OrgParams,
        query: z.object({
          from: z.string().min(10).max(40).openapi({ description: "ISO date or moment, inclusive." }),
          to: z.string().min(10).max(40).openapi({ description: "ISO date (the whole day) or moment." }),
          locale: Locale,
        }),
      },
      responses: {
        200: {
          description: `The ZIP (\`Content-Disposition: attachment\`), at most ${EVIDENCE_MAX_DAYS} days.`,
          content: { "application/zip": { schema: z.string().openapi({ format: "binary" }) } },
        },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { from, to, locale } = c.req.valid("query");
      const user = c.get("user");
      await requirePermission(db, user.id, orgId, "view_audit");
      const range = { from: momentOf(from, false), to: momentOf(to, true) };
      const problem = evidenceRangeProblem(range);
      if (problem === "too_long") {
        throw new ValidationError(`At most ${EVIDENCE_MAX_DAYS} days per pack`, "evidence.range_too_long", {
          max: EVIDENCE_MAX_DAYS,
        });
      }
      if (problem) throw new ValidationError("Give a period that ends after it starts", "evidence.range_invalid");
      const org = await getOrganization(db, orgId);
      const pack = await buildEvidencePack(evidenceSourcesFor(deps, user.id), orgId, range, locale ?? "en", {
        generatedBy: { id: user.id, name: user.name },
        orgName: org?.name ?? null,
      });
      await recordAudit(db, {
        orgId,
        actor: { type: "person", id: user.id },
        action: "audit.evidence_pack",
        target: { type: "organization", id: orgId },
        details: {
          from: range.from.toISOString(),
          to: range.to.toISOString(),
          manifestSha256: pack.manifestSha256,
          signed: pack.signed,
          ...(pack.trailTruncated ? { trailTruncated: true } : {}),
        },
      });
      return c.body(pack.bytes as Uint8Array<ArrayBuffer>, 200, {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${pack.filename}"`,
        "Cache-Control": "no-store",
      });
    },
  );

  return app;
}
