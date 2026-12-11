import { type StickerLook, type StickerMood, WAVE_SECONDS } from "@talos/ui/agent/stickers";
import type { DougFaceName } from "@talos/ui/motion/doug-face";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeInDown, ReduceMotion } from "react-native-reanimated";
import { AgentAvatar } from "@/agent/AgentAvatar";
import type { AgentLookInput } from "@/agent/looks";
import { StickerCanvas } from "@/agent/StickerCanvas";
import { Sky } from "@/sky/Sky";
import { Icon, type IconName } from "./Icon";
import { DougFace } from "./motion/DougFace";
import { SCREEN_X } from "./rhythm";
import { Text } from "./Text";
import { useTheme } from "./theme";

export interface EmptyStateProps {
  title: string;
  subtitle?: string;
  /** A window of pixel sky with a few agents on it (only where the subject is agents). */
  sky?: boolean;
  /** Without the sky: a quiet icon over the words (a search with nothing found, an empty folder). */
  icon?: IconName;
  /** One way out under the text (a `Button`), centered at its own size. */
  action?: ReactNode;
  /**
   * The room it has: `page` a whole screen, centered in it; `panel` a part of a screen; `inline` a list in a sheet,
   * compact and never with a picture. Without it, the loose block a list stands in for.
   */
  size?: "page" | "panel" | "inline";
  /** The agent standing over the words: a place's own agent's look, or `true` for the default one. */
  agent?: StickerLook | true;
  /** What the agent does. A wave plays once and holds, the other moods loop. */
  mood?: StickerMood;
  /**
   * The Doug over the words, with this face (docs/adr/doug-0060-animations.md): `sleeping` where nothing waits on the
   * person, `happy` when all is done, `thinking` while something is on its way. The default agent (`agent` with no look
   * of its own) is the Doug too, his face from the mood.
   */
  doug?: DougFaceName;
}

/** The Doug's face for a sticker mood, where the default agent is drawn as him. */
export function dougFaceOfMood(mood: StickerMood): DougFaceName {
  if (mood === "celebrate" || mood === "love" || mood === "deal") return "happy";
  if (mood === "thinking") return "thinking";
  if (mood === "wow" || mood === "dizzy") return "surprised";
  return "idle";
}

/** The Doug's side over the words. */
const DOUG_SIDE = { page: 88, panel: 72 } as const;

/** The Doug comes up a little as the place shows empty (a fade with reduced motion: the system's setting). */
const DOUG_IN = FadeInDown.duration(320).springify().damping(16).reduceMotion(ReduceMotion.System);

/** The agent's side: whole multiples of the sticker's 64-cell grid at the phones' densities. */
const AGENT_SIDE = { page: 128, panel: 96 } as const;

/** The agents standing on the sky, the middle one awake. */
const SOMEONE: readonly AgentLookInput[] = [
  { color: "green", eyes: "round", id: "empty-2" },
  { color: "indigo", eyes: "round", id: "empty-1" },
  { color: "rose", eyes: "round", id: "empty-3" },
];

/**
 * Nothing here yet, in the app's language: where the subject is agents, a window of their pixel sky with a few of
 * them on it (the middle one awake, the others resting); elsewhere a quiet icon or just the words. Then the title,
 * a line of what will be here, and one way out. Loose on the page, as the lists it stands for.
 *
 * What a place is for when nothing is in it, as on the web. First use: `size` and `agent`, a title that says what the
 * place gives, one line and one primary button (none for who can't do it: the line says who can). No results: `size`
 * and a way to clear, with no agent. All clear: `agent` with a happy mood and no button. Never for loading or an error.
 */
export function EmptyState({
  title,
  subtitle,
  sky = false,
  icon,
  action,
  size,
  agent,
  mood = "wave",
  doug,
}: EmptyStateProps) {
  const { colors } = useTheme();
  const inline = size === "inline";
  const face = doug ?? (agent === true ? dougFaceOfMood(mood) : undefined);
  return (
    <View style={[styles.wrap, size === "page" && styles.page, inline && styles.inline]}>
      {face && !inline ? (
        <Animated.View entering={DOUG_IN} style={styles.doug}>
          <DougFace size={DOUG_SIDE[size === "panel" ? "panel" : "page"]} face={face} seed={7} />
        </Animated.View>
      ) : agent && !inline ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <StickerCanvas
            look={agent === true ? {} : agent}
            mood={mood}
            size={AGENT_SIDE[size === "panel" ? "panel" : "page"]}
            seed="empty"
            live
            {...(mood === "wave" ? { playFor: WAVE_SECONDS } : {})}
          />
        </View>
      ) : sky ? (
        <View style={styles.window}>
          <Sky color="indigo" depth={0.75} style={StyleSheet.absoluteFill} />
          <View style={styles.crew}>
            {SOMEONE.map((look, i) => (
              <AgentAvatar key={look.id} agent={look} size={i === 1 ? 48 : 38} mode={i === 1 ? "idle" : "rest"} />
            ))}
          </View>
        </View>
      ) : icon && !inline ? (
        <View style={[styles.tile, { backgroundColor: colors.sunken, borderColor: colors.line }]}>
          <Icon name={icon} size={24} color={colors.muted} />
        </View>
      ) : null}
      <Text variant={inline ? "subhead" : "title"} accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {subtitle ? (
        <Text variant="subhead" tone="muted" style={styles.subtitle}>
          {subtitle}
        </Text>
      ) : null}
      {action ? (
        // A row sized to its content: the button keeps its own width and height (in a column it could take
        // the flex space it sits in, and its own `alignSelf` would pin it to the left edge).
        <View style={[styles.action, inline && styles.actionInline]}>{action}</View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Stretched to its container's width (the sky spans it), whatever the container centers.
  wrap: { alignSelf: "stretch", alignItems: "center", paddingHorizontal: SCREEN_X, paddingTop: 8, paddingBottom: 32 },
  page: { flex: 1, justifyContent: "center", minHeight: 360 },
  inline: { paddingHorizontal: 16, paddingVertical: 12 },
  window: {
    alignSelf: "stretch",
    height: 136,
    marginBottom: 20,
    borderRadius: 20,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: 14,
  },
  crew: { flexDirection: "row", alignItems: "flex-end", gap: 14 },
  doug: { marginTop: 16, marginBottom: 18 },
  tile: {
    width: 56,
    height: 56,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 24,
    marginBottom: 16,
  },
  title: { textAlign: "center" },
  subtitle: { textAlign: "center", marginTop: 6, maxWidth: 300 },
  action: { flexDirection: "row", alignSelf: "center", marginTop: 20 },
  actionInline: { marginTop: 12 },
});
