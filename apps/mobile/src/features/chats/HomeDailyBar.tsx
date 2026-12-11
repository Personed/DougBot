import { useIssues, usePortalToSchedule, useTeamAgenda, useVideoReviews } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { localDay } from "@talos/client/lib/team-agenda";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useOrg } from "@/providers/org";
import { haptics, Icon, SCREEN_X, Segmented, Text, useTheme, weights } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk, glassLook, headerCarbonLook } from "@/ui/glass-look";
import { BottomEdgeGlow } from "@/ui/motion/BottomEdgeGlow";
import { BOTTOM_GLOW_HALO_H } from "@/ui/motion/header-polish";
import { router } from "@/ui/navigation";
import { pillSurface, surfaceStyle } from "@/ui/surfaces";
import { agendaTasks, myLaneTasks, WEEK_DAYS } from "../issues/team-board";
import { usePortalOn } from "../portal/hooks";
import { Face } from "../shared/Face";
import { useColors, useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { useSheetIfAny } from "../shared/SheetHost";
import {
  buildDailyBar,
  DAILY_ALL,
  DAILY_WAITING_LIMIT,
  type DailyDay,
  dailyWords,
  visibleDailyTasks,
} from "./daily-bar";
import type { WaitingItem } from "./waiting";

const CARD_RADIUS = 18;
const ROW_RADIUS = 12;

/**
 * What the day holds for the person, the numbers of "Hoje" (its panel): what waits on them, the posts to schedule, the
 * videos in review, and today's or tomorrow's tasks by teammate (`day`, `who`).
 */
export function useDailySummary(waitingItems: readonly WaitingItem[]) {
  const { i18n } = useTranslation();
  const w = dailyWords(i18n.language);
  const { org } = useOrg();
  const orgId = useOrgId();
  const meId = useMeId();
  const dir = useDirectory();
  const admin = can(org, "administrator");
  const portalOn = usePortalOn();
  const canAssign = can(org, "assign_work");

  const today = localDay(new Date());
  const agenda = useTeamAgenda(orgId, today, WEEK_DAYS, admin);
  const issues = useIssues(orgId);
  const reviews = useVideoReviews(orgId).data ?? [];
  const toSchedule = usePortalToSchedule(orgId, portalOn && canAssign).data?.items ?? [];

  const [day, setDay] = useState<DailyDay>("today");
  const [who, setWho] = useState<string>(DAILY_ALL);

  const laneTasks = useMemo(
    () => (admin ? agendaTasks(agenda.data) : myLaneTasks(issues.data, meId)),
    [admin, agenda.data, issues.data, meId],
  );
  const reviewCount = useMemo(() => reviews.filter((r) => r.status === "in_review").length, [reviews]);

  const summary = useMemo(
    () =>
      buildDailyBar({
        tasks: laneTasks,
        today,
        day,
        who,
        meId,
        nameOf: (a) => (a.type === "person" && a.id === meId ? w.you : dir.nameOf(a) || ""),
        waitingCount: waitingItems.length,
        toScheduleCount: toSchedule.length,
        reviewCount,
      }),
    [laneTasks, today, day, who, meId, w.you, dir, waitingItems.length, toSchedule.length, reviewCount],
  );
  return { summary, day, setDay, who, setWho, w };
}

/**
 * Option 3A ("Faixa única expansível"): compact one-line 44 px daily summary bar at the top of Conversas that expands
 * inline on tap to show what needs you (asks, approved posts, review count) and today/tomorrow tasks by teammate.
 * `panel`: the same, always open and without its own bar, inside the sheet of "Hoje" in the top bar (the owner's
 * second pass of 4 December 2026: the list starts the screen); a row that opens a place closes the sheet first.
 */
export function HomeDailyBar({
  waitingItems,
  panel = false,
  before,
  extraAlerts = 0,
}: {
  waitingItems: readonly WaitingItem[];
  panel?: boolean;
  /** In the panel: what comes under its title and before the day (the notices that stopped work). */
  before?: ReactNode;
  /** In the panel: those notices, counted in its title as the badge counts them. */
  extraAlerts?: number;
}) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const c = useColors();
  const { reducedMotion, scheme } = useTheme();
  const ink = glassInk(scheme);
  const { summary, day, setDay, who, setWho, w } = useDailySummary(waitingItems);
  const [opened, setOpen] = useState(false);
  const open = panel || opened;
  const chevRot = useSharedValue(0);
  useEffect(() => {
    chevRot.value = reducedMotion
      ? open
        ? 180
        : 0
      : withSpring(open ? 180 : 0, { mass: 1, damping: 20, stiffness: 280 });
  }, [open, reducedMotion, chevRot]);
  const chevStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${chevRot.value}deg` }] }));
  // Inside the sheet, a row closes it and then opens its place.
  const sheet = useSheetIfAny();
  const nav = useMemo(
    () =>
      panel && sheet
        ? {
            push: (href: Parameters<typeof router.push>[0]) => sheet.close(() => router.push(href)),
            navigate: (href: Parameters<typeof router.navigate>[0]) => sheet.close(() => router.navigate(href)),
          }
        : router,
    [panel, sheet],
  );

  if (!summary.hasContent && !panel) return null;

  const effectiveWho = who !== DAILY_ALL && summary.people.some((p) => p.key === who) ? who : DAILY_ALL;
  const headline = w.headline({
    alerts: summary.alertCount + extraAlerts,
    deliveries: summary.todayCount,
    reviews: summary.reviewCount,
  });
  const subline = open ? w.tapClose : w.tapOpen;
  const hasWaitingSection = waitingItems.length > 0 || summary.toScheduleCount > 0 || summary.reviewCount > 0;
  const hasAgendaSection = summary.todayCount > 0 || summary.tomorrowCount > 0;
  const visibleTasks = visibleDailyTasks(summary.tasks);
  const shownWaiting = waitingItems.slice(0, DAILY_WAITING_LIMIT);
  const extraWaiting = Math.max(0, waitingItems.length - shownWaiting.length);
  const cardBg = glassLook(scheme, "card").solid;
  const carbon = headerCarbonLook(scheme);
  const dayTotal = day === "today" ? summary.todayCount : summary.tomorrowCount;

  const toggleOpen = () => {
    haptics.selection();
    setOpen((prev) => !prev);
  };

  const drawer = (
    <Animated.View
      entering={reducedMotion || panel ? undefined : FadeIn.duration(160)}
      style={panel ? styles.panel : [styles.drawer, { borderTopColor: c.line }]}
    >
      {hasWaitingSection ? (
        <View style={styles.section}>
          <Text variant="label" style={[styles.secLabel, { color: ink.label }]}>
            {t("home.waiting.title")}
          </Text>

          {shownWaiting.map((item) => {
            const agentName = item.agentId ? dir.agentById.get(item.agentId)?.name : undefined;
            return (
              <Pressable
                key={item.key}
                onPress={() => (item.href ? nav.push(item.href as never) : nav.navigate("/activity"))}
                accessibilityRole="button"
                accessibilityLabel={[agentName, item.title].filter(Boolean).join(" ")}
                style={({ pressed }) => [
                  styles.rowCard,
                  surfaceStyle(pillSurface(scheme), ROW_RADIUS),
                  pressed && styles.pressed,
                ]}
              >
                {item.agentId ? (
                  <Face who={{ type: "agent", id: item.agentId }} size={24} live={false} />
                ) : (
                  <View style={[styles.iconTile, { backgroundColor: c.plate }]}>
                    <Icon name="bell" size={14} color={c.amberInk} />
                  </View>
                )}
                <View style={styles.rowText}>
                  <Text variant="subhead" style={styles.rowTitle} numberOfLines={1}>
                    {item.title}
                  </Text>
                  {agentName ? (
                    <Text variant="footnote" tone="muted" numberOfLines={1}>
                      {agentName}
                    </Text>
                  ) : null}
                </View>
                <Icon name="right" size={14} color={c.faint} />
              </Pressable>
            );
          })}

          {extraWaiting > 0 ? (
            <Pressable
              onPress={() => nav.navigate("/activity")}
              accessibilityRole="button"
              accessibilityLabel={w.moreWaiting(extraWaiting)}
              style={({ pressed }) => [styles.stripRow, { backgroundColor: c.plateSoft }, pressed && styles.pressed]}
            >
              <Text variant="footnote" style={[styles.stripStrong, { color: c.amberInk }]}>
                {w.moreWaiting(extraWaiting)}
              </Text>
              <View style={styles.stripTrail}>
                <Text variant="footnote" tone="faint">
                  {w.open}
                </Text>
                <Icon name="right" size={13} color={c.faint} />
              </View>
            </Pressable>
          ) : null}

          {summary.toScheduleCount > 0 ? (
            <Pressable
              onPress={() => nav.navigate("/portal")}
              accessibilityRole="button"
              accessibilityLabel={w.toScheduleLine(summary.toScheduleCount)}
              style={({ pressed }) => [styles.stripRow, { backgroundColor: c.plateSoft }, pressed && styles.pressed]}
            >
              <Text variant="footnote" style={[styles.stripStrong, { color: c.ink }]} numberOfLines={1}>
                {w.toScheduleLine(summary.toScheduleCount)}
              </Text>
              <View style={styles.stripTrail}>
                <Text variant="footnote" tone="faint">
                  {w.open}
                </Text>
                <Icon name="right" size={13} color={c.faint} />
              </View>
            </Pressable>
          ) : null}

          {summary.reviewCount > 0 ? (
            <Pressable
              onPress={() => nav.navigate("/reviews")}
              accessibilityRole="button"
              accessibilityLabel={`${t("lab.home.review")} ${w.reviewLine(summary.reviewCount)}`}
              style={({ pressed }) => [styles.stripRow, { backgroundColor: c.plateSoft }, pressed && styles.pressed]}
            >
              <View style={styles.stripText}>
                <Text variant="footnote" style={[styles.stripStrong, { color: c.ink }]} numberOfLines={1}>
                  {t("lab.home.review")}
                </Text>
                <Text variant="footnote" tone="muted" numberOfLines={1}>
                  {w.reviewLine(summary.reviewCount)}
                </Text>
              </View>
              <View style={styles.stripTrail}>
                <Text variant="footnote" tone="faint">
                  {w.open}
                </Text>
                <Icon name="right" size={13} color={c.faint} />
              </View>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {hasAgendaSection ? (
        <View style={styles.section}>
          <View style={styles.agendaHead}>
            <Text variant="label" style={[styles.secLabel, { color: ink.label }]}>
              {t("home.agenda.title")}
            </Text>
            <Segmented
              items={[
                { key: "today", label: t("home.agenda.todayChip") },
                { key: "tomorrow", label: t("home.agenda.tomorrowChip") },
              ]}
              value={day}
              onChange={(k) => {
                setDay(k as DailyDay);
                setWho(DAILY_ALL);
              }}
            />
          </View>

          {summary.people.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              <Pressable
                onPress={() => {
                  haptics.selection();
                  setWho(DAILY_ALL);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: effectiveWho === DAILY_ALL }}
                style={({ pressed }) => [
                  styles.chip,
                  { backgroundColor: effectiveWho === DAILY_ALL ? c.ink : c.plate },
                  pressed && styles.pressed,
                ]}
              >
                <Text
                  variant="footnote"
                  style={[styles.chipText, { color: effectiveWho === DAILY_ALL ? c.bg : c.muted }]}
                >
                  {`${t("home.agenda.everyone")} ${dayTotal}`}
                </Text>
              </Pressable>
              {summary.people.map((p) => {
                const active = effectiveWho === p.key;
                return (
                  <Pressable
                    key={p.key}
                    onPress={() => {
                      haptics.selection();
                      setWho(p.key);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.chip,
                      { backgroundColor: active ? c.ink : c.plate },
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text variant="footnote" style={[styles.chipText, { color: active ? c.bg : c.muted }]}>
                      {`${p.name} ${p.count}`}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}

          {visibleTasks.items.length > 0 ? (
            <View style={styles.tasks}>
              {visibleTasks.items.map((task, idx) => {
                const statusWord = task.late
                  ? w.late
                  : task.status === "in_progress" || task.status === "in_review"
                    ? t(`home.agenda.status.${task.status}`)
                    : task.blocked
                      ? t("home.agenda.blocked")
                      : null;
                const metaParts = [task.project ?? "", `#${task.number}`].filter(Boolean).join(" · ");
                return (
                  <Pressable
                    key={task.id}
                    onPress={() => nav.push(`/issues/${task.number}`)}
                    accessibilityRole="button"
                    accessibilityLabel={task.title}
                    style={({ pressed }) => [
                      styles.taskRow,
                      { backgroundColor: c.plateSoft },
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={[styles.numBadge, { backgroundColor: c.plate }]}>
                      <Text variant="caption" style={[styles.numText, { color: c.muted }]}>
                        {String(idx + 1)}
                      </Text>
                    </View>
                    <View style={styles.taskBody}>
                      <Text variant="subhead" style={styles.taskTitle} numberOfLines={2}>
                        {task.title}
                      </Text>
                      <View style={styles.taskMeta}>
                        {statusWord ? (
                          <Text
                            variant="footnote"
                            style={[styles.metaTag, { color: task.late || task.blocked ? c.amberInk : c.info }]}
                          >
                            {statusWord}
                          </Text>
                        ) : null}
                        <Text variant="footnote" tone="muted" numberOfLines={1} style={styles.shrink}>
                          {metaParts}
                        </Text>
                      </View>
                    </View>
                    {effectiveWho === DAILY_ALL ? (
                      <View style={[styles.whoTag, { backgroundColor: c.plate }]}>
                        <Text variant="caption" style={[styles.whoText, { color: c.muted }]} numberOfLines={1}>
                          {task.assigneeName}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Text variant="footnote" tone="muted" style={styles.emptyDay}>
              {t("home.agenda.noneDay")}
            </Text>
          )}

          <Pressable
            onPress={() => nav.push("/issues")}
            accessibilityRole="button"
            accessibilityLabel={w.seeAgenda}
            style={({ pressed }) => [styles.footer, { borderTopColor: c.line }, pressed && styles.pressed]}
          >
            <Text variant="footnote" style={[styles.footerLink, { color: c.greenText }]}>
              {w.seeAgenda}
            </Text>
            <View style={styles.stripTrail}>
              {visibleTasks.more > 0 ? (
                <Text variant="footnote" tone="faint">
                  {w.moreTasks(visibleTasks.more)}
                </Text>
              ) : null}
              <Icon name="right" size={13} color={c.greenText} />
            </View>
          </Pressable>
        </View>
      ) : null}
    </Animated.View>
  );

  // In the sheet of "Hoje": the drawer alone, its own title over it.
  if (panel)
    return (
      <View style={styles.panel}>
        <Text variant="display2">{summary.hasContent || extraAlerts > 0 ? headline : t("home.agenda.todayChip")}</Text>
        {before}
        {summary.hasContent ? drawer : null}
      </View>
    );

  return (
    <View style={styles.wrap}>
      <GlassCard kind="card" radius={CARD_RADIUS} style={[styles.card, { backgroundColor: carbon.dailyCardFill }]}>
        <Pressable
          onPress={toggleOpen}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${headline}. ${subline}`}
          style={({ pressed }) => [styles.head, pressed && styles.pressed]}
        >
          <View style={styles.headLeft}>
            <View style={styles.headTitleRow}>
              <View
                style={[
                  styles.dot,
                  { backgroundColor: summary.alertCount > 0 || summary.todayCount > 0 ? c.green : c.faint },
                ]}
              />
              {/* Whole at any text size: it wraps rather than ending in "…" (rule 17), and grows as the page's title
                  does, at most twice. */}
              <Text variant="subhead" style={styles.headTitle} maxFontSizeMultiplier={2}>
                {headline}
              </Text>
            </View>
          </View>

          <View style={styles.headRight}>
            {summary.stackPeople.length > 0 ? (
              <View style={styles.stack}>
                {summary.stackPeople.map((p, i) => (
                  <View
                    key={p.key}
                    style={[styles.ring, { borderColor: cardBg, marginLeft: i > 0 ? -6 : 0 }]}
                    accessible={false}
                  >
                    <Face who={p.assignee} size={20} radius={10} live={false} />
                  </View>
                ))}
              </View>
            ) : null}
            <Animated.View style={chevStyle}>
              <Icon name="chev" size={14} color={c.muted} />
            </Animated.View>
          </View>
        </Pressable>

        {open ? drawer : null}
      </GlassCard>
      {/* Thin travelling green gradient line ONLY on the daily card's bottom edge, with a faint halo underneath. */}
      <BottomEdgeGlow insetFraction={0.1} style={styles.edgeGlow} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: SCREEN_X, paddingTop: 12, paddingBottom: 0 },
  card: { overflow: "hidden" },
  edgeGlow: { position: "absolute", left: SCREEN_X, right: SCREEN_X, bottom: -BOTTOM_GLOW_HALO_H },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    // One line (the owner's pass of 4 December 2026): what the day holds and the chevron; "Toque para ver…" is said
    // to screen readers only.
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headLeft: { flex: 1, minWidth: 0 },
  headTitleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  dot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  headTitle: { fontWeight: weights.bold, flexShrink: 1 },
  headRight: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 },
  stack: { flexDirection: "row", alignItems: "center" },
  ring: { borderRadius: 12, borderWidth: 2, overflow: "hidden" },
  drawer: { borderTopWidth: StyleSheet.hairlineWidth, padding: 14, gap: 14 },
  // The sheet's panel: its sections 14 apart, on the sheet's own sides.
  panel: { gap: 14 },
  section: { gap: 8 },
  secLabel: { fontWeight: weights.bold, textTransform: "uppercase", letterSpacing: 0.5 },
  rowCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  iconTile: { width: 24, height: 24, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  rowText: { flex: 1, minWidth: 0, gap: 1 },
  rowTitle: { fontWeight: weights.semibold },
  stripRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 38,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  stripText: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 },
  stripStrong: { fontWeight: weights.semibold },
  stripTrail: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  agendaHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 },
  chips: { gap: 6, paddingVertical: 2 },
  chip: { minHeight: 30, paddingHorizontal: 11, paddingVertical: 5, borderRadius: 999, justifyContent: "center" },
  chipText: { fontWeight: weights.semibold },
  tasks: { gap: 6 },
  taskRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: ROW_RADIUS,
  },
  numBadge: { width: 18, height: 18, borderRadius: 6, alignItems: "center", justifyContent: "center", marginTop: 1 },
  numText: { fontWeight: weights.bold, fontVariant: ["tabular-nums"] },
  taskBody: { flex: 1, minWidth: 0, gap: 2 },
  taskTitle: { fontWeight: weights.semibold, lineHeight: 18 },
  taskMeta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  metaTag: { fontWeight: weights.semibold },
  shrink: { flexShrink: 1, minWidth: 0 },
  whoTag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, marginTop: 1, maxWidth: 92 },
  whoText: { fontWeight: weights.semibold },
  emptyDay: { paddingVertical: 6, paddingHorizontal: 2 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 10,
    marginTop: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerLink: { fontWeight: weights.semibold },
  pressed: { opacity: 0.72 },
});
