import { useAiLimits } from "@talos/client";
import { shownAiLimits } from "@talos/client/lib/ai-limits";
import { namesText } from "@talos/client/lib/format";
import { outageKey } from "@talos/client/lib/outages";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { DB_DARK, DB_FONTES } from "@/brand/tokens";
import { STORED } from "@/lib/storage";
import { Icon, useTheme } from "@/ui";
import { glassBox, glassInk, glassLook } from "@/ui/glass-look";
import { PressScale } from "@/ui/PressScale";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { HouseTextsNotice, useHouseNotice } from "../agents/HouseTexts";
import { AiLimitNotices } from "../ai/AiLimitNotices";
import { noticeText } from "../outages/logic";
import { OutageNotices } from "../outages/OutageNotice";
import { useMachineOutages } from "../outages/queries";
import { closedNotices, useNoticeClosings } from "../shared/closed-notices";
import { useOrgId } from "../shared/hooks";
import { useSheet } from "../shared/SheetHost";

/** A sentence's own end, dropped where the parts are joined with " · " ("Rosa parou." · …). */
const END = /[.。．]\s*$/u;

/**
 * What stopped someone's work, in a few words each: "Rosa parou" for an AI account at its limit with agents stopped
 * on it, "O MacBook Air desconectou" for a computer offline with agents waiting, from the notices' own words. Closed
 * ones stay closed, as in the notices, and leave these words the moment they are closed.
 */
export function useStoppedParts() {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const ai = useAiLimits(orgId).data?.alerts;
  const { outages } = useMachineOutages();
  const house = useHouseNotice();
  useNoticeClosings();
  const closedAi = closedNotices(STORED.aiLimitsDismissed);
  const closedOutages = closedNotices(STORED.outagesDismissed);
  const parts = [
    ...shownAiLimits(ai, closedAi).map((a) =>
      t("aiLimit.stopped", {
        count: a.agents.length,
        names: namesText(
          t,
          a.agents.map((x) => x.name),
          2,
        ),
      }),
    ),
    ...outages.filter((o) => !closedOutages.includes(outageKey(o))).map((o) => noticeText(t, o).title),
    ...(house ? [t("dougTeam.away.title")] : []),
  ].map((p) => p.replace(END, ""));
  return { parts };
}

/**
 * What stopped work as one row inside "Hoje" (the owner, 4 December 2026: not a strip over the list): an amber dot,
 * its words, a chevron. A tap opens the notices whole in a sheet, with their ways out (a backup account, another AI,
 * another computer) and their ×.
 */
export function StoppedRow({ parts }: { parts: readonly string[] }) {
  const sheet = useSheet();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const plate = glassLook(scheme, "plate");
  const line = parts.join(" · ");
  return (
    <PressScale
      onPress={() => sheet.open(<StoppedSheet />)}
      accessibilityRole="button"
      accessibilityLabel={line}
      to={0.98}
      fill={false}
    >
      <View style={[styles.row, glassBox(plate, ROW_RADIUS), { backgroundColor: plate.solid }]}>
        <View style={[styles.dot, { backgroundColor: DB_DARK.atencao }]} />
        <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.line, { color: ink.ink }]}>
          {line}
        </RNText>
        <View>
          <Icon name="right" size={14} color={ink.ink2} />
        </View>
      </View>
    </PressScale>
  );
}

/** The notices whole, in the sheet the row opens. With its last notice closed or over, it closes: never empty. */
function StoppedSheet() {
  const sheet = useSheet();
  const nothing = useStoppedParts().parts.length === 0;
  useEffect(() => {
    if (nothing) sheet.close();
  }, [nothing, sheet]);
  return (
    <View style={styles.sheet}>
      <AiLimitNotices flush />
      <OutageNotices flush />
      <HouseTextsNotice flush />
    </View>
  );
}

/** The row's corner inside "Hoje": the card's 22 less the 8 around it (rounded inside rounded). */
const ROW_RADIUS = 14;

const styles = StyleSheet.create({
  row: {
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  // Whole, never cut (rule 17): two causes at a large text size take two lines.
  line: { flex: 1, minWidth: 0, fontFamily: DB_FONTES.texto500, fontSize: 14, lineHeight: 19 },
  sheet: { gap: 12, paddingBottom: 8 },
});
