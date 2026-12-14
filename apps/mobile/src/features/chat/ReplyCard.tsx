import type { WorkView } from "@talos/client";
import type { WorkTone } from "@talos/client/lib/long-work";
import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { Icon, type IconName, LineIcon, PixelOrbit, Text, useReducedMotion } from "@/ui";
import { useColors } from "../shared/hooks";
import { keepOpen, keptOpen } from "./kept-sizes";
import { useCardTop } from "./look";

/**
 * Long work under an agent's reply on the phone (docs/adr/doug-0046-conversation-without-technique.md, addendum
 * 2026-11-27), as the web's `ReplyCard`: the conversation's card (a hairline, radius 14, the cut corner) with how it
 * stands and the time on the right, a thin bar, the step it is on, what it delivered, then "Passos" opening the steps
 * in the card and the actions, Parar always in sight while it works. `replyLook` decides when a reply gets it.
 */
export function ReplyCard({
  tone,
  title,
  side,
  onSide,
  progress,
  step,
  next,
  stepsLabel,
  steps,
  chips,
  actions,
  keep,
}: {
  tone: WorkTone;
  title: string;
  side?: string | null;
  /** The side's words open what they name (the task it closed). */
  onSide?: (() => void) | undefined;
  progress?: number | null;
  step?: string | null;
  next?: string | null;
  stepsLabel?: string | null;
  steps?: ReactNode;
  chips?: ReactNode;
  /** The row's actions (`ReplyCardAction`), after "Passos". */
  actions?: ReactNode;
  /** Whether "Passos" is open, kept so a row scrolled away comes back as it was left. */
  keep?: string | undefined;
}) {
  const c = useColors();
  const cardTop = useCardTop();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(() => keptOpen(keep));
  const toggle = () =>
    setOpen((o) => {
      keepOpen(keep, !o);
      return !o;
    });
  const sub = [step, next].filter(Boolean).join(" · ");
  const fold = Boolean(stepsLabel && steps);
  const mark = MARKS[tone];
  if (tone === "done")
    return (
      <View style={[styles.quiet, cardTop]} accessibilityRole="summary">
        {/* A finished work is a receipt, as the web's: one quiet 12/16 line in the muted ink, the ✓ muted too, no
            card ("✓ Pronto em 7 min  › Passos · 9"); what it delivered and its opened steps under it. */}
        <View style={styles.quietRow}>
          <View style={styles.quietHead}>
            <LineIcon variant="small" name="check" size={12} color={c.muted} />
            <Text variant="caption" tone="muted">
              {title}
            </Text>
          </View>
          {side ? (
            onSide ? (
              <Pressable
                onPress={onSide}
                accessibilityRole="button"
                hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
              >
                <Text variant="caption" tone="muted">
                  {side}
                </Text>
              </Pressable>
            ) : (
              <Text variant="caption" tone="muted">
                {side}
              </Text>
            )
          ) : null}
          {fold ? (
            <Pressable
              onPress={toggle}
              accessibilityRole="button"
              accessibilityLabel={stepsLabel ?? undefined}
              accessibilityState={{ expanded: open }}
              hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
              style={({ pressed }) => [styles.quietFold, pressed && styles.pressed]}
            >
              <View style={open ? undefined : styles.right}>
                <Icon name="chev" size={12} color={c.muted} />
              </View>
              <Text variant="caption" tone="muted">
                {stepsLabel}
              </Text>
            </Pressable>
          ) : null}
          {actions}
        </View>
        {chips}
        {open && fold ? (
          <Animated.View
            entering={reduced ? undefined : FadeIn.duration(180)}
            style={[styles.steps, { borderTopColor: c.line2 }]}
          >
            {steps}
          </Animated.View>
        ) : null}
      </View>
    );
  return (
    <View
      style={[styles.card, { backgroundColor: c.raised, borderColor: c.line2 }, cardTop]}
      accessibilityRole="summary"
    >
      <View style={styles.head}>
        <View style={styles.mark}>
          {tone === "working" || !mark ? (
            <LineIcon variant="small" size={12} mark>
              <PixelOrbit color="sky" size={12} />
            </LineIcon>
          ) : (
            <LineIcon
              variant="small"
              name={mark}
              size={12}
              color={tone === "failed" ? c.danger : tone === "stopped" ? c.muted : c.warn}
            />
          )}
        </View>
        <Text variant="small" tone="ink" style={[styles.title, styles.grow]}>
          {title}
        </Text>
        {side ? (
          onSide ? (
            <Pressable onPress={onSide} accessibilityRole="button" hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}>
              <Text variant="small" tone="muted">
                {side}
              </Text>
            </Pressable>
          ) : (
            <Text variant="small" tone="muted">
              {side}
            </Text>
          )
        ) : null}
      </View>
      {progress != null ? (
        <View
          style={[styles.bar, { backgroundColor: c.line2 }]}
          accessibilityRole="progressbar"
          accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}
        >
          <View style={[styles.fill, { width: `${Math.round(progress * 100)}%`, backgroundColor: c.ink2 }]} />
        </View>
      ) : null}
      {sub ? (
        <Text variant="small" tone="muted">
          {sub}
        </Text>
      ) : null}
      {chips}
      {open && fold ? (
        <Animated.View
          entering={reduced ? undefined : FadeIn.duration(180)}
          style={[styles.steps, { borderTopColor: c.line2 }]}
        >
          {steps}
        </Animated.View>
      ) : null}
      {fold || actions ? (
        <View style={styles.acts}>
          {fold ? (
            <Pressable
              onPress={toggle}
              accessibilityRole="button"
              accessibilityLabel={stepsLabel ?? undefined}
              accessibilityState={{ expanded: open }}
              hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
              style={({ pressed }) => [styles.fold, pressed && styles.pressed]}
            >
              <View style={open ? undefined : styles.right}>
                <Icon name="chev" size={13} color={c.muted} />
              </View>
              <Text variant="small" tone="muted" style={styles.bold}>
                {stepsLabel}
              </Text>
            </Pressable>
          ) : null}
          <View style={styles.grow} />
          {actions}
        </View>
      ) : null}
    </View>
  );
}

const MARKS: Record<WorkTone, IconName | null> = {
  working: null,
  done: "check",
  failed: "x",
  stopped: "pause",
  waiting: "clock",
  queued: "clock",
};

/** One of the card's actions: its words, Parar in red, Ver resultado as the card's one plated button. */
export function ReplyCardAction({
  label,
  onPress,
  danger,
  primary,
  disabled,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
  primary?: boolean;
  disabled?: boolean;
}) {
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      hitSlop={primary ? undefined : { top: 12, bottom: 12, left: 6, right: 6 }}
      style={({ pressed }) => [primary && [styles.primary, { backgroundColor: c.ink }], pressed && styles.pressed]}
    >
      <Text
        variant="small"
        style={[styles.bold, { color: primary ? c.bg : disabled ? c.faint : danger ? c.danger : c.ink2 }]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** The agent's plan in the card: ✓ done, the ring on the step it is on, an empty circle for what's next. */
export function PlanSteps({ plan }: { plan: WorkView["plan"] }) {
  const c = useColors();
  return (
    <View style={styles.plan}>
      {plan.map((p) => (
        <View key={p.id} style={styles.planStep}>
          <View style={styles.mark}>
            {p.state === "doing" ? (
              <LineIcon variant="small" size={12} mark>
                <PixelOrbit color="sky" size={12} />
              </LineIcon>
            ) : (
              <LineIcon
                variant="small"
                name={p.state === "done" ? "check" : "circle"}
                size={p.state === "done" ? 12 : 8}
                color={p.state === "done" ? c.ok : c.faint}
              />
            )}
          </View>
          <Text
            variant="small"
            tone={p.state === "todo" ? "muted" : p.state === "doing" ? "ink" : "ink2"}
            style={styles.grow}
          >
            {p.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * A quick reply's work (option C): one quiet line under its words, "✓ Feito · 2 passos ›", opening its steps right
 * under it, kept open or closed by `keep`. In place of "Ver detalhes" (ADR doug-0046).
 */
export function ReplyLine({
  label,
  done = true,
  keep,
  children,
}: {
  label: string;
  done?: boolean;
  keep?: string | undefined;
  children: ReactNode;
}) {
  const c = useColors();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(() => keptOpen(keep));
  const toggle = () =>
    setOpen((o) => {
      keepOpen(keep, !o);
      return !o;
    });
  return (
    <View style={styles.line}>
      <Pressable
        onPress={toggle}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        hitSlop={{ top: 10, bottom: 10, left: 6, right: 8 }}
        style={({ pressed }) => [styles.lineHead, pressed && styles.pressed]}
      >
        <LineIcon variant="small" name={done ? "check" : "clock"} size={12} color={done ? c.ok : c.faint} />
        <Text variant="small" tone="muted">
          {label}
        </Text>
        <View style={open ? undefined : styles.right}>
          <Icon name="chev" size={13} color={c.faint} />
        </View>
      </Pressable>
      {open ? (
        <Animated.View entering={reduced ? undefined : FadeIn.duration(180)} style={styles.lineBody}>
          {children}
        </Animated.View>
      ) : null}
    </View>
  );
}

/**
 * A saved reply's own steps folded (`workFolded`): in the done card for long work ("Pronto em 7 min", what it delivered,
 * "Passos · N"), else in the quick reply's line. The steps are written once, as its children.
 */
export function WorkFold({
  card,
  line,
  done = true,
  keep,
  children,
}: {
  card: { title: string; chips: ReactNode; stepsLabel: string | null } | null;
  line: string;
  done?: boolean;
  keep?: string | undefined;
  children: ReactNode;
}) {
  if (card) return <ReplyCard tone="done" {...card} steps={children} keep={keep} />;
  return (
    <ReplyLine label={line} done={done} keep={keep}>
      {children}
    </ReplyLine>
  );
}

const styles = StyleSheet.create({
  // The conversation's card family (ToolCalls, Receipts, TeamChecks, the work's line): hairline, 14, the cut corner.
  card: {
    gap: 8,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderBottomLeftRadius: 6,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  mark: { width: 16, alignItems: "center" },
  title: { fontWeight: "600" },
  grow: { flex: 1, minWidth: 0 },
  bar: { height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 2 },
  steps: { gap: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, minHeight: 40 },
  fold: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 32 },
  right: { transform: [{ rotate: "-90deg" }] },
  bold: { fontWeight: "600" },
  primary: { minHeight: 32, paddingHorizontal: 12, borderRadius: 10, justifyContent: "center", marginVertical: 4 },
  pressed: { opacity: 0.6 },
  plan: { gap: 8 },
  planStep: { flexDirection: "row", alignItems: "center", gap: 8 },
  line: { gap: 8, marginTop: 8 },
  // The done receipt: no card, a 20 tall line (its presses reach 44 through `hitSlop`).
  quiet: { gap: 8, alignSelf: "flex-start", maxWidth: "100%" },
  quietRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, minHeight: 20 },
  quietHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  quietFold: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 20 },
  lineHead: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 24, alignSelf: "flex-start" },
  lineBody: { gap: 8 },
});
