import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  barHeight,
  easeLevel,
  orbLook,
  SPEAKING_AT,
  voiceState,
  WAVE_BARS,
  WAVE_MAX,
  WAVE_MIN,
} from "../../src/features/call/voice-look";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");
const at = { connecting: false, failed: false, micOn: true, captionWho: null as "agent" | "me" | null, level: 0 };

describe("the live voice's state", () => {
  test("one state at a time: failed, ringing, the agent speaking, muted, listening", () => {
    expect(voiceState({ ...at, failed: true, connecting: true })).toBe("failed");
    expect(voiceState({ ...at, connecting: true, captionWho: "agent", level: 0.9 })).toBe("connecting");
    expect(voiceState({ ...at, captionWho: "agent", level: 0.5 })).toBe("speaking");
    // The agent's last words with no voice now: it listens.
    expect(voiceState({ ...at, captionWho: "agent", level: SPEAKING_AT / 2 })).toBe("listening");
    expect(voiceState({ ...at, captionWho: "me", level: 0.5 })).toBe("listening");
    expect(voiceState({ ...at, micOn: false })).toBe("muted");
    // The agent speaking shows even with my microphone off.
    expect(voiceState({ ...at, micOn: false, captionWho: "agent", level: 0.4 })).toBe("speaking");
  });

  test("speaking and listening look plainly different: bright and quick against soft and calm", () => {
    for (const scheme of ["dark", "light"] as const) {
      const speaking = orbLook("speaking", scheme);
      const listening = orbLook("listening", scheme);
      expect(speaking.glowAlpha[1]).toBeGreaterThan(listening.glowAlpha[1]);
      expect(speaking.breathMs).toBeLessThan(listening.breathMs);
      expect(speaking.wave).not.toEqual(listening.wave);
      expect(speaking.ring).not.toBe(listening.ring);
    }
    expect(orbLook("speaking", "dark").glow).toBe("217, 119, 6");
    // Quiet states don't swell or react to the voice.
    for (const s of ["muted", "connecting", "failed"] as const) {
      expect(orbLook(s, "dark").swell).toBe(0);
      expect(orbLook(s, "dark").react).toBe(0);
    }
  });

  test("brand colors only: no blue in any state", () => {
    for (const scheme of ["dark", "light"] as const)
      for (const s of ["speaking", "listening", "muted", "connecting", "failed"] as const) {
        const look = orbLook(s, scheme);
        for (const hex of [look.ring, ...look.wave]) {
          const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
          expect(b > r + 24 && b > g).toBe(false);
        }
      }
  });
});

describe("the waveform follows the voice", () => {
  test("every bar stays between its floor and the row's height, taller in the middle than at its ends", () => {
    for (const level of [0, 0.3, 1])
      for (let i = 0; i < WAVE_BARS; i++) {
        const h = barHeight(i, WAVE_BARS, level, 1234, 0.28, 0.72);
        expect(h).toBeGreaterThanOrEqual(WAVE_MIN);
        expect(h).toBeLessThanOrEqual(WAVE_MAX);
      }
    const mid = Math.floor(WAVE_BARS / 2);
    expect(barHeight(mid, WAVE_BARS, 0.6, 0, 0.28, 0.72)).toBeGreaterThan(barHeight(0, WAVE_BARS, 0.6, 0, 0.28, 0.72));
  });

  test("a louder voice lifts the row; with no voice it stays low", () => {
    const sum = (level: number) =>
      Array.from({ length: WAVE_BARS }, (_, i) => barHeight(i, WAVE_BARS, level, 500, 0.18, 0.82)).reduce(
        (a, b) => a + b,
      );
    expect(sum(0.8)).toBeGreaterThan(sum(0.2) * 1.8);
    expect(sum(0)).toBeLessThan(WAVE_BARS * WAVE_MAX * 0.25);
  });

  test("the level rises fast and falls slowly, never past its target", () => {
    const up = easeLevel(0, 1, 16);
    const down = 1 - easeLevel(1, 0, 16);
    expect(up).toBeGreaterThan(down);
    let v = 0;
    for (let f = 0; f < 120; f++) v = easeLevel(v, 0.7, 16);
    expect(v).toBeLessThanOrEqual(0.7);
    expect(v).toBeGreaterThan(0.69);
  });
});

describe("the screen is drawn, not boxed", () => {
  test("the orb, the waveform and the buttons are Skia, animated on the UI thread, with nothing clipped", () => {
    const orb = src("features/call/VoiceOrb.tsx");
    expect(orb).toContain("useFrameCallback");
    expect(orb).toContain("usePathValue");
    expect(orb).toContain("RadialGradient");
    // The glow fades to nothing inside its own canvas: no clipping container around it.
    expect(orb).not.toMatch(/overflow: "hidden"[^}]*sphere|glowOuter|glowInner/);
    const view = src("features/call/AgentCallView.tsx");
    expect(view).not.toMatch(/glowOuter|glowInner|halo|<Wave /);
    expect(view.match(/<GlassDisc\s+size=\{BUTTON\}/g)?.length).toBe(3);
    expect(view).toContain("<RoutePill");
  });
});

describe("the minimized call's bar", () => {
  test("it shows while a call is on, never on the call's own screen nor after it ends", async () => {
    const { callBarShown } = await import("../../src/features/call/logic");
    expect(callBarShown(true, "live", "/chat/abc")).toBe(true);
    expect(callBarShown(true, "live", "/call")).toBe(false);
    expect(callBarShown(true, "ended", "/chat/abc")).toBe(false);
    expect(callBarShown(false, null, "/")).toBe(false);
  });

  test("the app is laid out under it: the strip clears the status bar, the bar and a gap; nothing without it", async () => {
    const { CALL_BAR_H, callBarRoom } = await import("../../src/features/call/logic");
    expect(callBarRoom(false, 59)).toBe(0);
    expect(callBarRoom(true, 59)).toBe(59 + 4 + CALL_BAR_H + 8);
    const provider = src("features/call/CallProvider.tsx");
    expect(provider).toContain("<SafeAreaInsetsContext.Provider value={under}>");
    expect(provider).toContain("paddingTop: room");
  });

  test("the live dot follows the agent's voice, or the loudest one in a room", async () => {
    const { callLevel } = await import("../../src/features/call/logic");
    expect(callLevel({ level: 0.4 })).toBe(0.4);
    expect(callLevel({ levels: { "person:a": 0.2, "agent:b": 0.7 } })).toBe(0.7);
    expect(callLevel({ levels: {} })).toBe(0);
    expect(callLevel({ level: 3 })).toBe(1);
  });

  test("it is real glass: blurred, the bright rim, clear glass to go back, a chrome glass hang-up", () => {
    const provider = src("features/call/CallProvider.tsx");
    const bar = provider.slice(provider.indexOf("function CallBar"), provider.indexOf("function RingCard"));
    expect(bar).toContain("<BlurView");
    expect(bar).toContain("card.rim");
    expect(bar).toContain('<GlassCard kind="clear"');
    expect(bar).toContain("<GlassDisc size={34} chrome");
    expect(bar).not.toMatch(/c\.danger|#16240A/);
  });
});
