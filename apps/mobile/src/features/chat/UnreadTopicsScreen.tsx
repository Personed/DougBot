import { LegendList } from "@legendapp/list/react-native";
import {
  type ThreadInfo,
  useApi,
  useChannels,
  useChannelTopics,
  useDms,
  useMarkChannelTopicsRead,
} from "@talos/client";
import { previewBody } from "@talos/client/lib/message-body";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Count, EmptyState, ListRow, SkeletonList } from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { threadTitle } from "../chats/logic";
import { chatHref } from "../links/logic";
import { confirmAction } from "../settings/parts";
import { Face } from "../shared/Face";
import { LoadFailed } from "../shared/FirstUse";
import { useColors, useErrorToast, useMeId, useOrgId, usePullRefresh, useWhen } from "../shared/hooks";
import { previewOf } from "../shared/logic";
import { FocusLive, PushedHeader } from "../shared/parts";
import { unreadTopicsLabel } from "./unread-topics";

function TopicRow({ topic, divider }: { topic: ThreadInfo; divider: boolean }) {
  const { t } = useTranslation();
  const when = useWhen();
  const title = threadTitle(topic) || t("mobile.chat.thread");
  const last = topic.lastMessage;
  const preview = last ? previewOf(previewBody(t, last.excerpt, last.meta ?? null, last.mediaKind)) : "";
  const count = topic.unread ?? 0;
  const replies = t("mobile.chat.replies", { count: topic.replyCount });
  return (
    <ListRow
      leading={<Face who={topic.rootAuthor} size={52} live={false} />}
      title={title}
      titleLines={2}
      sub={preview || replies}
      time={when.short(topic.lastActivityAt)}
      trailing={<Count value={count} inverted max={99} />}
      unread
      divider={divider}
      accessibilityRole="button"
      accessibilityLabel={[title, replies, t("mobile.chats.unreadLabel", { count }), preview]
        .filter(Boolean)
        .join(". ")}
      accessibilityHint={t("mobile.chat.openThread")}
      onPress={() => router.push(chatHref(topic.channelId, topic.id))}
    />
  );
}

export function UnreadTopicsScreen({ channelId }: { channelId: string }) {
  const { t, i18n } = useTranslation();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const orgId = useOrgId();
  const userId = useMeId();
  const api = useApi();
  const channels = useChannels(orgId);
  const dms = useDms(orgId);
  const channel = channels.data?.find((item) => item.id === channelId && item.isMember);
  const dm = dms.data?.find((item) => item.channelId === channelId);
  const name = channel ? channel.displayName?.trim() || `#${channel.name}` : dm?.with.name;
  const topics = useChannelTopics(orgId, channelId, Boolean(channel || dm));
  const mark = useMarkChannelTopicsRead(orgId, channelId);
  const failed = useErrorToast();
  const retry = () => (channel || dm ? topics.refetch() : Promise.all([channels.refetch(), dms.refetch()]));
  const pull = usePullRefresh(retry);
  const rows = topics.data?.unread ?? [];
  const label = unreadTopicsLabel(t, i18n.language, rows.length);
  const through = topics.data?.readThrough;
  const unavailable = !channel && !dm && !channels.isPending && !dms.isPending;
  const readAll = () => {
    if (!userId || !through || !label || mark.isPending || topics.isFetching) return;
    const ids = rows.map((row) => row.id);
    confirmAction({
      title: t("notifications.readAll"),
      text: [name, label].filter(Boolean).join(" · "),
      cancel: t("common.cancel"),
      action: t("notifications.readAll"),
      destructive: false,
      onConfirm: () => mark.mutate({ ids, through, userId }, { onError: failed }),
    });
  };
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <PushedHeader title={label ?? t("mobile.threads.title")} subtitle={name} solid={false} />
      <FocusLive>
        <LegendList
          data={rows}
          keyExtractor={(item) => item.id}
          renderItem={({ item, index }) => <TopicRow topic={item} divider={index > 0} />}
          estimatedItemSize={90}
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          ListHeaderComponent={
            label && through && api.reads?.markChannelThreadsRead ? (
              <View style={styles.action}>
                <Button
                  variant="secondary"
                  label={t("notifications.readAll")}
                  hint={label}
                  loading={mark.isPending}
                  disabled={topics.isFetching}
                  onPress={readAll}
                />
              </View>
            ) : null
          }
          ListEmptyComponent={
            topics.isError || unavailable ? (
              <LoadFailed onRetry={() => void retry()} />
            ) : !topics.isSuccess ? (
              <SkeletonList rows={5} />
            ) : (
              <EmptyState
                title={t("lab.noUnread")}
                icon="checks"
                action={
                  <Button variant="secondary" label={t("common.back")} onPress={() => goBack(chatHref(channelId))} />
                }
              />
            )
          }
        />
      </FocusLive>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  action: { alignItems: "flex-end", paddingHorizontal: 16, paddingVertical: 8 },
});
