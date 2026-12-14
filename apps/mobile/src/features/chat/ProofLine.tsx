import type { Message } from "@talos/client";
import { calmProofOf, type ProofItem, type ProofKind, proofLine, proofOf } from "@talos/client/lib/proof";
import { calmChat } from "@talos/client/lib/simple-mode";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { openLink } from "@/lib/open-link";
import { useOrgMaybe } from "@/providers/org";
import { Icon, type IconName, Text, useTheme } from "@/ui";
import { router } from "@/ui/navigation";
import { useColors } from "../shared/hooks";
import { type CalmCardSurface, calmCardSurface } from "./bubble-glass";

const ICONS: Record<ProofKind, IconName> = {
  file: "file",
  image: "image",
  task: "issue",
  link: "link",
  action: "send",
};

/**
 * Proof on delivery (docs/adr/doug-0040-proof-on-delivery.md) on the phone: under an agent's reply, one quiet line of
 * what its run really delivered, each opening what it names (a file's screen, the task, the page in the browser). The
 * first few, then "+N", which shows the rest. The web's `ProofLine`, with the same rules (`proofOf`, `proofLine`).
 * `style`: its place inside another line (the folded work's, `WorkDetails`). In calm chat
 * (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-04) only files, pictures and pages.
 */
export function ProofLine({ message, style }: { message: Message; style?: StyleProp<ViewStyle> }) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const card = calmCardSurface(scheme);
  const [open, setOpen] = useState(false);
  const calm = calmChat(useOrgMaybe()?.org);
  const items = (calm ? calmProofOf : proofOf)(message.meta);
  if (message.author.type !== "agent" || items.length === 0) return null;
  const { shown, more } = proofLine(items, open);
  return (
    <View style={[styles.line, open && styles.open, style]} accessibilityLabel={t("deliveryProof.group")}>
      {shown.map((item) => (
        <Chip key={`${item.kind}:${item.ref ?? item.label}`} item={item} card={card} />
      ))}
      {more > 0 ? (
        <Pressable
          onPress={() => setOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={t("deliveryProof.showAll")}
          hitSlop={HIT}
          style={({ pressed }) => [
            styles.chip,
            { backgroundColor: card.chipBg, borderColor: card.chipBorder },
            pressed && styles.pressed,
          ]}
        >
          <Text variant="caption" tone="ink2" style={styles.tabular}>
            +{more}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Words this short never shrink in the line. */
const SHORT = 12;

/** Up and down to the 44 a finger needs; the chips stay crisp pills matching Web. */
const HIT = { top: 8, bottom: 8 };

function Chip({ item, card }: { item: ProofItem; card: CalmCardSurface }) {
  const { t } = useTranslation();
  const c = useColors();
  const label = item.kind === "image" ? item.label || t("deliveryProof.screenshot") : item.label;
  const ref = item.ref;
  const go =
    (item.kind === "file" || item.kind === "image") && ref
      ? () => router.push({ pathname: "/file/[id]", params: { id: ref } })
      : item.kind === "task" && ref
        ? () => router.push(`/issues/${ref}`)
        : item.kind === "link" && ref
          ? () => openLink(ref)
          : null;
  const inner = (
    <>
      <Icon name={ICONS[item.kind]} size={13} color={c.ink2} />
      <Text variant="caption" tone="ink2" style={styles.label} numberOfLines={1}>
        {label}
      </Text>
    </>
  );
  // A short one ("#42", "Print") keeps its words whole: only long names give way when the line is narrow.
  const short = label.length <= SHORT && styles.short;
  const surfaceStyle = { backgroundColor: card.chipBg, borderColor: card.chipBorder };
  if (!go) return <View style={[styles.chip, surfaceStyle, short]}>{inner}</View>;
  return (
    <Pressable
      onPress={go}
      accessibilityRole={item.kind === "link" ? "link" : "button"}
      accessibilityLabel={label}
      hitSlop={HIT}
      style={({ pressed }) => [styles.chip, surfaceStyle, short, pressed && styles.pressed]}
    >
      {inner}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", columnGap: 8, rowGap: 6, marginTop: 8, overflow: "hidden" },
  open: { flexWrap: "wrap" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 28,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 1,
    maxWidth: 220,
  },
  short: { flexShrink: 0 },
  label: { flexShrink: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  pressed: { opacity: 0.6 },
});
