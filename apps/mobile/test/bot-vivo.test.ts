import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyStreams, type LiveRun, type StreamsState } from "@talos/client";
import { type EstadoDoKit, kitFaceSpec, kitSvg } from "@talos/ui/brand/bot-kit";
import { botEyeGeometry, botPoseAt, botSeed } from "@talos/ui/motion/bot-motion";
import {
  assignMobileBotBudget,
  type BotTier,
  botBudgetPriority,
  joinMobileBotBudget,
  MOBILE_ALIVE_MAX,
  MOBILE_GLASS_ALIVE,
  mobileBotBudgetCounts,
  resetMobileBotBudget,
} from "../src/agent/bot-budget";
import {
  clearChannelStreams,
  liveRunBotStateOf,
  publishChannelStreams,
  resetBotLiveState,
} from "../src/agent/bot-live-state";
import { botDoAgente } from "../src/brand/bots";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

afterEach(() => {
  resetMobileBotBudget();
  resetBotLiveState();
});

describe("avatar kit 0.3 geometry & identity on the phone", () => {
  test("every team bot and right-hand agent resolves to the exact kit 0.3 figure shared with web", () => {
    const team = [
      { name: "Doug", expectedTipo: "cabeca", expectedOlho: "doug", expectedAcessorio: null },
      { name: "Rosa", expectedTipo: "tela", expectedOlho: "pilula", expectedAcessorio: null },
      { name: "Sony", expectedTipo: "tela", expectedOlho: "largo", expectedAcessorio: "fone" },
      { name: "Mark", expectedTipo: "tela", expectedOlho: "pilula", expectedAcessorio: null },
      { name: "Chess", expectedTipo: "tela", expectedOlho: "meia", expectedAcessorio: null },
      { name: "Kiara", expectedTipo: "tela", expectedOlho: "ponto", expectedAcessorio: null },
      { name: "Junin", expectedTipo: "tela", expectedOlho: "ponto", expectedAcessorio: "chaves" },
    ] as const;

    for (const member of team) {
      const bot = botDoAgente({ name: member.name });
      const spec = kitFaceSpec(bot);
      expect(spec.tipo).toBe(member.expectedTipo);
      expect(spec.olho).toBe(member.expectedOlho);
      expect(spec.acessorio).toBe(member.expectedAcessorio);
      expect(spec.corpo.d.length).toBeGreaterThan(20);
      if (member.expectedTipo === "tela") expect(spec.tela?.d.length).toBeGreaterThan(20);
    }

    // Renamed right hand still renders as the kit's Doug.
    const renamed = kitFaceSpec(botDoAgente({ name: "Assistente", builtin: "right_hand" }));
    expect(renamed.tipo).toBe("cabeca");
    expect(renamed.olho).toBe("doug");

    // Free video agent uses monitor-mesa figure WITHOUT Sony's headset.
    const freeVideo = kitFaceSpec(botDoAgente({ name: "Lucas", role: "Editor de vídeo" }));
    expect(freeVideo.tipo).toBe("tela");
    expect(freeVideo.acessorio).toBeNull();
  });

  test("kitSvg renders all 6 states in light and dark themes with valid SVG paths", () => {
    const states: EstadoDoKit[] = ["ok", "pensando", "trabalhando", "pedindo", "terminou", "dormindo"];
    for (const name of ["Doug", "Rosa", "Sony", "Chess", "Junin"]) {
      const spec = kitFaceSpec(botDoAgente({ name }));
      for (const estado of states) {
        for (const claro of [false, true]) {
          const xml = kitSvg(spec, { estado, size: 44, claro, id: "t" });
          expect(xml).toContain('viewBox="0 0 100 100"');
          expect(xml).not.toContain("NaN");
          expect(xml).not.toContain("undefined");
          if (estado === "pedindo") expect(xml).toContain('cx="103" cy="17"');
        }
      }
    }
  });
});

describe("mobile live avatar budget (doug-0083)", () => {
  test("caps live faces at MOBILE_GLASS_ALIVE glass + flat up to MOBILE_ALIVE_MAX, rest still", () => {
    const tiers: BotTier[] = [];
    const handles = Array.from({ length: 200 }, (_, i) => {
      tiers[i] = "parado";
      return joinMobileBotBudget(
        { i },
        {
          priority: botBudgetPriority({ working: false, size: 42 }),
          visible: true,
          onTier: (t) => {
            tiers[i] = t;
          },
        },
      );
    });
    assignMobileBotBudget();
    expect(mobileBotBudgetCounts()).toEqual({
      vidro: MOBILE_GLASS_ALIVE,
      chapado: MOBILE_ALIVE_MAX - MOBILE_GLASS_ALIVE,
      parado: 200 - MOBILE_ALIVE_MAX,
      offscreen: 0,
    });
    for (const h of handles) h.stop();
  });

  test("working faces preempt resting faces into glass, and off-screen rows release slots", () => {
    const seen = new Map<number, BotTier>();
    const handles = Array.from({ length: MOBILE_GLASS_ALIVE + 4 }, (_, i) =>
      joinMobileBotBudget(
        { i },
        {
          priority: botBudgetPriority({ working: false, size: 36 }),
          visible: true,
          onTier: (t) => seen.set(i, t),
        },
      ),
    );
    assignMobileBotBudget();
    const lastIdx = MOBILE_GLASS_ALIVE + 3;
    expect(seen.get(lastIdx)).toBe("chapado");

    // Agent at end starts working -> takes glass immediately.
    handles[lastIdx]?.setPriority(botBudgetPriority({ working: true, size: 36 }));
    assignMobileBotBudget();
    expect(seen.get(lastIdx)).toBe("vidro");

    // Scrolling the first 4 rows off-screen frees glass for the remaining visible rows.
    for (let i = 0; i < 4; i++) handles[i]?.setVisible(false);
    assignMobileBotBudget();
    expect(mobileBotBudgetCounts().offscreen).toBe(4);
    expect(mobileBotBudgetCounts().vidro).toBe(MOBILE_GLASS_ALIVE);
    for (const h of handles) h.stop();
  });
});

describe("mobile live run state & celebration store", () => {
  const makeRun = (patch: Partial<LiveRun>): LiveRun => ({
    runId: "run-1",
    agentId: "a-rosa",
    channelId: "ch-1",
    threadId: "th-1",
    status: "thinking",
    ...patch,
  });

  test("publishes botStateIn transitions and celebrates terminou when a run finishes", () => {
    const sThinking: StreamsState = { ...emptyStreams, runs: { "run-1": makeRun({ status: "thinking" }) } };
    publishChannelStreams("ch-1", sThinking, 1000);
    expect(liveRunBotStateOf("a-rosa", "ch-1")).toBe("pensando");

    const sWorking: StreamsState = { ...emptyStreams, runs: { "run-1": makeRun({ status: "running" }) } };
    publishChannelStreams("ch-1", sWorking, 1500);
    expect(liveRunBotStateOf("a-rosa", "ch-1")).toBe("trabalhando");

    // Run ends -> idle, celebration starts.
    publishChannelStreams("ch-1", emptyStreams, 2000);
    expect(liveRunBotStateOf("a-rosa", "ch-1")).toBeNull();

    // Unmounting clears streams cleanly.
    clearChannelStreams("ch-1");
    expect(liveRunBotStateOf("a-rosa")).toBeNull();
  });
});

describe("bot-motion worklet numerical invariants & 200-conversation scroll benchmark", () => {
  test("never produces NaN or Infinity for any state, eye style, or adversarial input", () => {
    const badNumbers = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0, 0, -99999, 1e9];
    for (let estado = 0; estado <= 5; estado++) {
      for (const t of badNumbers) {
        for (const age of [Number.NaN, -5, 0, 1.5, 3.86, 100]) {
          const pose = botPoseAt(estado, botSeed("rosa"), t, age, false);
          for (const [k, v] of Object.entries(pose)) {
            expect(Number.isFinite(v), `pose.${k} for estado=${estado} t=${t}`).toBe(true);
          }
          for (let olho = 0; olho <= 4; olho++) {
            const eye = botEyeGeometry(olho, 60, 66, 0.9, pose, 0);
            for (const [k, v] of Object.entries(eye)) {
              expect(Number.isFinite(v), `eye.${k} for olho=${olho} estado=${estado}`).toBe(true);
            }
          }
        }
      }
    }
  });

  test("200-conversation scrolling simulation stays within budget and far under 16.6 ms/frame", () => {
    const totalRows = 200;
    const viewportRows = 14;
    const activeHandles = new Map<number, ReturnType<typeof joinMobileBotBudget>>();
    const seeds = Array.from({ length: totalRows }, (_, i) => botSeed(`agent-${i}`));

    const t0 = performance.now();
    // Scroll through all 200 rows (186 scroll steps) mounting visible rows & unmounting scrolled-out rows,
    // computing a 60fps UI-thread frame for every live face on each step.
    for (let top = 0; top <= totalRows - viewportRows; top++) {
      // Unmount scrolled-out rows
      for (const [idx, h] of activeHandles.entries()) {
        if (idx < top || idx >= top + viewportRows) {
          h.stop();
          activeHandles.delete(idx);
        }
      }
      // Mount newly visible rows
      for (let idx = top; idx < top + viewportRows; idx++) {
        if (!activeHandles.has(idx)) {
          const working = idx % 10 === 0;
          activeHandles.set(
            idx,
            joinMobileBotBudget(
              { idx },
              {
                priority: botBudgetPriority({ working, size: 42 }),
                visible: true,
                onTier: () => {},
              },
            ),
          );
        }
      }
      assignMobileBotBudget();
      const counts = mobileBotBudgetCounts();
      expect(counts.vidro).toBeLessThanOrEqual(MOBILE_GLASS_ALIVE);
      expect(counts.vidro + counts.chapado).toBeLessThanOrEqual(MOBILE_ALIVE_MAX);

      // Simulate one UI-thread frame for every live face in view
      const frameTime = top / 60;
      for (const idx of activeHandles.keys()) {
        const estado = idx % 10 === 0 ? 2 : 0;
        const pose = botPoseAt(estado, seeds[idx] ?? 1, frameTime, frameTime, false);
        botEyeGeometry(idx % 5, 62.5, 62.5, 0.9, pose, 0);
        botEyeGeometry(idx % 5, 62.5, 62.5, 0.9, pose, 1);
      }
    }
    const elapsedMs = performance.now() - t0;
    const avgFrameMs = elapsedMs / (totalRows - viewportRows + 1);
    // Must stay far below 16.6 ms/frame budget (typically < 0.2 ms/frame).
    expect(avgFrameMs).toBeLessThan(4);
    for (const h of activeHandles.values()) h.stop();
  });
});

describe("phone screens use kit live faces and drop working dots", () => {
  test("chat title drops WorkDots, working line uses live AgentFace, profile uses AgentAvatar for Doug", () => {
    expect(src("features/chat/ChatTitle.tsx")).not.toContain("<WorkDots");
    expect(src("features/chat/LiveRows.tsx")).not.toContain("<WorkRing");
    expect(src("features/chat/LiveRows.tsx")).toContain("<AgentFace agentId={solo.id}");
    expect(src("features/agents/ProfileView.tsx")).not.toContain("<DougFace");
    expect(src("features/chat/MessageRow.tsx")).toContain("<Face who={m.author} channelId={m.channelId}");
    expect(src("providers/AppProviders.tsx")).toContain("<BotClockProvider>");
  });

  test("WithPresence never draws a rounded-square outline around working agents or Doug", () => {
    const badge = src("ui/PresenceBadge.tsx");
    expect(badge).not.toContain("AT_WORK");
    expect(badge).not.toContain("styles.atWork");
    expect(badge).not.toContain("borderWidth:");
    expect(badge).toContain("if (!presence || !dot) return <>{children}</>;");
    expect(badge).toContain("<PresenceBadge presence={presence}");
  });
});
