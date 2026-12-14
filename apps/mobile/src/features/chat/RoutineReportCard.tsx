import { type Routine, useRoutineById, useRoutines } from "@talos/client";
import { ROUTINE_REPORT_SECTIONS, type RoutineMetric, type RoutineReportParts } from "@talos/client/lib/routines";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, StyleSheet, View } from "react-native";
import { Button, CARD_PAD, Icon, type IconName, Text, TOOL_H, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { routineHref } from "../links/logic";
import { useRoutineControls, useWhenText } from "../routines/hooks";
import { useDirectory, useMeId, useOrgId } from "../shared/hooks";
import { MessageText } from "./MessageText";

/** Each list's mark: what it checked, what is missing, what comes next. */
const SECTION_MARK: Record<(typeof ROUTINE_REPORT_SECTIONS)[number], IconName> = {
  checked: "check",
  missing: "clock",
  next: "right",
};

/**
 * A routine's report as a card (`meta.routineReport`), the web's `RoutineReportCard`: what it is about and why it came
 * (who set it up, when it runs), its numbers first as tiles, what it checked, what is missing and what comes next, what is out of its reach, and
 * the full text on demand. Nothing new since the last report: one line. "Ver rotina" opens its screen.
 */
export function RoutineReportCard({
  routineId,
  name,
  parts,
  text,
}: {
  routineId: string;
  name: string;
  parts: RoutineReportParts;
  text: string;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const routine = useRoutineById(useOrgId(), routineId).data ?? null;
  const [open, setOpen] = useState(false);
  const title = routine?.name.trim() || name;
  const mark: Record<(typeof ROUTINE_REPORT_SECTIONS)[number], string> = {
    checked: colors.greenText,
    missing: colors.warn,
    next: colors.inkMuted,
  };
  const full = text.trim() ? (
    <Pressable
      onPress={() => setOpen((o) => !o)}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      hitSlop={6}
      style={styles.toggle}
    >
      <Text variant="subhead" style={styles.strong}>
        {open
          ? t("channel.routineCard.hideFull")
          : parts.nothingNew
            ? t("channel.routineCard.details")
            : t("channel.routineCard.full")}
      </Text>
    </Pressable>
  ) : null;
  const fullText = open ? (
    <View style={[styles.report, { borderLeftColor: colors.line }]}>
      <MessageText body={text} />
    </View>
  ) : null;
  const frame = [styles.card, { backgroundColor: colors.raised, borderColor: colors.glassEdge }];
  const details = routine ? (
    <Pressable
      onPress={() => router.push(routineHref(routineId))}
      accessibilityRole="link"
      hitSlop={6}
      style={styles.toggle}
    >
      <Text variant="subhead" style={styles.strong}>
        {t("channel.routineCard.open")}
      </Text>
      <Icon name="right" size={14} color={colors.inkMuted} />
    </Pressable>
  ) : null;

  if (parts.nothingNew)
    return (
      <View style={[frame, styles.quiet]}>
        <Head title={title} routine={routine} />
        <Text variant="subhead" tone="ink2">
          {parts.headline}
        </Text>
        {full || details ? (
          <View style={styles.acts}>
            {full}
            {details}
          </View>
        ) : null}
        {fullText}
      </View>
    );

  return (
    <View style={frame}>
      <Head title={title} routine={routine} />
      {routine ? <Why routine={routine} /> : null}
      {parts.metrics.length > 0 ? <Metrics metrics={parts.metrics} /> : null}
      {parts.headline ? (
        <Text variant="callout" style={styles.strong}>
          {parts.headline}
        </Text>
      ) : null}
      {ROUTINE_REPORT_SECTIONS.filter((k) => parts[k].length > 0).map((k) => (
        <View key={k} style={styles.part}>
          <View style={styles.label}>
            <Icon name={SECTION_MARK[k]} size={14} color={mark[k]} />
            <Text variant="subhead" style={styles.strong}>
              {t(`channel.routineCard.${k}`)}
            </Text>
          </View>
          {parts[k].map((item) => (
            <Text key={item} variant="subhead" tone="ink2">
              {item}
            </Text>
          ))}
        </View>
      ))}
      {parts.blocked ? (
        <View style={[styles.blocked, { backgroundColor: colors.warnSoft }]} accessibilityRole="text">
          <Icon name="info" size={16} color={colors.warn} />
          <Text variant="footnote" style={styles.grow}>
            {parts.blocked}
          </Text>
        </View>
      ) : null}
      <View style={styles.acts}>
        {full}
        {details}
        {routine?.canManage && routine.active ? <PauseButton routine={routine} /> : null}
      </View>
      {fullText}
    </View>
  );
}

/** The report's scoreboard, the web's `Metrics`: two tiles to a row, what each counts, its value and its note. */
function Metrics({ metrics }: { metrics: RoutineMetric[] }) {
  const { colors } = useTheme();
  const tone = { good: "ok", bad: "danger" } as const;
  return (
    <View style={styles.metrics}>
      {metrics.map((m) => (
        <View
          key={m.label}
          style={[styles.metric, { backgroundColor: colors.sunken, borderColor: colors.line }]}
          accessible
          accessibilityLabel={[m.label, m.value, m.note].filter(Boolean).join(", ")}
        >
          <Text variant="caption" tone="muted">
            {m.label}
          </Text>
          <Text variant="title2" style={styles.value}>
            {m.value}
          </Text>
          {m.note ? (
            <Text variant="caption" tone={m.tone ? tone[m.tone] : "muted"}>
              {m.note}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** The routine's mark, what it is about and when it runs. */
function Head({ title, routine }: { title: string; routine: Routine | null }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const when = useWhenText(routine?.trigger.type === "email");
  return (
    <View style={styles.head}>
      <View style={styles.markLine}>
        <Icon name="routines" size={16} color={colors.agent} />
      </View>
      <View style={styles.grow}>
        <Text variant="callout" style={styles.title}>
          {title}
        </Text>
        {routine ? (
          <Text variant="footnote" tone="muted">
            {routine.state === "paused" ? `${t("routines.paused")} · ` : ""}
            {when(routine)}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** Why it came: who set it up, and when. */
function Why({ routine }: { routine: Routine }) {
  const { t, i18n } = useTranslation();
  const meId = useMeId();
  const dir = useDirectory();
  const by = routine.createdByUserId;
  if (!by) return null;
  const date = new Date(routine.createdAt).toLocaleDateString(i18n.language, { day: "numeric", month: "short" });
  return (
    <Text variant="footnote" tone="muted">
      {by === meId
        ? t("channel.routineCard.whyYou", { date })
        : t("channel.routineCard.whyOther", { date, name: dir.nameOf({ type: "person", id: by }) })}
    </Text>
  );
}

function PauseButton({ routine }: { routine: Routine }) {
  const { t } = useTranslation();
  const controls = useRoutineControls(routine);
  return (
    <Button
      variant="ghost"
      size="sm"
      label={t("channel.routineCard.pause")}
      loading={controls.action.isPending}
      onPress={() => controls.setActive(false)}
    />
  );
}

const styles = StyleSheet.create({
  card: { gap: 12, padding: CARD_PAD, borderRadius: 22, borderWidth: 1, alignSelf: "stretch" },
  quiet: { gap: 8 },
  head: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
  // The mark in the middle of the title's first line.
  markLine: { height: 22, justifyContent: "center" },
  grow: { flex: 1, minWidth: 0 },
  title: { fontWeight: "650" as "600" },
  strong: { fontWeight: "600" },
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  // Two to a row: half the row less half the gap between them.
  metric: {
    flexBasis: "47%",
    flexGrow: 1,
    minWidth: 0,
    gap: 2,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  value: { fontWeight: "650" as "600", fontVariant: ["tabular-nums"] },
  part: { gap: 2 },
  label: { flexDirection: "row", alignItems: "center", gap: 6 },
  blocked: { flexDirection: "row", gap: 8, alignItems: "flex-start", padding: 10, borderRadius: 12 },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 4 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: TOOL_H },
  report: { borderLeftWidth: 2, paddingLeft: 10 },
});
