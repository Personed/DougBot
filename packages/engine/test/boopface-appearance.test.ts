import { describe, expect, test } from "bun:test";
import { normalizeAppearance, pickedLook } from "@talos/tokens/look";
import { validateAppearance } from "../src/appearance";

describe("BoopFace appearance validation and normalization", () => {
  test("accepts and round-trips every BoopFace customization field", () => {
    const input = {
      color: "#0d9488",
      eyes: "round",
      accessory: "none",
      boop: {
        view: "2d",
        skin: "301",
        headShape: "flower",
        petals: 7,
        sides: 5,
        headRoundness: 75,
        eyeColor: "#ff6600",
        eyeStyle: "sharp",
        voiceLook: "ocean",
        antenna: false,
        antennaDrag: false,
        pointerFollow: true,
        idleGaze: false,
        petting: true,
        pressSqueeze: false,
        motion: "full",
        autoSleep: 60000,
        wakeOn: "interaction",
      },
    } as const;

    const validated = validateAppearance(input);
    expect(validated).toEqual(input);

    const normalized = normalizeAppearance(validated);
    expect(normalized).toEqual(input);
    expect(pickedLook(normalized)).toBe(true);
  });

  test("accepts transparent eyeColor and null resets", () => {
    const input = {
      color: "teal",
      eyes: "happy",
      accessory: "none",
      boop: {
        skin: null,
        eyeColor: "transparent",
        voiceLook: null,
      },
    } as const;
    const validated = validateAppearance(input);
    expect(validated).toEqual(input);
  });

  test("rejects invalid BoopFace fields", () => {
    const base = { color: "teal", eyes: "round", accessory: "none" };
    expect(() => validateAppearance({ ...base, boop: { view: "4d" } })).toThrow("appearance.boop.view");
    expect(() => validateAppearance({ ...base, boop: { skin: "abc" } })).toThrow("appearance.boop.skin");
    expect(() => validateAppearance({ ...base, boop: { headShape: "triangle" } })).toThrow("appearance.boop.headShape");
    expect(() => validateAppearance({ ...base, boop: { petals: 9 } })).toThrow("appearance.boop.petals");
    expect(() => validateAppearance({ ...base, boop: { sides: 7 } })).toThrow("appearance.boop.sides");
    expect(() => validateAppearance({ ...base, boop: { headRoundness: 150 } })).toThrow(
      "appearance.boop.headRoundness",
    );
    expect(() => validateAppearance({ ...base, boop: { eyeColor: "blue" } })).toThrow("appearance.boop.eyeColor");
    expect(() => validateAppearance({ ...base, boop: { voiceLook: "neon" } })).toThrow("appearance.boop.voiceLook");
  });
});
