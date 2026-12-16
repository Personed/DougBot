import { describe, expect, test } from "bun:test";
import { agentMotion } from "../src";
import { botVivoPaused } from "../src/components/BotVivo";

describe("agentMotion", () => {
  const states = ["idle", "thinking", "writing", "waiting", "sleeping"] as const;

  test("reduced motion always returns still", () => {
    for (const state of states) {
      expect(agentMotion(state, { sight: "present", reduced: true, reacting: true, gazing: true, hovered: true })).toBe(
        "still",
      );
    }
  });

  test("present animates active, reacting, gazing at full rate and hovered resting at rest rate", () => {
    expect(
      agentMotion("idle", { sight: "present", reduced: false, reacting: false, gazing: false, hovered: false }),
    ).toBe("still");
    expect(
      agentMotion("sleeping", { sight: "present", reduced: false, reacting: false, gazing: false, hovered: false }),
    ).toBe("still");
    expect(
      agentMotion("idle", { sight: "present", reduced: false, reacting: false, gazing: false, hovered: true }),
    ).toBe("rest");
    expect(
      agentMotion("thinking", { sight: "present", reduced: false, reacting: false, gazing: false, hovered: false }),
    ).toBe("full");
    expect(
      agentMotion("waiting", { sight: "present", reduced: false, reacting: false, gazing: false, hovered: false }),
    ).toBe("full");
    expect(
      agentMotion("idle", { sight: "present", reduced: false, reacting: true, gazing: false, hovered: false }),
    ).toBe("full");
    expect(
      agentMotion("idle", { sight: "present", reduced: false, reacting: false, gazing: true, hovered: false }),
    ).toBe("full");
  });

  test("idle keeps only thinking and writing moving", () => {
    expect(
      agentMotion("thinking", { sight: "idle", reduced: false, reacting: false, gazing: false, hovered: false }),
    ).toBe("full");
    expect(
      agentMotion("writing", { sight: "idle", reduced: false, reacting: false, gazing: false, hovered: false }),
    ).toBe("full");
    expect(
      agentMotion("waiting", { sight: "idle", reduced: false, reacting: false, gazing: false, hovered: true }),
    ).toBe("still");
    expect(agentMotion("idle", { sight: "idle", reduced: false, reacting: true, gazing: true, hovered: true })).toBe(
      "still",
    );
  });

  test("away and hidden pause every pixel agent", () => {
    for (const s of ["away", "hidden"] as const) {
      for (const state of states) {
        expect(agentMotion(state, { sight: s, reduced: false, reacting: true, gazing: true, hovered: true })).toBe(
          "still",
        );
      }
    }
  });
});

describe("botVivoPaused", () => {
  const estados = ["ok", "pensando", "trabalhando", "pedindo", "terminou", "dormindo"] as const;

  test("present never pauses mounted BotVivo avatars", () => {
    for (const e of estados) expect(botVivoPaused(e, "present")).toBe(false);
  });

  test("idle keeps pensando and trabalhando moving while pausing idle states", () => {
    expect(botVivoPaused("pensando", "idle")).toBe(false);
    expect(botVivoPaused("trabalhando", "idle")).toBe(false);
    expect(botVivoPaused("ok", "idle")).toBe(true);
    expect(botVivoPaused("pedindo", "idle")).toBe(true);
    expect(botVivoPaused("terminou", "idle")).toBe(true);
    expect(botVivoPaused("dormindo", "idle")).toBe(true);
  });

  test("away and hidden pause every BotVivo state", () => {
    for (const s of ["away", "hidden"] as const) {
      for (const e of estados) expect(botVivoPaused(e, s)).toBe(true);
    }
  });
});
