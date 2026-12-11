import {
  type ApiClient,
  channelMembersQuery,
  channelsQuery,
  channelThreadsQuery,
  messagesQuery,
  prefetchDmRoute,
  readBoot,
} from "@talos/client";
import type { QueryClient } from "@tanstack/react-query";

/** Warms channel queries lazily so the route definition stays out of the initial entry bundle. */
export function prefetchChannelRoute(queryClient: QueryClient, api: ApiClient, orgId: string, channelId: string): void {
  const startChannel = () =>
    queryClient
      .ensureQueryData(channelsQuery(api, orgId))
      .then((channels) => {
        if (!channels.some((c) => c.id === channelId && c.isMember)) return;
        void queryClient.prefetchQuery(messagesQuery(api, orgId, channelId));
        void queryClient.prefetchQuery(channelMembersQuery(api, orgId, channelId));
        void queryClient.prefetchQuery(channelThreadsQuery(api, orgId, channelId, "all"));
      })
      .catch(() => {});
  if (queryClient.getQueryData(channelsQuery(api, orgId).queryKey)) {
    void startChannel();
    return;
  }
  void readBoot(queryClient, api, orgId).then(startChannel);
}

export { prefetchDmRoute };
