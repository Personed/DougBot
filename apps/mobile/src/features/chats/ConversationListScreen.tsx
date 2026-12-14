import { LegendList } from "@legendapp/list/react-native";
import { useChannelCategories } from "@talos/client";
import { rightHandOf } from "@talos/client/lib/right-hand";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useOrg } from "@/providers/org";
import { SkeletonList } from "@/ui";
import { router } from "@/ui/navigation";
import { mayCreate } from "../new/logic";
import { FirstUse, LoadFailed } from "../shared/FirstUse";
import { useColors, useDirectory, useOrgId, usePullRefresh } from "../shared/hooks";
import { FocusLive, PushedHeader } from "../shared/parts";
import { useConversations, useWorkingNow } from "../shared/queries";
import { ConversationRowView } from "./ConversationRowView";
import { type ConversationRow, type ListKind, rowsOfKind, withoutQuietGeneral, withRightHand } from "./logic";
import { useAgentRowStates } from "./useHomeNow";
import { useHidesQuietGeneral } from "./useLabSource";
import { useWaitingItems } from "./useWaitingItems";

/** A row's height (`ListRow`'s 76): the list's guess before it measures, so a long list opens at once. */
const ROW_HEIGHT = 76;

/**
 * Every conversation of one kind, pushed from a section's "Ver todos" on Conversas (agents, channels,
 * people), by latest activity, in Conversas' rows (an agent's says it waits on you, or what it is doing). A personal
 * workspace (ADR 0159) titles its channels as group conversations and, as on the home, leaves a quiet #general out
 * while its person is alone in it.
 */
export function ConversationListScreen({ kind, categoryId }: { kind: ListKind; categoryId?: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const list = useConversations();
  const dir = useDirectory();
  const categories = useChannelCategories(useOrgId());
  // One channel category's "Ver todos": its channels, titled with its name.
  const category = categoryId ? categories.data?.find((x) => x.id === categoryId) : undefined;
  const inCategory = (r: ConversationRow) => r.kind === "channel" && r.categoryId === categoryId;
  const hideGeneral = useHidesQuietGeneral();
  // The right hand is one of Agentes' rows, by its latest message (docs/adr/doug-0014-latest-first.md).
  const all = withoutQuietGeneral(withRightHand(list.rows, rightHandOf(dir.agents)), hideGeneral);
  const rows = categoryId ? rowsOfKind(all, "channels").filter(inCategory) : rowsOfKind(all, kind);
  const work = useWorkingNow();
  const waiting = useWaitingItems();
  const agentStates = useAgentRowStates(list.rows, work, waiting.items);
  const pull = usePullRefresh(list.refetch);
  const renderRow = useCallback(
    ({ item }: { item: ConversationRow }) => <ConversationRowView row={item} live agent={agentStates.get(item.key)} />,
    [agentStates],
  );
  const { org } = useOrg();
  const personal = isPersonal(org);
  const title = categoryId
    ? (category?.name ?? "")
    : kind === "channels" && personal
      ? t("shell.channelsPersonal")
      : t(`mobile.chats.section.${kind}`);
  const firstStep =
    categoryId || kind === "channels"
      ? {
          place: "channels" as const,
          acts: mayCreate(org, "channel"),
          label: t(personal ? "shell.sidebarMenu.newChannelPersonal" : "mobile.empty.channels.action"),
          onPress: () => router.push("/new-channel"),
        }
      : kind === "people"
        ? {
            place: "people" as const,
            acts: mayCreate(org, "invite"),
            label: t("members.inviteTitle"),
            onPress: () => router.push("/invite-people"),
          }
        : {
            place: "chats" as const,
            acts: true,
            label: t("mobile.empty.chats.action"),
            icon: "chat" as const,
            onPress: () => router.push("/new-chat"),
          };
  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <PushedHeader title={title} solid={false} />
      <FocusLive>
        {/* Virtualized: only the rows on screen and a few past it are drawn, however many conversations there are. */}
        <LegendList
          data={list.loading || (list.failed && rows.length === 0) ? [] : rows}
          keyExtractor={(r) => r.key}
          renderItem={renderRow}
          estimatedItemSize={ROW_HEIGHT}
          extraData={agentStates}
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
          contentContainerStyle={{ paddingTop: 4, paddingBottom: insets.bottom + 24 }}
          ListEmptyComponent={
            list.loading ? (
              // The quiet rows of the list, the same height as the ones that replace them.
              <SkeletonList rows={6} />
            ) : list.failed ? (
              <LoadFailed onRetry={() => void list.refetch()} />
            ) : (
              <FirstUse {...firstStep} />
            )
          }
        />
      </FocusLive>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
