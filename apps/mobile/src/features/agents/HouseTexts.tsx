import { useHouseAway } from "@talos/client";
import { type HouseAway, houseAwayKey, houseNoticeShows, mayAskHouseAgain } from "@talos/client/lib/house-texts";
import { can } from "@talos/client/lib/permissions";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, IconButton, Text } from "@/ui";
import { noticeClosed, useNoticeClosings } from "../shared/closed-notices";
import { useDirectory, useOrgId } from "../shared/hooks";
import { useSurface } from "../shared/parts";

// A server that has the house's material by reference and not its text now
// (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): an agent's screens say so where they say "from the
// Doug team", and its owner is told on Conversas.

/** Why the house's text is away, on the screen of something made from it; null while it is here. */
export function useHouseAwayHere(house: boolean | undefined): HouseAway | null {
  const { i18n } = useTranslation();
  const { away } = useHouseAway(useOrgId(), i18n.language, Boolean(house));
  return house ? away : null;
}

/** The words on something made from the house's material: whose its text is, or why it's away now. */
export function useHouseLine(house: boolean | undefined) {
  const { t } = useTranslation();
  const away = useHouseAwayHere(house);
  return away ? t(houseAwayKey(away)) : t("agent.houseInstructions");
}

/**
 * The words of a row about the instructions of an agent made from the house's material, in a few: the Doug team's, or
 * that they are away now (why is the screen's own note, `HouseAwayNote`). Null for any other agent.
 */
export function useHouseRow(house: boolean | undefined) {
  const { t } = useTranslation();
  const away = useHouseAwayHere(house);
  return house ? t(away ? "dougTeam.away.row" : "skills.source.house") : null;
}

/** On an agent's profile: why it is without the house's instructions and skills; nothing while it has them. */
export function HouseAwayNote({ house }: { house: boolean | undefined }) {
  const { t } = useTranslation();
  const surface = useSurface();
  const away = useHouseAwayHere(house);
  if (!away) return null;
  return (
    <View style={[styles.card, styles.stretch, surface]}>
      <Text variant="small" tone="ink" accessibilityRole="alert">
        {t(houseAwayKey(away))}
      </Text>
    </View>
  );
}

/** The notice closed since the app opened: the next launch shows it again while it holds. */
let closed = false;

/** The owner's notice: why it shows, or null (nothing is away, it isn't this person's to hear, or they closed it). */
export function useHouseNotice() {
  const { i18n } = useTranslation();
  const { org } = useOrg();
  const orgId = useOrgId();
  const dir = useDirectory();
  const asks = can(org, "manage_agents") && dir.agents.some((a) => a.houseInstructions);
  const { away, retry, asking } = useHouseAway(orgId, i18n.language, asks);
  useNoticeClosings();
  if (!away || closed || !houseNoticeShows(away, org, dir.agents)) return null;
  return {
    away,
    retry: mayAskHouseAgain(away, org) ? retry : null,
    asking,
    close: () => {
      closed = true;
      noticeClosed();
    },
  };
}

/** On Conversas, with the other notices (and inside "Hoje"'s sheet, `flush`), as on the web. */
export function HouseTextsNotice({ flush = false }: { flush?: boolean } = {}) {
  const { t } = useTranslation();
  const surface = useSurface();
  const notice = useHouseNotice();
  if (!notice) return null;
  return (
    <View style={flush ? null : styles.list}>
      <View style={[styles.card, surface]}>
        <View style={styles.top}>
          <Text variant="small" tone="ink" style={styles.words} accessibilityRole="alert">
            {t(houseAwayKey(notice.away))}
          </Text>
          <View style={styles.close}>
            <IconButton icon="x" label={t("common.close")} onPress={notice.close} />
          </View>
        </View>
        {notice.retry ? (
          <Button
            variant="secondary"
            size="sm"
            wide
            label={t("common.retry")}
            loading={notice.asking}
            onPress={notice.retry}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 },
  card: { borderRadius: 20, paddingHorizontal: 14, paddingVertical: 12, gap: 10 },
  stretch: { alignSelf: "stretch", marginTop: 12 },
  top: { flexDirection: "row", alignItems: "flex-start", gap: 4 },
  words: { flex: 1, minWidth: 0 },
  // The × stands in the card's corner without making the card taller than its words.
  close: { marginTop: -10, marginBottom: -8, marginRight: -12 },
});
