import type { PlanCard, PortalPlan } from "@talos/client";
import {
  type PortalCalendarBy,
  type PortalCalendarEntry,
  portalCalendar,
  portalMonthName,
} from "@talos/client/lib/portal";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { haptics, Icon, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { usePortalWords } from "./hooks";
import { glassBoardPaint, monthCells, stageDot, todayYmd } from "./model";
import { BoardCard } from "./PlanBoard";
import { openPost } from "./parts";

/** How many of a day's posts show as dots before the day's list says the rest. */
const DAY_DOTS = 3;

/**
 * The schedule as a calendar (ADR 9001 §8, the web's `PlanCalendar`; the redesign's `cal`): a month from Monday on one
 * glass card, each day with a dot per post in its stage's color, today ringed in lime, the chosen day in clear glass;
 * under it that day's cards as the board draws them. "Data do post" or "Data de produção" says which day counts.
 */
export function PlanCalendar({
  client,
  plan,
  numbers,
}: {
  client: string;
  plan: PortalPlan;
  numbers: Map<string, number>;
}) {
  const { t, i18n } = useTranslation();
  const w = usePortalWords();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const dark = scheme === "dark";
  const paint = glassBoardPaint(dark);
  const insets = useSafeAreaInsets();
  const today = todayYmd();
  const [month, setMonth] = useState(() => ({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 }));
  const [by, setBy] = useState<PortalCalendarBy>("post");
  const [day, setDay] = useState(today);
  const days = useMemo(() => portalCalendar(plan, by), [plan, by]);
  const cells = useMemo(() => monthCells(month.y, month.m), [month]);
  const name = portalMonthName(i18n.language, `${month.y}-${String(month.m + 1).padStart(2, "0")}`);
  const weekdays = cells
    .slice(0, 7)
    .map((c) => new Intl.DateTimeFormat(i18n.language, { weekday: "narrow" }).format(new Date(`${c.ymd}T12:00:00`)));
  const step = (by: number) => {
    haptics.selection();
    setMonth(({ y, m }) => {
      const d = new Date(y, m + by, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    });
  };
  const shown = days.get(day) ?? [];
  const dayName = new Intl.DateTimeFormat(i18n.language, { weekday: "long", day: "numeric", month: "long" }).format(
    new Date(`${day}T12:00:00`),
  );
  return (
    <ScrollView contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 24 }]}>
      <GlassCard lit radius={24} style={styles.cal}>
        <View style={styles.head}>
          <RNText accessibilityRole="header" style={[styles.month, { color: ink.ink }]}>
            {name.charAt(0).toLocaleUpperCase(i18n.language) + name.slice(1)}
          </RNText>
          <Pressable
            onPress={() => {
              haptics.selection();
              setBy((b) => (b === "post" ? "produce" : "post"));
            }}
            accessibilityRole="button"
            hitSlop={8}
            style={styles.by}
          >
            <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.byWord, { color: ink.ink3 }]}>
              {by === "post" ? t("mobile.vidro.board.calendar.byPost") : t("mobile.vidro.board.calendar.byProduce")}
            </RNText>
            <Icon name="down" size={12} color={ink.ink3} />
          </Pressable>
          <Pressable
            onPress={() => step(-1)}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.vidro.board.calendar.prev")}
            hitSlop={8}
            style={styles.arrow}
          >
            <Icon name="left" size={16} color={ink.ink2} />
          </Pressable>
          <Pressable
            onPress={() => step(1)}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.vidro.board.calendar.next")}
            hitSlop={8}
            style={styles.arrow}
          >
            <Icon name="right" size={16} color={ink.ink2} />
          </Pressable>
        </View>
        <View style={styles.grid}>
          {weekdays.map((d, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the seven weekdays never move
            <RNText key={i} style={[styles.weekday, { color: ink.ink3 }]}>
              {d.toLocaleUpperCase(i18n.language)}
            </RNText>
          ))}
          {cells.map((c) => {
            const dateWords = new Intl.DateTimeFormat(i18n.language, {
              weekday: "long",
              day: "numeric",
              month: "long",
            }).format(new Date(`${c.ymd}T12:00:00`));
            const dayEntries = days.get(c.ymd);
            const count = dayEntries?.length ?? 0;
            const dateWithToday =
              c.ymd === today ? `${dateWords}, ${t("mobile.vidro.board.calendar.today")}` : dateWords;
            const a11yLabel =
              count > 0 ? t("mobile.vidro.board.calendar.day", { day: dateWithToday, count }) : dateWithToday;
            return (
              <DayCell
                key={c.ymd}
                ymd={c.ymd}
                day={c.day}
                inMonth={c.inMonth}
                today={c.ymd === today}
                chosen={c.ymd === day}
                entries={dayEntries}
                a11yLabel={a11yLabel}
                dark={dark}
                onPick={setDay}
              />
            );
          })}
        </View>
      </GlassCard>
      <RNText style={[styles.dayLabel, { color: ink.ink3 }]}>
        {t("mobile.vidro.board.calendar.day", { day: dayName, count: shown.length })}
      </RNText>
      {shown.length === 0 ? (
        <RNText style={[styles.empty, { color: ink.ink3 }]}>{t("mobile.vidro.board.calendar.empty")}</RNText>
      ) : (
        <View style={styles.cards}>
          {shown.map((entry) =>
            entry.kind === "card" ? (
              <BoardCard
                key={`c${entry.id}`}
                w={w}
                card={entry.card as PlanCard}
                paint={paint}
                task={numbers.get(entry.id)}
                material={false}
                onMove={null}
                labels={plan.labels}
              />
            ) : (
              <Pressable
                key={`i${entry.id}`}
                onPress={() => openPost(client, entry.id)}
                accessibilityRole="button"
                accessibilityLabel={entry.title}
              >
                <GlassCard radius={14} style={styles.item}>
                  <View style={[styles.dot, { backgroundColor: stageDot(entry.stage, dark) }]} />
                  <RNText numberOfLines={2} style={[styles.itemWord, { color: ink.ink }]}>
                    {entry.title}
                  </RNText>
                  <Icon name="right" size={14} color={ink.ink3} />
                </GlassCard>
              </Pressable>
            ),
          )}
        </View>
      )}
    </ScrollView>
  );
}

const DayCell = memo(function DayCell({
  ymd,
  day,
  inMonth,
  today,
  chosen,
  entries,
  a11yLabel,
  dark,
  onPick,
}: {
  ymd: string;
  day: number;
  inMonth: boolean;
  today: boolean;
  chosen: boolean;
  entries: PortalCalendarEntry[] | undefined;
  a11yLabel: string;
  dark: boolean;
  onPick: (ymd: string) => void;
}) {
  const ink = glassInk(dark ? "dark" : "light");
  const n = entries?.length ?? 0;
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onPick(ymd);
      }}
      accessibilityRole="button"
      accessibilityState={{ selected: chosen }}
      accessibilityLabel={a11yLabel}
      style={[
        styles.cell,
        {
          backgroundColor: chosen
            ? dark
              ? "rgba(255, 255, 255, 0.12)"
              : "#FFFFFF"
            : dark
              ? "rgba(255, 255, 255, 0.02)"
              : "rgba(255, 255, 255, 0.4)",
        },
        today
          ? { borderWidth: 1.5, borderColor: dark ? "#D97706" : "#d8a100" }
          : chosen
            ? { borderWidth: 1, borderColor: dark ? "rgba(255, 255, 255, 0.22)" : "#FFFFFF" }
            : null,
      ]}
    >
      <RNText
        style={[
          styles.cellWord,
          {
            color: !inMonth
              ? dark
                ? "rgba(255, 255, 255, 0.2)"
                : "rgba(13, 14, 12, 0.22)"
              : today
                ? dark
                  ? "#F59E0B"
                  : "#92400e"
                : chosen
                  ? ink.ink
                  : ink.ink2,
          },
          today || chosen ? styles.cellBold : null,
        ]}
      >
        {String(day)}
      </RNText>
      {n > 0 ? (
        <View style={styles.dots}>
          {(entries ?? []).slice(0, DAY_DOTS).map((e) => (
            <View key={`${e.kind}${e.id}`} style={[styles.miniDot, { backgroundColor: stageDot(e.stage, dark) }]} />
          ))}
        </View>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 4, gap: 10 },
  cal: { padding: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 4 },
  month: { flex: 1, fontFamily: DB_FONTES.titulo800, fontSize: 16, letterSpacing: -0.3 },
  by: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, height: 32 },
  byWord: { fontFamily: DB_FONTES.texto400, fontSize: 12 },
  arrow: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  grid: { flexDirection: "row", flexWrap: "wrap", marginTop: 8, rowGap: 4 },
  weekday: {
    width: `${100 / 7}%`,
    textAlign: "center",
    fontFamily: DB_FONTES.texto400,
    fontSize: 10,
    paddingBottom: 4,
  },
  // A day: 44 tall, 11 round, 2 from its neighbours.
  cell: { width: `${100 / 7 - 1.2}%`, marginHorizontal: "0.6%", height: 44, borderRadius: 11, padding: 5 },
  cellWord: { fontFamily: DB_FONTES.texto400, fontSize: 11.5 },
  cellBold: { fontFamily: DB_FONTES.texto700 },
  dots: { position: "absolute", right: 5, bottom: 5, flexDirection: "row", gap: 2 },
  miniDot: { width: 5, height: 5, borderRadius: 3 },
  // Capitals drawn by the style, never by changing the translated words (ADR 0122).
  dayLabel: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 10.5,
    letterSpacing: 1.4,
    paddingHorizontal: 6,
    paddingTop: 6,
    textTransform: "uppercase",
  },
  empty: { fontFamily: DB_FONTES.texto400, fontSize: 14, textAlign: "center", paddingVertical: 24 },
  cards: { gap: 8 },
  item: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 12 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  itemWord: { flex: 1, fontFamily: DB_FONTES.texto500, fontSize: 14 },
});
