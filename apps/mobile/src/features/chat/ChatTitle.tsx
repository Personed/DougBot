import { memo, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { haptics, Icon, Text, useTheme } from "@/ui";
import { glassInk } from "@/ui/glass-look";
import { chatTitleWidth, chatTitleWidthLeft, TITLE_LEAD } from "./title-room";

/** The gap between the face and the words. */
const GAP = 8;
/** The name's line and the quiet line under it, at the default text size. */
const TITLE_LINE = 20;
const STATUS_LINE = 16;
/** The bar's height on an iPhone: both lines grow with the text size only as far as they still fit in it. */
const BAR = 44;
const WORDS_MAX_SCALE = BAR / (TITLE_LINE + STATUS_LINE);

/**
 * A conversation's title in the native bar's title slot (docs/adr/doug-0070-native-chrome.md): the face, the name in
 * Space Grotesk and one quiet line in green under it. While an agent works, its live face beside it says it (no three dots
 * before the words, docs/adr/doug-0083-bot-alive.md), and its face keeps the lime ring. A tap opens who or where it
 * is; a hold (`onHold`) opens the conversation switcher.
 */
export const ChatTitle = memo(function ChatTitle({
  lead,
  title,
  subtitle,
  subtitleDot = false,
  working: _working = false,
  onPress,
  onHold,
  label,
  holdHint,
  buttons = 0,
  chevron = false,
}: {
  lead?: ReactNode;
  title: string;
  subtitle?: string | undefined;
  subtitleDot?: boolean;
  working?: boolean;
  onPress?: () => void;
  onHold?: () => void;
  /** What a screen reader says (name, state and what a tap does). */
  label: string;
  /** What a screen reader says the hold does. */
  holdHint?: string;
  /** The bar buttons on the right, for the room the title keeps clear of them. */
  buttons?: number;
  /** Shows a subtle downward chevron beside the title when tapping opens a contextual menu. */
  chevron?: boolean;
}) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const { width } = useWindowDimensions();
  const maxW = Platform.OS === "ios" ? chatTitleWidth(width, buttons) : chatTitleWidthLeft(width, buttons);
  const showChevron = chevron && maxW >= 120;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress && !onHold}
      {...(onHold
        ? {
            delayLongPress: 300,
            onLongPress: () => {
              haptics.medium();
              onHold();
            },
          }
        : {})}
      accessibilityRole={onPress ? "button" : "header"}
      accessibilityLabel={label}
      accessibilityHint={holdHint}
      hitSlop={6}
      style={({ pressed }) => [styles.row, { maxWidth: maxW }, pressed && styles.pressed]}
    >
      {lead ? <View style={styles.lead}>{lead}</View> : null}
      <View style={styles.words} importantForAccessibility="no-hide-descendants">
        <View style={styles.titleRow}>
          <Text
            variant="callout"
            numberOfLines={1}
            maxFontSizeMultiplier={WORDS_MAX_SCALE}
            style={[styles.title, { color: ink.ink }]}
          >
            {title}
          </Text>
          {showChevron ? <Icon name="down" size={11} color={ink.ink3} /> : null}
        </View>
        {subtitle ? (
          <View style={styles.lineRow}>
            {subtitleDot ? <View style={[styles.subDot, { backgroundColor: ink.green }]} /> : null}
            <Text
              variant="caption"
              numberOfLines={1}
              maxFontSizeMultiplier={WORDS_MAX_SCALE}
              style={[styles.line, { color: ink.green }]}
            >
              {subtitle}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

/** The three dots before the line while an agent works (4 wide, the first two fainter), 6 before the words. */
export function WorkDots({ color }: { color: string }) {
  return (
    <View style={styles.dots}>
      {[0.4, 0.7, 1].map((o) => (
        <View key={o} style={[styles.dot, { backgroundColor: color, opacity: o }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: GAP, minWidth: 0 },
  pressed: { opacity: 0.6 },
  lead: { width: TITLE_LEAD, alignItems: "center", justifyContent: "center" },
  words: { flexShrink: 1, minWidth: 0 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 3, minWidth: 0 },
  // The name in Space Grotesk (TALOS's names and titles).
  title: {
    fontFamily: DB_FONTES.titulo800,
    fontWeight: "800",
    lineHeight: TITLE_LINE,
    letterSpacing: -0.3,
    flexShrink: 1,
  },
  lineRow: { flexDirection: "row", alignItems: "center", minWidth: 0 },
  subDot: { width: 6, height: 6, borderRadius: 3, marginRight: 5, flexShrink: 0 },
  line: { flexShrink: 1, lineHeight: STATUS_LINE },
  dots: { flexDirection: "row", gap: 3, width: 18, marginRight: 6, alignItems: "center" },
  dot: { width: 4, height: 4, borderRadius: 2 },
});
