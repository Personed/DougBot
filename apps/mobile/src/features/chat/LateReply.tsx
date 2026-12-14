import { type LateReply, sessionOfRun, sessionTitle, useSessionMessages, useSessions } from "@talos/client";
import { serverBody } from "@talos/client/lib/message-body";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { Text } from "@/ui";
import { useColors, useDirectory, useOrgId } from "../shared/hooks";
import { SheetTitle } from "../shared/PromptForm";
import { useSheet } from "../shared/SheetHost";

/**
 * A run that stayed in the session before answered after the pencil (docs/adr/doug-0056-conversation-sessions.md,
 * addendum 2026-11-22), as the web says it (`lateRepliesIn`): one quiet line per run where its reply landed, and "Ver"
 * opens that session's messages at the reply.
 */
export function LateReplyRow({ channelId, late }: { channelId: string; late: LateReply }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const sheet = useSheet();
  const c = useColors();
  const name = dir.nameOf({ type: "agent", id: late.agentId });
  return (
    <View style={styles.line} accessibilityRole="text">
      <Text variant="footnote" tone="faint" style={styles.words}>
        {t("places.session.lateReply", { name })}
        {" · "}
      </Text>
      <Pressable
        accessibilityRole="button"
        hitSlop={14}
        onPress={() => sheet.open(<LateReplySheet channelId={channelId} late={late} />)}
      >
        <Text variant="footnote" style={[styles.open, { color: c.agent }]}>
          {t("places.session.lateReplyOpen")}
        </Text>
      </Pressable>
    </View>
  );
}

/** The session the run started in, read only, scrolled to its reply (`sessionOfRun`, `…/sessions/{id}/messages`). */
function LateReplySheet({ channelId, late }: { channelId: string; late: LateReply }) {
  const orgId = useOrgId();
  const sessions = useSessions(orgId, channelId);
  const home = sessions.data ? sessionOfRun(sessions.data, late.runId) : null;
  return (
    <SessionAtMessageSheet
      channelId={channelId}
      sessionId={home ? (home.id ?? "first") : null}
      messageId={late.messageId}
    />
  );
}

/**
 * One session of a conversation, read only, scrolled to a message: the late reply's "Ver", and a push about a message
 * of an earlier session (`session` on the push, docs/adr/doug-0068-agent-as-cli-session.md, addendum 2026-11-27).
 * `sessionId`: the session's id, `first` for the conversation's first one; null while it is still being found.
 */
export function SessionAtMessageSheet({
  channelId,
  sessionId,
  messageId,
}: {
  channelId: string;
  sessionId: string | null;
  messageId: string | null;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const c = useColors();
  const dir = useDirectory();
  const sessions = useSessions(orgId, channelId);
  const home = sessionId ? (sessions.data?.find((s) => (s.id ?? "first") === sessionId) ?? null) : null;
  // The session's own name (its summary's title, else the first thing said in it), else the day it began.
  const session = home ? sessions.data?.find((s) => s.id === home.id) : undefined;
  const title =
    (session && sessionTitle(session)) ??
    (home
      ? new Intl.DateTimeFormat(i18n.language, {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(home.startedAt))
      : t("places.session.earlier"));
  const messages = useSessionMessages(orgId, channelId, sessionId ?? "first", Boolean(sessionId));
  const scroll = useRef<ScrollViewInstance>(null);
  return (
    <>
      <SheetTitle title={title} />
      {!messages.data ? (
        <ActivityIndicator color={c.muted} />
      ) : (
        <ScrollView ref={scroll} style={styles.list}>
          {messages.data.map((m) => (
            <View
              key={m.id}
              style={[styles.msg, m.id === messageId && { backgroundColor: c.sunken }]}
              onLayout={
                m.id === messageId
                  ? (e) => scroll.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - 80), animated: false })
                  : undefined
              }
            >
              <Text variant="footnote" style={styles.who}>
                {dir.nameOf(m.author)}
              </Text>
              <Text variant="body" tone="ink2">
                {serverBody(t, m.body, m.meta, i18n.language)}
              </Text>
            </View>
          ))}
        </ScrollView>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignSelf: "center", alignItems: "center", flexWrap: "wrap", marginTop: 8 },
  words: { textAlign: "center" },
  open: { fontWeight: "600" },
  list: { maxHeight: 520 },
  msg: { gap: 2, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 10 },
  who: { fontWeight: "700" },
});
