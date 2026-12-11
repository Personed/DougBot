import { ErrorBoundary } from "@talos/client/lib/error-boundary";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import { recordAction } from "@/lib/breadcrumbs";
import { reportError } from "@/lib/error-reports";
import { useTheme } from "@/ui";

/**
 * A part of a screen that may break on its own, kept from taking the screen with it (ADR 0104 addendum of
 * 2026-11-29): the widgets row, a tab's content, an animation. What it caught is reported with the screen and the part
 * it was (`component`), the trail of what the person was doing (`breadcrumbs.ts`), and React's own stack of where it
 * was drawn, scrubbed like everything else, so a crash of one widget is a case of its own rather than "the app froze".
 *
 * It draws a short card with "Tentar de novo" (the same words the root boundary's screen uses, so nothing new needs
 * translating), or, with `silent`, nothing at all: an ornament (a pull animation, a splash) that failed must never
 * leave a box where it was.
 */
export function SectionErrorBoundary({
  component,
  screen,
  silent = false,
  children,
  onReset,
}: {
  /** The part's name, in code (`HomeWidgets`, `TabScreenContent`), as the report and the trail call it. */
  component: string;
  /** The route it is on, when the caller knows it; the trail's last screen otherwise. */
  screen?: string;
  /** Nothing in place of what broke: for an animation or an ornament the screen works without. */
  silent?: boolean;
  children?: ReactNode;
  /** After the person asks for it again, besides drawing it again. */
  onReset?(): void;
}) {
  return (
    <ErrorBoundary
      onError={(error, info) => {
        const stack = typeof info?.componentStack === "string" ? info.componentStack : undefined;
        reportError(
          error,
          { component, boundary: "section", ...(screen ? { screen } : {}) },
          false,
          stack ? { componentStack: stack } : {},
        );
        recordAction(component, "boundary_caught", screen);
      }}
      fallback={(_error, reset) =>
        silent ? null : (
          <SectionRetry
            onRetry={() => {
              reset();
              onReset?.();
            }}
          />
        )
      }
    >
      {children}
    </ErrorBoundary>
  );
}

/** The card: what happened in a line, and the way to draw it again. Compact, so it may sit where the part was. */
function SectionRetry({ onRetry }: { onRetry(): void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <View style={[styles.wrap, { backgroundColor: colors.sunken, borderColor: colors.line }]}>
      <View style={styles.words}>
        <RNText style={[styles.title, { color: colors.ink }]}>{t("mobile.crash.title")}</RNText>
        <RNText style={[styles.sub, { color: colors.faint }]}>{t("mobile.crash.subtitle")}</RNText>
      </View>
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={t("mobile.crash.retry")}
        hitSlop={8}
        style={({ pressed }) => [styles.button, pressed ? styles.pressed : null]}
      >
        <RNText style={[styles.buttonWords, { color: colors.ink }]}>{t("mobile.crash.retry")}</RNText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginHorizontal: 16,
    marginVertical: 8,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  words: { flex: 1, gap: 2 },
  title: { fontSize: 14, fontWeight: "600" },
  sub: { fontSize: 12 },
  button: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12 },
  pressed: { opacity: 0.6 },
  buttonWords: { fontSize: 13, fontWeight: "600" },
});
