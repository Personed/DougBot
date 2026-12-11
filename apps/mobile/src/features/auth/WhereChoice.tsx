import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, StyleSheet, useWindowDimensions, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { Button, Icon, Text } from "@/ui";
import { AuthLink } from "@/ui/auth/AuthLink";
import { useTheme } from "@/ui/theme";

/**
 * The brand over the question: the name as the signature writes it (TALOS in Space Grotesk 700, IDENTIDADE.md §3),
 * what TALOS is in one line, then the question.
 */
export function WhereBrand() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const short = useWindowDimensions().height < SHORT;
  if (short)
    return (
      <Text variant="title" tone="ink" style={styles.center} accessibilityRole="header">
        {t("mobile.auth.where.title")}
      </Text>
    );
  return (
    <View style={styles.brand}>
      <RNText allowFontScaling={false} style={[styles.word, { color: colors.ink }]} accessibilityRole="header">
        <RNText allowFontScaling={false} style={styles.doug}>
          TALOS
        </RNText>
      </RNText>
      <Text variant="subhead" tone="muted" style={styles.center}>
        {t("mobile.auth.where.tagline")}
      </Text>
      <Text variant="title" tone="ink" style={[styles.center, styles.ask]} accessibilityRole="header">
        {t("mobile.auth.where.title")}
      </Text>
    </View>
  );
}

/**
 * The height under which the brand's name and line give their room to the answers: the logo above already says
 * TALOS, and the question and every answer fit with no scroll (an iPhone SE's 667, a large text size on 844).
 */
const SHORT = 760;

/**
 * The first question whenever someone signs in, "Where is your TALOS?" (docs/adr/doug-0060-animations.md, addendum
 * 2026-12-07): the QR code a computer shows comes first, as the only way into one's own server from here, so a person
 * reaches a server before any e-mail or Google button. TALOS Cloud, for who was invited there and the companies the
 * TALOS team set up, is the quieter answer under it. Where the code is and the address wait behind "Where's the QR
 * code?"; who has neither a code nor an invitation goes to the download page, to run their own.
 */
export function WhereChoice({
  current,
  onContinue,
  onScan,
  onAddress,
  onOther,
  onGet,
  onCloud,
}: {
  /** One's own server this phone already points at: its answer goes on there first. */
  current: string | null;
  onContinue: () => void;
  onScan: () => void;
  onAddress: () => void;
  /** Another server than `current`: the QR code, with its address under it. */
  onOther: () => void;
  /** How to install a server of one's own. */
  onGet: () => void;
  /** Sign in on TALOS Cloud, for who was invited there. */
  onCloud: () => void;
}) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [found, setFound] = useState(false);
  // On a short screen the answers stand 12 apart, so they and the line under them fit with no scroll.
  const short = useWindowDimensions().height < SHORT;
  return (
    <View style={[styles.list, short && styles.listShort]}>
      <View style={styles.actions}>
        {current ? (
          <>
            <Button
              variant="primary"
              wide
              glow
              label={t("mobile.auth.where.ownContinue", { host: current })}
              onPress={onContinue}
            />
            <Button variant="secondary" wide label={t("mobile.auth.where.ownOther")} onPress={onOther} />
          </>
        ) : (
          <Button
            variant="primary"
            wide
            glow
            leading={(color) => <Icon name="camera" size={18} color={color} />}
            label={t("mobile.auth.qr.scan")}
            onPress={onScan}
          />
        )}
      </View>
      <View style={styles.actions}>
        <Button variant="secondary" wide label={t("mobile.auth.where.cloudSignIn")} onPress={onCloud} />
        <Text variant="footnote" tone="muted" style={styles.center}>
          {t("mobile.auth.where.cloudFor")}
        </Text>
      </View>
      <View style={styles.find}>
        <Pressable
          onPress={() => setFound((open) => !open)}
          accessibilityRole="button"
          accessibilityState={{ expanded: found }}
          hitSlop={12}
          style={({ pressed }) => [styles.findRow, pressed ? { opacity: 0.6 } : null]}
        >
          <Text variant="subhead" tone="muted">
            {t("mobile.auth.where.findQr")}
          </Text>
          <View style={found ? styles.flipped : null}>
            <Icon name="chev" size={16} color={colors.ink2} />
          </View>
        </Pressable>
        {found ? (
          <View style={styles.found}>
            <Text variant="subhead" tone="muted" style={styles.center}>
              {t("mobile.auth.qr.where", { settings: t("shell.settings"), pair: t("shell.openOnPhone") })}
            </Text>
            <AuthLink label={t("mobile.auth.scan.typeAddress")} onPress={onAddress} />
          </View>
        ) : null}
      </View>
      {/* Neither a code nor an invitation (a curious download from a store): the download page, to run one's own. */}
      <AuthLink lead={t("mobile.auth.where.neither")} label={t("auth.flow.getServer")} onPress={onGet} />
    </View>
  );
}

const styles = StyleSheet.create({
  brand: { alignItems: "center", gap: 4 },
  word: {
    fontFamily: DB_FONTES.titulo500,
    fontWeight: "500",
    fontSize: 40,
    lineHeight: 48,
    letterSpacing: -1.4,
    textAlign: "center",
  },
  doug: { fontFamily: DB_FONTES.titulo800, fontWeight: "800" },
  center: { textAlign: "center" },
  ask: { marginTop: 16 },
  list: { gap: 24 },
  listShort: { gap: 16 },
  actions: { gap: 8 },
  find: { alignItems: "center", gap: 12 },
  findRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  flipped: { transform: [{ rotate: "180deg" }] },
  found: { alignItems: "center", gap: 12 },
});
