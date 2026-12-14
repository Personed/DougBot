import { eq, isNotNull, or, schema } from "@talos/db";

const { marketplaceListings } = schema;

/**
 * The listings a workspace may import: its own, the instance's public ones, and the one whose public link the person
 * opened (doug-0114 addendum 2026-12-10). The link's id must match: a listing's own id is never enough.
 */
export function reachableListing(orgId: string, shareId?: string) {
  return or(
    eq(marketplaceListings.orgId, orgId),
    eq(marketplaceListings.visibility, "public"),
    shareId ? eq(marketplaceListings.shareId, shareId) : undefined,
  );
}

/**
 * The listings whose new versions reach what a workspace installed: as `reachableListing`, and any listing still shared
 * by link, since the install's stamp names it only because the person had the link. A revoked link stops the updates.
 */
export function followedListing(orgId: string) {
  return or(
    eq(marketplaceListings.orgId, orgId),
    eq(marketplaceListings.visibility, "public"),
    isNotNull(marketplaceListings.shareId),
  );
}
