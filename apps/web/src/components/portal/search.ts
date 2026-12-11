import { PORTAL_CARD_ID, PORTAL_FOCI, type PortalFocus } from "@talos/client/lib/portal-keys";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback } from "react";

const CLIENT = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type PortalTab = "board" | "posted" | "plan" | "materials";

/** The overview's views besides its clients' cards (docs/adr/doug-0055-redesign-vidro.md). */
export const PORTAL_HOME_VIEWS = ["replies", "scheduled", "board", "list"] as const;
export type PortalHomeView = (typeof PORTAL_HOME_VIEWS)[number];

/**
 * Which overview the address asks for (docs/adr/doug-0055-redesign-vidro.md): the full one (stat tiles, pipeline,
 * stages) for `view=board|list` or any of its filters, so an old link still lands on it; else the clients' cards, the
 * replies or what is scheduled.
 */
export function portalHomeMode(search: PortalSearch): "clients" | "replies" | "scheduled" | "full" {
  if (search.view === "board" || search.view === "list" || search.of || search.who || search.stage) return "full";
  return search.view === "replies" || search.view === "scheduled" ? search.view : "clients";
}

export interface PortalSearch {
  client?: string;
  tab?: "posted" | "plan" | "materials";
  /**
   * The schedule as a calendar instead of its lists. With no client, which overview (docs/adr/doug-0055-redesign-vidro.md):
   * none is the clients' cards, `replies` the clients' answers, `scheduled` what is scheduled, and `board` or `list` the
   * full overview, its pipeline as a board or as a list.
   */
  view?: "calendar" | PortalHomeView;
  /** The overview's pipeline, filtered: one client's work, one person's (`me`: mine), one of the four tiles'. */
  of?: string;
  who?: string;
  stage?: PortalFocus;
  /** The card open in its dialog. */
  card?: string;
}

/**
 * What the page shows, in the URL, so a link and Back work: one client's board, its Posted list, its strategic
 * schedule (`tab=plan`, `view=calendar` for its calendar) or its materials (`tab=materials`), and the card open in its dialog (`card=<id>`). With no
 * client, which overview (`view`, `portalHomeMode`) and its pipeline as it is filtered (`of`, `who`, `stage`).
 */
export function portalSearch(search: Record<string, unknown>): PortalSearch {
  const client = typeof search.client === "string" && CLIENT.test(search.client) ? search.client : null;
  if (!client) {
    const of = typeof search.of === "string" && CLIENT.test(search.of) ? search.of : undefined;
    const who = typeof search.who === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(search.who) ? search.who : undefined;
    const stage = PORTAL_FOCI.find((f) => f === search.stage);
    const view = PORTAL_HOME_VIEWS.find((v) => v === search.view);
    return {
      ...(of ? { of } : {}),
      ...(who ? { who } : {}),
      ...(stage ? { stage } : {}),
      ...(view ? { view } : {}),
    };
  }
  const tab = search.tab === "posted" || search.tab === "plan" || search.tab === "materials" ? search.tab : undefined;
  const card = typeof search.card === "string" && PORTAL_CARD_ID.test(search.card) ? search.card : undefined;
  return {
    client,
    ...(tab ? { tab } : {}),
    ...(tab === "plan" && search.view === "calendar" ? { view: "calendar" as const } : {}),
    ...(card ? { card } : {}),
  };
}

/**
 * The client, tab, view and open card the page is on, and the way to another: opening a client is a page of its own
 * in the history (Back returns to the overview), a tab, a view or a card replaces the entry.
 */
export function usePortalSearch() {
  const now = useRouterState({
    select: (s) => JSON.stringify(portalSearch(s.location.search as Record<string, unknown>)),
  });
  const search = JSON.parse(now) as PortalSearch;
  const navigate = useNavigate();
  const go = useCallback(
    (next: PortalSearch, replace = false) => void navigate({ to: ".", replace, search: (() => next) as never }),
    [navigate],
  );
  /** Opens a card's dialog (null closes it), where the page is. */
  const openCard = useCallback(
    (card: string | null) => {
      const { card: _was, ...rest } = JSON.parse(now) as PortalSearch;
      go(card ? { ...rest, card } : rest, true);
    },
    [go, now],
  );
  return {
    client: search.client ?? null,
    tab: (search.tab ?? "board") as PortalTab,
    view: search.view === "calendar" ? ("calendar" as const) : ("board" as const),
    card: search.card ?? null,
    search,
    go,
    openCard,
  };
}
