import { useNotifications, usePortalOverview } from "@talos/client";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo } from "react";
import { usePortalOn } from "../portal/hooks";
import { useOrgId } from "../shared/hooks";
import { changesOf, decisionsOf, readState } from "./decisions";

/**
 * What waits on this person, from the same read as the Decisões tab (`decisionsOf`): its query is the tab's, so the
 * two never disagree; kept live by the inbox's realtime events, and read again whenever the screen that shows it
 * comes into focus.
 */
export function useDecisions() {
  const orgId = useOrgId();
  const list = useNotifications(orgId, "waiting");
  const { refetch } = list;
  useFocusEffect(
    useCallback(() => {
      void refetch();
    }, [refetch]),
  );
  const decisions = useMemo(() => {
    const pages = list.data?.pages;
    return decisionsOf(pages?.flatMap((p) => p.items) ?? [], pages?.[0]?.counts);
  }, [list.data]);
  return { ...decisions, state: readState(list), retry: () => void refetch() };
}

/** The clients' change requests (`changesOf`), from the portal's overview the Portal tab reads; none without a portal. */
export function useClientChanges() {
  const orgId = useOrgId();
  const on = usePortalOn();
  const overview = usePortalOverview(orgId, on);
  const { refetch } = overview;
  useFocusEffect(
    useCallback(() => {
      if (on) void refetch();
    }, [on, refetch]),
  );
  const changes = useMemo(() => changesOf(overview.data?.clients ?? []), [overview.data]);
  return {
    ...changes,
    clients: overview.data?.clients ?? [],
    asking: changes.clients,
    state: readState(overview),
    retry: () => void refetch(),
  };
}
