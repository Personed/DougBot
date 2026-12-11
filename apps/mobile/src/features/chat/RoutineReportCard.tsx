import { type Routine, useRoutines } from "@talos/client";
import { ROUTINE_REPORT_SECTIONS, type RoutineReportParts } from "@talos/client/lib/routines";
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
 * (who set it up, when it runs), what it checked, what is missing and what comes next, what is out of its reach, and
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
  const routines = useRoutines(useOrgId());
  const routine = routines.data?.find((r) => r.id === routineId) ?? null;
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

  if (parts.nothingNew)
    return (
      <View style={[frame, styles.quiet]}>
        <Head title={title} routine={routine} />
        <Text variant="subhead" tone="ink2">
          {parts.headline}
        </Text>
        {full}
        {fullText}
      </View>
    );

  return (
    <View style={frame}>
      <Head title={title} routine={routine} />
      {routine ? <Why routine={routine} /> : null}
      {parts.headline ? (
        <Text variant="subhead" tone="ink2">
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
        <Pressable
          onPress={() => router.push(routineHref(routineId))}
          accessibilityRole="link"
          hitSlop={6}
          style={styles.toggle}
        >
          <Text variant="subhead" style={styles.strong}>
            {t("channel.routineCard.open")}
          </Text>
        </Pressable>
        {routine?.canManage && routine.active ? <PauseButton routine={routine} /> : null}
      </View>
      {fullText}
    </View>
  );
}

/** The routine's mark, what it is about and when it runs. */
function Head({ title, routine }: { title: string; routine: Routine | null }) {
  const { colors } = useTheme();
  const when = useWhenText();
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
  part: { gap: 2 },
  label: { flexDirection: "row", alignItems: "center", gap: 6 },
  blocked: { flexDirection: "row", gap: 8, alignItems: "flex-start", padding: 10, borderRadius: 12 },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 4 },
  toggle: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: TOOL_H },
  report: { borderLeftWidth: 2, paddingLeft: 10 },
});
