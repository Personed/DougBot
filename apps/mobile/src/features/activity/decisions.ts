import type { AppNotification, PortalClientSummary } from "@talos/client";
import { activitySections } from "./logic";

/**
 * What waits on this person, read one way for every place that says it: the Decisões tab (its "Tudo" chip and its
 * rows), the home's Decisões widget and the tab's dot. The source is the inbox's "waiting" list
 * (`GET …/notifications?filter=waiting`, on every server): approvals they may decide, connection requests, settings
 * proposals, spending and plan asks, people asking to join, what the right hand found. Pure, so it is unit-tested.
 *
 * The home widget used to count only approvals, missions waiting on you and open questions, so a workspace whose
 * waiting items were a settings proposal or the right hand's finding read "0 esperando" while the tab listed them.
 */
export interface Decisions {
  /** In the tab's order. */
  waiting: AppNotification[];
  /** How many wait: the server's count when it knows more than the page loaded. */
  count: number;
}

export function decisionsOf(
  items: AppNotification[],
  counts: { waiting?: number } | null | undefined,
  now = new Date(),
): Decisions {
  const { waiting } = activitySections(items, "waiting", now);
  return { waiting, count: decisionCount(waiting, counts) };
}

/** The count the tab's "Tudo" chip and the widget both show. */
export const decisionCount = (waiting: readonly unknown[], counts: { waiting?: number } | null | undefined) =>
  Math.max(waiting.length, counts?.waiting ?? waiting.length);

/**
 * A read as a widget says it: still loading (a quiet "—", never a 0), failed with nothing kept (a line that says so),
 * or ready. Data kept from before stays shown while it reloads or after a failed refresh.
 */
export type ReadState = "loading" | "error" | "ready";

export function readState(q: { data?: unknown; isError: boolean }): ReadState {
  if (q.data !== undefined) return "ready";
  return q.isError ? "error" : "loading";
}

/**
 * The clients' change requests ("Alterações"): the posts a client asked to change at the portal, the bridge's
 * `ajuste_pedido` and `em_ajuste` (`adjust_requested`, `adjusting`), which the server's overview counts in its
 * `adjusting` column for every client, the bridge's and the embedded portal's alike. The clients that asked most come
 * first. A post the team already fixed and sent back (`ajuste_feito`) waits on the client again: not a change request.
 */
export function changesOf(clients: readonly Pick<PortalClientSummary, "client" | "counts">[]): {
  total: number;
  clients: { client: string; count: number }[];
} {
  const asking = clients
    .map((c) => ({ client: c.client, count: c.counts.adjusting ?? 0 }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count || a.client.localeCompare(b.client));
  return { total: asking.reduce((n, c) => n + c.count, 0), clients: asking };
}

/**
 * Where a decision row's thumbnail is read (the server's small copy, 52 points at 3x, never the full file):
 * a portal post's (`…/portal/clients/{client}/items/{id}/thumbnail`, named by the post's version so the phone keeps it
 * for good), or a file's (`…/artifacts/{id}/picture?size=thumb`: a picture's copy or a video's first frame). Null:
 * nothing to show, the row keeps its glass icon.
 */
export function portalThumbPath(orgId: string, item: { client: string; id: string; version?: number }): string {
  const v = item.version ? `?v=${item.version}` : "";
  return `/api/app/organizations/${encodeURIComponent(orgId)}/portal/clients/${encodeURIComponent(item.client)}/items/${encodeURIComponent(item.id)}/thumbnail${v}`;
}

export function noticeThumbPath(orgId: string, n: Pick<AppNotification, "source">): string | null {
  const id = n.source.artifactId;
  return id
    ? `/api/app/organizations/${encodeURIComponent(orgId)}/artifacts/${encodeURIComponent(id)}/picture?size=thumb`
    : null;
}
