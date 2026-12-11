import { fastMessagesQuery } from "@talos/client/core-queries";
import { isPaidReturn } from "@talos/client/lib/billing";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { ChannelSkeleton } from "@/chat/ChannelSkeleton";
import { LazyChannelPage, loadChannelPage, useChannelsKept } from "@/chat/channel-keep-alive";
import { agentPanelSearch, threadSearch } from "@/lib/open-param";
import { requestRealtime } from "@/realtime/DeferredRealtimeProvider";

/** The page's code is in: the next channel warms its whole route, not only its messages. */
let pageLoaded = false;

const LazySessionAtMessage = lazy(() =>
  import("@/components/SessionAtMessage").then((m) => ({ default: m.SessionAtMessage })),
);

type PanelSearch = ReturnType<typeof threadSearch> & ReturnType<typeof agentPanelSearch>;

/**
 * A channel; `?m={messageId}` (from "Copiar link") opens it at that message;
 * `?adjust={threadId}` opens "Ajustar trecho" for that thread's range; `?thread=` is the one in its panel, `?agent=`
 * the agent's page there instead; `?paid`: back from paying for the workspace, which opens in #general (the hold
 * banner says the payment is being confirmed). Inside the workspace the page itself is drawn by the kept
 * conversations (`KeptChannels`, chat/channel-keep-alive.tsx), so going back to a recent one finds it as it was; this
 * route then draws only what opens over it.
 */
export const Route = createFileRoute("/org/$orgId/c/$channelId")({
  pendingMs: 500,
  pendingMinMs: 0,
  validateSearch: (
    search: Record<string, unknown>,
  ): { m?: string; adjust?: string; paid?: true; session?: string } & PanelSearch => ({
    ...threadSearch(search),
    ...agentPanelSearch(search),
    ...(typeof search.m === "string" && search.m ? { m: search.m } : {}),
    ...(typeof search.adjust === "string" && search.adjust ? { adjust: search.adjust } : {}),
    ...(isPaidReturn(search) ? { paid: true as const } : {}),
    // An earlier session a push's message belongs to (docs/adr/doug-0068, addendum 2026-11-27): opened over the page.
    ...(typeof search.session === "string" && /^(first|[0-9a-f-]{36})$/i.test(search.session)
      ? { session: search.session }
      : {}),
  }),
  // What the channel opens with, all at once instead of one after another; a hover on a link starts it
  // too (`defaultPreload: "intent"`). Not awaited: the page shows at once and fills in. Only for a
  // channel I'm in (the server refuses the rest until I join).
  loader: ({ context: { queryClient, api }, params: { orgId, channelId } }) => {
    // The page's code and its messages on their way side by side, neither waiting for the other.
    void loadChannelPage().then(() => {
      pageLoaded = true;
    });
    if (!pageLoaded) {
      void queryClient.prefetchQuery(fastMessagesQuery(api, orgId, channelId));
      return;
    }
    void import("@/lib/chat-route-prefetch").then((m) => m.prefetchChannelRoute(queryClient, api, orgId, channelId));
  },
  component: function Channel() {
    const { m, adjust, session } = Route.useSearch();
    const { channelId } = Route.useParams();
    const navigate = Route.useNavigate();
    const kept = useChannelsKept();
    // A conversation on screen hears its live events now, not after the first screen's quiet moment.
    useEffect(() => requestRealtime(), []);
    return (
      <>
        {kept ? null : (
          <Suspense fallback={<ChannelSkeleton delayMs={0} />}>
            <LazyChannelPage channelId={channelId} focusMessageId={m} adjustThreadId={adjust} />
          </Suspense>
        )}
        {session ? (
          <Suspense fallback={null}>
            <LazySessionAtMessage
              channelId={channelId}
              sessionId={session}
              messageId={m ?? null}
              onClose={() => void navigate({ search: (s) => ({ ...s, session: undefined }), replace: true })}
            />
          </Suspense>
        ) : null}
      </>
    );
  },
});
