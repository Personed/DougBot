import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { Button, CARD_PAD, Text } from "@/ui";
import { DougLogo } from "@/ui/DougLogo";
import { useCreateAgent } from "../agents/elsewhere";
import { mayCreate } from "../new/logic";
import { FirstUse } from "../shared/FirstUse";
import { useColors } from "../shared/hooks";
import { useSurface } from "../shared/parts";

/**
 * Conversas with nothing in it yet (no agent at all, rare: a new workspace has the Doug): TALOS's official logo, the
 * title, one line and one primary "Criar meu primeiro agente", which asks the right hand. No ready-made requests
 * under it (the redesign's rule 1: no suggestions to tap) and only the brand's colors. Who can't create agents gets
 * the place's line instead.
 */
export function FirstAgentEmpty() {
  const { t } = useTranslation();
  const _c = useColors();
  const surface = useSurface();
  const { org } = useOrg();
  // A first agent is asked of the right hand, the example's words already in its field.
  const newAgent = useCreateAgent();
  if (!mayCreate(org, "agent")) return <FirstUse place="agents" acts={false} />;
  return (
    <View>
      <View style={[styles.empty, surface]}>
        <View style={styles.emptySky}>
          <DougLogo size={78} />
        </View>
        <Text variant="display2" style={styles.center} accessibilityRole="header">
          {t("mobile.chats.first.title")}
        </Text>
        <Text variant="small" tone="muted" style={[styles.center, styles.emptyText]}>
          {t("mobile.homeNow.first.subtitle")}
        </Text>
        <View style={styles.acts}>
          <Button
            variant="primary"
            wide
            icon="plus"
            label={t("mobile.homeNow.first.create")}
            onPress={() => newAgent()}
          />
        </View>
      </View>
    </View>
  );
}

/** The empty state's card: its padding, which the logo's band runs past to the card's edges. */
const EMPTY_PAD = CARD_PAD;

const styles = StyleSheet.create({
  empty: {
    marginHorizontal: 16,
    marginTop: 6,
    borderRadius: 20,
    overflow: "hidden",
    padding: EMPTY_PAD,
    paddingTop: 0,
  },
  emptySky: {
    height: 150,
    marginHorizontal: -EMPTY_PAD,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 6,
  },
  center: { textAlign: "center" },
  emptyText: { marginTop: 6, marginBottom: 20 },
  acts: { gap: 8 },
});
