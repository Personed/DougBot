import type { CalItem, DayEntry } from "@talos/client/lib/calendar";
import { shortDay } from "@talos/client/lib/calendar";
import { formatTime } from "@talos/client/lib/format";
import { useHeaderHeight } from "expo-router/react-navigation";
import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, RefreshControl, Text as RNText, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { type IconName, LIST_AVATAR, ListRow, SCREEN_X, SectionHeader, Segmented, SkeletonList } from "@/ui";
import { FadingHeaderTitle, useCoverScroll, useScrollFade } from "@/ui/cover";
import { router } from "@/ui/navigation";
import { routineHref } from "../links/logic";
import { Face } from "../shared/Face";
import { useColors, useDirectory, useMeId, usePullRefresh } from "../shared/hooks";
import { FocusLive, PushedHeader, Tile } from "../shared/parts";
import { RetryLine, TeamSkyEmpty } from "../shared/TeamSkyEmpty";
import { agendaFilterWords, agendaGroups, dayName, routineMaker } from "./agenda";
import { useAgenda } from "./hooks";

const KIND_ICON: Record<CalItem["kind"], IconName> = {
  event: "calendar",
  routine: "repeat",
  reminder: "clock",
  deadline: "flag",
};

/** Scroll (from rest) by which the large title has faded out under the bar (`PushedLargeTitle` parity). */
const TITLE_GONE = 40;
/** The bar's title fades in over this stretch, as the large title leaves. */
const BAR_TITLE_FROM = 28;
const BAR_TITLE_TO = 48;

type AgendaTab = "schedule" | "routines";

type AgendaListItem =
  | { type: "day"; key: string; title: string }
  | { type: "entry"; key: string; entry: DayEntry; divider: boolean };

/**
 * Agenda, from Ferramentas (the redesign's tile, docs/adr/doug-0057-redesign-vidro-celular.md): the workspace's own
 * calendar (`GET …/calendar`), today and the next 14 days in a virtualized list. Shows real commitments (events,
 * reminders, task deadlines) by default with an optional `Rotinas` tab where frequent routine runs are collapsed once
 * per day so high-frequency automations never freeze the screen.
 */
export function CalendarScreen() {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const { y, onScroll } = useCoverScroll(Platform.OS === "ios" ? headerHeight : 0);
  const titleFade = useScrollFade(y, 0, TITLE_GONE);

  const { query, items, today, days } = useAgenda();
  const pull = usePullRefresh(() => query.refetch());
  const [tab, setTab] = useState<AgendaTab>("schedule");

  const title = t("mobile.homeTools.calendar");
  const words = useMemo(() => agendaFilterWords(i18n.language), [i18n.language]);
  const scheduleGroups = useMemo(() => agendaGroups(items, days, "schedule"), [items, days]);
  const routineGroups = useMemo(() => agendaGroups(items, days, "routines"), [items, days]);
  const scheduleCount = useMemo(() => scheduleGroups.reduce((n, g) => n + g.list.length, 0), [scheduleGroups]);
  const routineCount = useMemo(() => routineGroups.reduce((n, g) => n + g.list.length, 0), [routineGroups]);

  const rows = useMemo<AgendaListItem[]>(() => {
    const groups = tab === "schedule" ? scheduleGroups : routineGroups;
    const todayWords = { today: t("mobile.vidro.agenda.today"), tomorrow: t("mobile.vidro.agenda.tomorrow") };
    const out: AgendaListItem[] = [];
    for (const g of groups) {
      const dayIso = g.day.toISOString();
      out.push({
        type: "day",
        key: `day:${dayIso}`,
        title: dayName(g.day, today, todayWords, shortDay(i18n.language, g.day)),
      });
      for (let i = 0; i < g.list.length; i++) {
        const entry = g.list[i] as DayEntry;
        out.push({
          type: "entry",
          key: `${dayIso}:${entry.key}`,
          entry,
          divider: i > 0,
        });
      }
    }
    return out;
  }, [i18n.language, routineGroups, scheduleGroups, t, tab, today]);

  const loading = query.isLoading;
  const errored = query.isError && !query.data;
  const data = loading || errored ? [] : rows;

  const headerNode = useMemo(
    () => (
      <>
        <Animated.View style={[styles.head, titleFade]}>
          <RNText accessibilityRole="header" numberOfLines={3} style={[styles.title, { color: c.ink }]}>
            {title}
          </RNText>
        </Animated.View>
        <View style={styles.segWrap}>
          <Segmented
            wide
            value={tab}
            onChange={(k) => setTab(k === "routines" ? "routines" : "schedule")}
            items={[
              {
                key: "schedule",
                label: words.schedule,
                ...(scheduleCount > 0 ? { count: scheduleCount } : {}),
              },
              {
                key: "routines",
                label: words.routines,
                ...(routineCount > 0 ? { count: routineCount } : {}),
              },
            ]}
          />
        </View>
      </>
    ),
    [c.ink, routineCount, scheduleCount, tab, title, titleFade, words.routines, words.schedule],
  );

  const emptyNode = useMemo(() => {
    if (loading) return <SkeletonList rows={4} />;
    if (errored) return <RetryLine onRetry={() => void query.refetch()} />;
    return (
      <TeamSkyEmpty
        title={tab === "schedule" ? words.emptyScheduleTitle : words.emptyRoutinesTitle}
        text={tab === "schedule" ? words.emptyScheduleText : words.emptyRoutinesText}
      />
    );
  }, [
    errored,
    loading,
    query,
    tab,
    words.emptyRoutinesText,
    words.emptyRoutinesTitle,
    words.emptyScheduleText,
    words.emptyScheduleTitle,
  ]);

  const renderItem = useCallback(
    ({ item }: { item: AgendaListItem }) =>
      item.type === "day" ? (
        <SectionHeader title={item.title} />
      ) : (
        <AgendaRow entry={item.entry} divider={item.divider} />
      ),
    [],
  );

  const keyExtractor = useCallback((item: AgendaListItem) => item.key, []);

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]}>
      <PushedHeader
        title={<FadingHeaderTitle y={y} from={BAR_TITLE_FROM} to={BAR_TITLE_TO} text={title} />}
        solid={false}
      />
      <FocusLive>
        <Animated.FlatList
          data={data}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          ListHeaderComponent={headerNode}
          ListEmptyComponent={emptyNode}
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentInsetAdjustmentBehavior="automatic"
          refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={5}
          removeClippedSubviews={Platform.OS === "android"}
          contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        />
      </FocusLive>
    </View>
  );
}

/** Drawn again only when its own data changes: a long list stays light. */
const AgendaRow = memo(function AgendaRow({ entry, divider }: { entry: DayEntry; divider: boolean }) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const meId = useMeId();
  const maker = routineMaker(entry.item, meId);
  const it = entry.item;
  const owner = it.owners?.[0] ?? it.owner;
  const who = owner ? dir.nameOf(owner) : "";
  const kind = t(`mobile.vidro.agenda.kind.${it.kind}`);
  const about = it.kind === "event" ? (it.location ?? it.description?.split("\n")[0] ?? "").trim() : "";
  const by = maker ? t("mobile.vidro.agenda.by", { name: dir.nameOf({ type: "person", id: maker }) }) : "";
  const sub = [kind, who, by, about].filter(Boolean).join(" · ");
  const title = it.kind === "deadline" ? t("calendar.deadline", { number: it.issueNumber, title: it.title }) : it.title;
  const timeText = it.allDay ? t("calendar.allDay") : formatTime(i18n.language, entry.at.toISOString());
  const time =
    entry.day && entry.day.count > 1 ? `${timeText} · ${t("calendar.runTimes", { count: entry.day.count })}` : timeText;
  const open =
    it.kind === "routine" && it.routineId
      ? () => router.push(routineHref(it.routineId))
      : it.kind === "deadline" && it.issueId
        ? () => router.push(`/issues/${it.issueId}`)
        : undefined;
  return (
    <ListRow
      leading={
        owner ? (
          <Face who={owner} size={LIST_AVATAR - 8} live={false} />
        ) : (
          <Tile icon={KIND_ICON[it.kind]} size={LIST_AVATAR - 8} />
        )
      }
      title={title}
      time={time}
      sub={sub}
      subLines={1}
      divider={divider}
      {...(open ? { onPress: open, accessibilityRole: "button" as const } : {})}
    />
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  head: { paddingHorizontal: SCREEN_X, paddingTop: 2, paddingBottom: 10 },
  title: { fontFamily: DB_FONTES.titulo800, fontSize: 22, lineHeight: 28, letterSpacing: -0.66 },
  segWrap: { paddingHorizontal: SCREEN_X, paddingBottom: 8 },
});
