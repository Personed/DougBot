import { keys, useApi } from "@talos/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { Button, haptics, useTheme, useToast } from "@/ui";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { glassInk } from "@/ui/glass-look";
import { openItemsOf, summaryLine } from "../sessions/session-summary";
import { useWhen } from "../shared/hooks";
import { useSheet } from "../shared/SheetHost";
import {
  ALL_ID,
  type ChatSession,
  earlierSessions,
  fetchSessions,
  reopenSession,
  type SessionSummary,
  sessionRefused,
  sessionStart,
  sessionTitle,
  startSession,
} from "./sessions";

const sessionsKey = (orgId: string, channelId: string) => ["vidro", "sessions", orgId, channelId] as const;

/** A conversation's sessions (Nova sessão), and where its screen starts now: null shows the whole conversation. */
export function useChatSessions(orgId: string, channelId: string, enabled: boolean) {
  const api = useApi();
  const query = useQuery({
    queryKey: sessionsKey(orgId, channelId),
    queryFn: () => fetchSessions(api, orgId, channelId),
    enabled,
    staleTime: 60_000,
  });
  return {
    view: enabled ? query.data : undefined,
    start: enabled ? sessionStart(query.data?.sessions ?? []) : null,
    /** The server's current session (its stretches and held runs), null on the phone's own boundaries. */
    current: enabled ? (query.data?.current ?? null) : null,
  };
}

/** The pencil: a fresh session, the screen empty, the conversation read again from the server. */
export function useNewSession(orgId: string, channelId: string) {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: () => startSession(api, orgId, channelId),
    onSuccess: () => {
      haptics.success();
      void qc.invalidateQueries({ queryKey: sessionsKey(orgId, channelId) });
      void qc.invalidateQueries({ queryKey: keys.messages(orgId, channelId) });
    },
    onError: (e) =>
      toast({
        title: sessionRefused(e) ? t("mobile.vidro.chat.sessionNotAllowed") : t("mobile.vidro.chat.sessionFailed"),
        icon: "x",
      }),
  });
}

/** Reopens an earlier session (or `FIRST_ID` / `ALL_ID` for the main conversation) and refreshes messages. */
export function useReopenSession(orgId: string, channelId: string, onReopened?: () => void) {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({ id, local }: { id: string; local: boolean }) => reopenSession(api, orgId, channelId, id, local),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: sessionsKey(orgId, channelId) });
      void qc.invalidateQueries({ queryKey: keys.messages(orgId, channelId) });
      onReopened?.();
    },
    onError: () => toast({ title: t("mobile.vidro.chat.sessionFailed"), icon: "x" }),
  });
}

/**
 * "Sessões anteriores" (the conversation's "···"): every earlier session, newest first, its title (or the day it
 * began) and its date; a tap reopens it to continue there. While they load, a quiet line; when they can't be read,
 * that, with "Tentar de novo" (never "no earlier sessions", never the older server's note). The note that only the
 * screen starts over shows only on a server from before sessions (`local`), where it is true.
 */
export function SessionsSheet({ orgId, channelId }: { orgId: string; channelId: string }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const when = useWhen();
  const sheet = useSheet();
  const api = useApi();
  const view = useQuery({
    queryKey: sessionsKey(orgId, channelId),
    queryFn: () => fetchSessions(api, orgId, channelId),
  });
  const reopen = useReopenSession(orgId, channelId, () => sheet.close());
  const earlier = earlierSessions(view.data?.sessions ?? []);
  /** Under a session's name: its summary's line, or that it is being written or couldn't be, then the day. */
  const subOf = (s: ChatSession) => {
    const day = `${when.day(s.startedAt)} · ${when.time(s.startedAt)}`;
    const line =
      summaryLine(s.summary, 90) ??
      (s.summary?.status === "pending"
        ? t("mobile.vidro.chat.sessionSummarizing")
        : s.summary?.status === "failed"
          ? t("mobile.vidro.chat.sessionSummaryFailed")
          : null);
    return line ? `${line} · ${day}` : day;
  };
  const titleOf = (s: ChatSession) =>
    sessionTitle(s) ??
    (s.id === ALL_ID
      ? t("mobile.vidro.chat.wholeConversation")
      : t("mobile.vidro.chat.sessionFrom", { day: when.day(s.startedAt) }));
  return (
    <View style={styles.sheet}>
      <RNText accessibilityRole="header" style={[styles.title, { color: ink.ink }]}>
        {t("mobile.vidro.chat.earlierSessions")}
      </RNText>
      {view.isError && !view.data ? (
        <View style={styles.failed}>
          <RNText style={[styles.empty, { color: ink.ink2 }]}>{t("mobile.vidro.chat.sessionsUnreadable")}</RNText>
          <Button
            variant="secondary"
            size="sm"
            label={t("mobile.common.retry")}
            onPress={() => void view.refetch()}
            loading={view.isFetching}
          />
        </View>
      ) : earlier.length === 0 ? (
        <RNText style={[styles.empty, { color: ink.ink3 }]}>
          {view.isLoading ? t("mobile.vidro.chat.sessionsLoading") : t("mobile.vidro.chat.noEarlierSessions")}
        </RNText>
      ) : (
        <GlassMenu>
          {earlier.map((s) => (
            <GlassMenuRow
              key={s.id}
              icon="chat"
              label={titleOf(s)}
              {...(s.id === ALL_ID ? {} : { sub: subOf(s) })}
              disabled={reopen.isPending || !view.data}
              onPress={() => {
                if (view.data) reopen.mutate({ id: s.id, local: view.data.local });
              }}
            />
          ))}
        </GlassMenu>
      )}
      {/* What each earlier session left, once its summary is written: what was decided, what is open, its files. */}
      {earlier.some((s) => summaryLine(s.summary)) ? (
        <View style={styles.recaps}>
          {earlier.map((s) =>
            s.summary && summaryLine(s.summary) ? <Recap key={s.id} title={titleOf(s)} summary={s.summary} /> : null,
          )}
        </View>
      ) : null}
      {view.data?.local === true ? (
        <RNText style={[styles.note, { color: ink.ink3 }]}>{t("mobile.vidro.chat.sessionsLocal")}</RNText>
      ) : null}
    </View>
  );
}

/** One earlier session's recap: its title, then what was decided, what is still open and its files, a few of each. */
function Recap({ title, summary }: { title: string; summary: SessionSummary }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const parts = [
    { label: t("mobile.vidro.chat.sessionDecided"), items: summary.decisions },
    { label: t("mobile.vidro.chat.sessionStillOpen"), items: openItemsOf(summary) },
    { label: t("mobile.vidro.chat.sessionFiles"), items: summary.files },
  ].filter((p) => p.items.length > 0);
  if (parts.length === 0) return null;
  return (
    <View style={styles.recap}>
      <RNText numberOfLines={1} style={[styles.recapTitle, { color: ink.ink }]}>
        {title}
      </RNText>
      {parts.map((p) => (
        <RNText key={p.label} numberOfLines={3} style={[styles.recapLine, { color: ink.ink2 }]}>
          <RNText style={{ color: ink.ink }}>{p.label}: </RNText>
          {p.items.slice(0, RECAP_ITEMS).join(" · ")}
          {p.items.length > RECAP_ITEMS ? ` +${p.items.length - RECAP_ITEMS}` : ""}
        </RNText>
      ))}
    </View>
  );
}

/** How many of each part a recap names before "+N". */
const RECAP_ITEMS = 3;

const styles = StyleSheet.create({
  recaps: { gap: 12 },
  recap: { gap: 2 },
  recapTitle: { fontFamily: DB_FONTES.texto600, fontSize: 14, lineHeight: 19 },
  recapLine: { fontFamily: DB_FONTES.texto400, fontSize: 13, lineHeight: 18 },
  sheet: { gap: 12, paddingBottom: 8 },
  title: { fontFamily: DB_FONTES.titulo800, fontSize: 18, lineHeight: 24, letterSpacing: -0.4 },
  empty: { fontFamily: DB_FONTES.texto400, fontSize: 14, lineHeight: 20 },
  failed: { gap: 10, alignItems: "flex-start" },
  note: { fontFamily: DB_FONTES.texto400, fontSize: 12.5, lineHeight: 17 },
});
