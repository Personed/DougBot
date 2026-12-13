import { useChannels, useDms, useSidebarView } from "@talos/client/core-queries";
import { hiddenAgentIds } from "@talos/client/lib/audience";
import { countUnreadConversations } from "@/components/mobile-tab-items";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "./useDirectory";

/** Chat rows used by the conversations page and the badge that opens it. */
export function useConversationInbox() {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id);
  const dms = useDms(org.id);
  const sidebar = useSidebarView(org.id);
  const hidden = hiddenAgentIds(org, dir.agents);
  for (const id of sidebar.hiddenAgents ?? []) hidden.add(id);
  const direct = dms.data ?? [];
  const dmChannels = new Set(direct.map((d) => d.channelId));
  const groups = (channels.data ?? []).filter((c) => c.isMember && !dmChannels.has(c.id));
  const messages = direct.filter((d) => {
    if (d.with.type === "agent") return !hidden.has(d.with.id) && dir.agentById.has(d.with.id);
    const person = dir.memberById.get(d.with.id);
    return Boolean(person && person.userId !== me.user.id);
  });
  return {
    dir,
    channels: groups,
    dms: messages,
    unread: countUnreadConversations({ channels: groups, dms: messages }),
    loading: dir.loading || channels.isPending || dms.isPending,
    error: channels.error ?? dms.error,
    retry: () => {
      void channels.refetch();
      void dms.refetch();
    },
  };
}
