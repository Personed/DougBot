import type { PortalClientsList } from "@talos/client";
import { useApi, useAuthConfig } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { portalLink } from "@talos/client/lib/portal";
import { useQuery } from "@tanstack/react-query";
import { useOrg } from "@/components/org-context";

const SELF_PORTAL_PATH = /^\/org\/([^/]+)\/portal\/?$/;
const SAFE_PUBLIC_PATH = /^\/p\/[^/?#]+/;

function parsePortalUrl(raw: string): URL | null {
  try {
    if (/^https?:\/\//i.test(raw)) return new URL(raw);
    if (/^\/(?!\/)/.test(raw)) return new URL(raw, "https://local.invalid");
  } catch {
    return null;
  }
  return null;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function safePublicPortalLink(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  const web = portalLink(trimmed);
  if (web) return web;
  return SAFE_PUBLIC_PATH.test(trimmed) ? trimmed : null;
}

/**
 * Resolves a post, card or job link for `"Abrir no portal"`:
 * - External bridge portals send their own client URL (e.g. `https://portal.example/...`), returned unchanged.
 * - The embedded portal sends an internal self-link pointing to `/org/<orgId>/portal?client=...`; resolve it to the
 *   client's public `<PUBLIC_URL>/p/<token>` link from `links?.[client]`, or `null` when unavailable so the UI hides
 *   the button instead of opening a duplicate tab to the same admin page.
 */
export function resolvePortalLink(
  rawLink: string | null | undefined,
  {
    orgId,
    client,
    links,
  }: {
    orgId: string;
    client: string;
    links?: Record<string, string> | null;
  },
): string | null {
  if (!rawLink) return null;
  const trimmed = rawLink.trim();
  if (!trimmed) return null;
  const parsed = parsePortalUrl(trimmed);
  if (!parsed) return null;
  const match = parsed.pathname.match(SELF_PORTAL_PATH);
  if (match && safeDecode(match[1] ?? "") === orgId) {
    const key = client || parsed.searchParams.get("client") || "";
    return key ? safePublicPortalLink(links?.[key]) : null;
  }
  return portalLink(trimmed);
}

/**
 * Reads `GET …/portal-clients` when the server keeps its own approval portal (`approvalPortalEmbedded`), shared under
 * `["portal-clients", orgId]` with `LabPortal`, `PortalHome` and Settings.
 */
export function usePortalClientsQuery(enabled = true) {
  const { org } = useOrg();
  const api = useApi();
  const embedded = useAuthConfig().data?.approvalPortalEmbedded === true;
  return useQuery<PortalClientsList>({
    queryKey: ["portal-clients", org.id],
    queryFn: () => (api.portal as NonNullable<typeof api.portal>).clients(org.id),
    enabled: enabled && embedded && Boolean(api.portal),
    retry: false,
    meta: { quiet: true },
  });
}

/**
 * Each client's public `<PUBLIC_URL>/p/<token>` link for members who may manage the portal (`assign_work`).
 * Returns `undefined` when the portal is external, the member cannot manage, or links are still loading.
 */
export function usePortalClientLinks(): Record<string, string> | undefined {
  const { org } = useOrg();
  return usePortalClientsQuery(can(org, "assign_work")).data?.links;
}
