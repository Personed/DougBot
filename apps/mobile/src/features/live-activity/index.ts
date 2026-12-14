import { useApi } from "@talos/client";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useOrgMaybe } from "@/providers/org";
import { useRealtime } from "@/providers/realtime";
import { followLiveActivities, liveActivitiesChanged } from "./follow";

export { leaveFaces, liveAgentColor, liveAgentOf } from "./face";
export { startLiveActivity } from "./follow";
export { startsLiveActivity } from "./logic";

/**
 * The person's Live Activities while the app runs (docs/adr/doug-0021-lock-screen.md, addendum 2026-12-04): the app
 * keeps each one up to date itself, hands its token to a server that pushes, answers what was pressed on it, and reads
 * again on every change its socket tells. Mounted once, under the workspace and its socket.
 */
export function useLiveActivities() {
  const api = useApi();
  const { i18n } = useTranslation();
  const qc = useQueryClient();
  const ready = Boolean(useOrgMaybe());
  const { connection } = useRealtime();
  const apiRef = useRef(api);
  apiRef.current = api;
  const localeRef = useRef(i18n.language);
  localeRef.current = i18n.language;
  useEffect(() => {
    if (!ready) return;
    return followLiveActivities({ api: () => apiRef.current, locale: () => localeRef.current, queryClient: () => qc });
  }, [ready, qc]);
  useEffect(() => connection?.onUserEvent(() => liveActivitiesChanged()), [connection]);
}
