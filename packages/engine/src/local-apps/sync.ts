import type { PubSub } from "@talos/adapters";
import { and, desc, eq, inArray, schema } from "@talos/db";
import type { ArtifactContent, ArtifactDeps } from "../artifacts";
import { publishListChanged } from "../events";
import { LOCAL_APP_HTML_MAX_BYTES, LOCAL_APP_VERSIONS, validateUses } from "./types";

const { localApps, localAppVersions } = schema;

const USES_COMMENT_RE = /<!--\s*talos-uses:(\[[\s\S]*?\])\s*-->/i;
const USES_META_RE = /<meta\s+name=["']talos-uses["']\s+content=(["'])(.*?)\1/i;

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** Parses optional declared `uses` embedded in raw HTML (via comment or `<meta name="talos-uses">`). */
export function parseUsesFromHtml(html: string): string[] {
  const comment = USES_COMMENT_RE.exec(html);
  if (comment?.[1]) {
    try {
      return validateUses(JSON.parse(comment[1]));
    } catch {
      // ignore malformed JSON comment
    }
  }
  const meta = USES_META_RE.exec(html);
  if (meta?.[2]) {
    try {
      const decoded = meta[2].replaceAll("&quot;", '"').replaceAll("&#34;", '"');
      return validateUses(JSON.parse(decoded));
    } catch {
      return validateUses(
        meta[2]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    }
  }
  return [];
}

/** Extracts saveable HTML + declared `uses` from an HTML artifact or an HTML Live Block. */
export function extractArtifactPage(content: ArtifactContent): { html: string; uses: string[] } | null {
  if (content.kind === "html") {
    const html = content.html;
    if (!html.trim()) return null;
    const explicit = "uses" in content ? validateUses(content.uses) : [];
    const uses = explicit.length > 0 ? explicit : parseUsesFromHtml(html);
    return { html, uses };
  }
  if (content.kind === "block" && typeof content.html === "string" && content.html.trim().length > 0) {
    const explicit = "uses" in content ? validateUses(content.uses) : [];
    const uses = explicit.length > 0 ? explicit : parseUsesFromHtml(content.html);
    return { html: content.html, uses };
  }
  return null;
}

/**
 * Automatically snapshots a new Mini-App version when an agent or user updates the linked artifact/Live Block.
 * Retains up to `LOCAL_APP_VERSIONS` recent versions plus any `pinnedRev`.
 */
export async function syncLocalAppFromArtifact(
  db: ArtifactDeps["db"],
  pubsub: PubSub | undefined,
  orgId: string,
  artifactId: string,
  sourceVersion: number,
  content: ArtifactContent,
): Promise<boolean> {
  const extracted = extractArtifactPage(content);
  if (!extracted || utf8Bytes(extracted.html) > LOCAL_APP_HTML_MAX_BYTES) return false;

  const [app] = await db
    .select()
    .from(localApps)
    .where(and(eq(localApps.orgId, orgId), eq(localApps.artifactId, artifactId)));
  if (!app) return false;

  const updated = await db.transaction(async (tx) => {
    const versions = await tx
      .select()
      .from(localAppVersions)
      .where(and(eq(localAppVersions.orgId, orgId), eq(localAppVersions.appId, app.id)))
      .orderBy(desc(localAppVersions.rev));
    const latest = versions[0];
    if (
      latest &&
      latest.html === extracted.html &&
      JSON.stringify(latest.uses ?? []) === JSON.stringify(extracted.uses)
    ) {
      return false;
    }

    const nextRev = (latest?.rev ?? 0) + 1;
    const now = new Date();
    await tx.insert(localAppVersions).values({
      orgId,
      appId: app.id,
      rev: nextRev,
      html: extracted.html,
      sourceVersion,
      uses: extracted.uses,
      createdAt: now,
    });
    await tx
      .update(localApps)
      .set({
        updatedAt: now,
        manifest: { ...(app.manifest ?? {}), uses: extracted.uses },
      })
      .where(and(eq(localApps.orgId, orgId), eq(localApps.id, app.id)));

    const kept = new Set<number>([nextRev]);
    if (app.pinnedRev !== null) kept.add(app.pinnedRev);
    for (const v of versions) {
      if (kept.size >= LOCAL_APP_VERSIONS) break;
      kept.add(v.rev);
    }
    const drop = versions.filter((v) => !kept.has(v.rev)).map((v) => v.rev);
    if (drop.length > 0) {
      await tx
        .delete(localAppVersions)
        .where(
          and(
            eq(localAppVersions.orgId, orgId),
            eq(localAppVersions.appId, app.id),
            inArray(localAppVersions.rev, drop),
          ),
        );
    }
    return true;
  });

  if (updated) await publishListChanged(pubsub, orgId, "local_apps");
  return updated;
}
