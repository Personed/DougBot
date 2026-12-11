import { describe, expect, test } from "bun:test";
import { columnValue, foldBands, rgbOf, settle, WAVE_BANDS } from "../src/live-voice/voice-wave";

const RATE = 48_000;
const BINS = 512;
/** An analyser's bytes with one tone at `hz`, `level` of 255 there and silence around it. */
function tone(hz: number, level: number) {
  const bins = new Uint8Array(BINS);
  bins[Math.round((hz / (RATE / 2)) * BINS)] = level;
  return bins;
}

describe("the voice wave", () => {
  test("silence and room noise light nothing", () => {
    const out = new Float32Array(WAVE_BANDS);
    foldBands(new Uint8Array(BINS).fill(80), RATE, out);
    expect(Math.max(...out)).toBe(0);
  });

  test("a low voice lights the low bands, a high one the high bands", () => {
    const low = new Float32Array(WAVE_BANDS);
    foldBands(tone(150, 230), RATE, low);
    const high = new Float32Array(WAVE_BANDS);
    foldBands(tone(5000, 230), RATE, high);
    const peak = (a: Float32Array) => a.indexOf(Math.max(...a));
    expect(peak(low)).toBeLessThan(5);
    expect(peak(high)).toBeGreaterThan(WAVE_BANDS - 6);
  });

  test("voices fold into one array by the louder", () => {
    const out = new Float32Array(WAVE_BANDS);
    foldBands(tone(150, 250), RATE, out);
    const loud = Math.max(...out);
    foldBands(tone(150, 160), RATE, out);
    expect(Math.max(...out)).toBe(loud);
  });

  test("the middle column reads the lowest band and the edges the highest", () => {
    const bands = new Float32Array(WAVE_BANDS).map((_, i) => i / (WAVE_BANDS - 1));
    expect(columnValue(bands, 50, 101)).toBe(0);
    expect(columnValue(bands, 0, 101)).toBeCloseTo(1);
    expect(columnValue(bands, 100, 101)).toBeCloseTo(1);
    expect(columnValue(bands, 25, 101)).toBeCloseTo(columnValue(bands, 75, 101));
  });

  test("rises at once and falls slowly", () => {
    expect(settle(0, 1)).toBeGreaterThan(0.5);
    expect(settle(1, 0)).toBeGreaterThan(0.8);
  });

  test("reads the identity's colors as the browser gives them", () => {
    expect(rgbOf("#d97706")).toEqual([217, 119, 6]);
    expect(rgbOf(" #fff ")).toEqual([255, 255, 255]);
    expect(rgbOf("rgb(63, 102, 0)")).toEqual([63, 102, 0]);
    expect(rgbOf("")).toBeNull();
  });
});
