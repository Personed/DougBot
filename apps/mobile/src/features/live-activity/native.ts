import type { LiveActivityState } from "@talos/client";
import { type EventSubscription, requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * The app's Live Activity module (apps/mobile/modules/live-activity, ActivityKit; docs/adr/doug-0021-lock-screen.md).
 * Absent off iOS and in a build made before it: every call then does nothing.
 */
export interface LiveActivityRow {
  id: string;
  orgId: string;
  /** Where it follows the person's work from (seconds since 1970). */
  since: number;
  /** `active`, `ended`, `dismissed` or `stale`, as ActivityKit says. */
  state: string;
}

interface LiveActivityModule {
  available(): boolean;
  start(input: {
    orgId: string;
    orgName: string;
    brand: string;
    since: number;
    state: LiveActivityState;
    staleAt: number;
  }): Promise<string | null>;
  update(id: string, state: LiveActivityState, staleAt: number): Promise<void>;
  /** `dismissAt` in ms since 1970; 0: at once. */
  end(id: string, state: LiveActivityState | null, dismissAt: number): Promise<void>;
  list(): LiveActivityRow[];
  saveFace(file: string, png: string): boolean;
  /** Presses of the activity's buttons the app hasn't taken yet (JSON). */
  takePresses(): string;
  pressDone(id: string, ok: boolean): void;
  /** Asks iOS for the time it lends an app that just went to the background; `release` gives it back. */
  holdBackground(): void;
  releaseBackground(): void;
  addListener(
    event: "onPushToken",
    listener: (e: { id: string; token: string; orgId: string; since: number }) => void,
  ): EventSubscription;
  addListener(event: "onEnd", listener: (e: { id: string; token: string; orgId: string }) => void): EventSubscription;
  addListener(event: "onPress", listener: () => void): EventSubscription;
}

const native = Platform.OS === "ios" ? requireOptionalNativeModule<LiveActivityModule>("LiveActivity") : null;

const quietly = <T>(run: () => T, fallback: T): T => {
  try {
    return run();
  } catch {
    return fallback;
  }
};

export const liveActivities = {
  /** Whether this phone shows them now (the person may turn them off in Ajustes). */
  available: () => quietly(() => native?.available() ?? false, false),
  start: (input: Parameters<LiveActivityModule["start"]>[0]) =>
    native?.start(input).catch(() => null) ?? Promise.resolve(null),
  update: (id: string, state: LiveActivityState, staleAt: number) =>
    native?.update(id, state, staleAt).catch(() => {}) ?? Promise.resolve(),
  end: (id: string, state: LiveActivityState | null, dismissAt: number) =>
    native?.end(id, state, dismissAt).catch(() => {}) ?? Promise.resolve(),
  list: (): LiveActivityRow[] => quietly(() => native?.list() ?? [], []),
  saveFace: (file: string, png: string) => quietly(() => native?.saveFace(file, png) ?? false, false),
  takePresses: () => quietly(() => native?.takePresses() ?? "[]", "[]"),
  pressDone: (id: string, ok: boolean) => quietly(() => native?.pressDone(id, ok), undefined),
  holdBackground: () => quietly(() => native?.holdBackground(), undefined),
  releaseBackground: () => quietly(() => native?.releaseBackground(), undefined),
  onPushToken(listener: (e: { id: string; token: string; orgId: string; since: number }) => void) {
    return native?.addListener("onPushToken", listener) ?? null;
  },
  onEnd(listener: (e: { id: string; token: string; orgId: string }) => void) {
    return native?.addListener("onEnd", listener) ?? null;
  },
  onPress(listener: () => void) {
    return native?.addListener("onPress", listener) ?? null;
  },
};
