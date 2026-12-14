import { and, type Database, eq, inArray, schema } from "@talos/db";
import bigtableHtml from "./starters/bigtable.html" with { type: "text" };
import cohortsHtml from "./starters/cohorts.html" with { type: "text" };
import fleetHtml from "./starters/fleet.html" with { type: "text" };
import ledgerHtml from "./starters/ledger.html" with { type: "text" };

const { localApps, localAppVersions, localAppRemovedStarters } = schema;

/**
 * Built-in starter sample Mini-Apps seeded once per workspace and remembered permanently if removed.
 * Adapted from OpenMausBot (`server/local-apps/starters.ts`, Copyright 2026 Milind Soni and OpenMausBot contributors,
 * Apache-2.0).
 */

export interface StarterAppDef {
  id: string;
  name: string;
  description: string;
  html: string;
}

// Bun types `.html` imports as HTMLBundle in TS; `with { type: "text" }` evaluates to string at runtime.
const htmlText = (mod: unknown) => String(mod);

export const STARTER_APPS: readonly StarterAppDef[] = [
  {
    id: "la_starter_ledger__",
    name: "Ledger",
    description: "Interactive financial ledger with filters and balance views",
    html: htmlText(ledgerHtml),
  },
  {
    id: "la_starter_cohorts_",
    name: "Cohort Studio",
    description: "Interactive retention cohorts and funnel analysis",
    html: htmlText(cohortsHtml),
  },
  {
    id: "la_starter_fleet___",
    name: "Fleet Telemetry",
    description: "Live fleet metrics and status dashboard",
    html: htmlText(fleetHtml),
  },
  {
    id: "la_starter_bigtable",
    name: "BigTable",
    description: "High-density filterable and sortable data grid",
    html: htmlText(bigtableHtml),
  },
];

const STARTER_IDS = new Set(STARTER_APPS.map((s) => s.id));

export const isStarterAppId = (id: string) => STARTER_IDS.has(id);

/**
 * Ensures any starter apps not previously removed by `orgId` exist in the workspace.
 * Safe under concurrent requests (uses `onConflictDoNothing`).
 */
export async function ensureStarterApps(db: Database, orgId: string): Promise<void> {
  const starterIds = STARTER_APPS.map((s) => s.id);
  const [removedRows, existingRows] = await Promise.all([
    db
      .select({ starterId: localAppRemovedStarters.starterId })
      .from(localAppRemovedStarters)
      .where(and(eq(localAppRemovedStarters.orgId, orgId), inArray(localAppRemovedStarters.starterId, starterIds))),
    db
      .select({ id: localApps.id })
      .from(localApps)
      .where(and(eq(localApps.orgId, orgId), inArray(localApps.id, starterIds))),
  ]);

  const removed = new Set(removedRows.map((r) => r.starterId));
  const existing = new Set(existingRows.map((r) => r.id));
  const missing = STARTER_APPS.filter((s) => !removed.has(s.id) && !existing.has(s.id));
  if (missing.length === 0) return;

  await db.transaction(async (tx) => {
    for (const starter of missing) {
      const inserted = await tx
        .insert(localApps)
        .values({
          orgId,
          id: starter.id,
          name: starter.name,
          sample: true,
          manifest: { description: starter.description, uses: [] },
        })
        .onConflictDoNothing({ target: [localApps.orgId, localApps.id] })
        .returning({ id: localApps.id });

      if (inserted.length === 0) continue;

      await tx
        .insert(localAppVersions)
        .values({
          orgId,
          appId: starter.id,
          rev: 1,
          html: starter.html,
          sourceVersion: null,
          uses: [],
        })
        .onConflictDoNothing({ target: [localAppVersions.orgId, localAppVersions.appId, localAppVersions.rev] });
    }
  });
}
