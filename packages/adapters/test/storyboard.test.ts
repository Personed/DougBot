import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ffmpegStoryboardRenderer,
  type StoryboardComposition,
  type StoryboardRenderer,
  storyboardCaptionLines,
  storyboardLimits,
} from "../src/storyboard";

/** The FFmpeg storyboard renderer at its limits (ADR 0280): the densest legal storyboard fits, anything past is stopped. */

const renderer = ffmpegStoryboardRenderer();
const ffmpeg = renderer as StoryboardRenderer;
const limits = storyboardLimits as { -readonly [K in keyof typeof storyboardLimits]: number };
const defaults = { ...limits };
const dense = "Àçøð “café” 100% :'[v];\\".padEnd(25, "X");
const composition = (seconds: number, scenes = 12): StoryboardComposition => ({
  template: { id: "portrait-captions", version: 1 },
  seconds: seconds * scenes,
  scenes: Array.from({ length: scenes }, (_, position) => ({
    position,
    seconds,
    title: `Cena ${position + 1} %{pts} ${"X".repeat(30)}`,
    caption: Array(24).fill(dense).join("\n"),
    transition: "cut",
    asset: null,
  })),
});

let root = "";
let previous: string | undefined;
beforeAll(async () => {
  previous = process.env.TMPDIR;
  root = await mkdtemp(join(tmpdir(), "storyboard-limits-"));
  process.env.TMPDIR = root;
});
afterAll(async () => {
  if (previous === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previous;
  await rm(root, { recursive: true, force: true });
});
const leftovers = async () => (await readdir(root)).length;

test("the vertical preview keeps words together when the same rows can fit them", () => {
  expect(storyboardCaptionLines("Café em grãos, torrado esta semana.")).toEqual([
    "Café em grãos, torrado",
    "esta semana.",
  ]);
  expect(storyboardCaptionLines("Início\r\n\r\nFim")).toEqual(["Início", "", "Fim"]);
  expect(storyboardCaptionLines("🟠".repeat(26))).toEqual(["🟠".repeat(25), "🟠"]);
  const full = `A ${"x".repeat(48)}`;
  expect(storyboardCaptionLines(full)).toEqual([full.slice(0, 25), full.slice(25)]);
  expect(storyboardCaptionLines(Array(24).fill(dense).join("\n"))).toEqual(Array(24).fill(dense));
});

test.skipIf(!renderer)(
  "the densest legal storyboard renders in both formats under the size limit",
  async () => {
    for (const format of ["mp4", "gif"] as const) {
      const bytes = await ffmpeg.render(composition(5), format, new AbortController().signal);
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(bytes.byteLength).toBeLessThan(storyboardLimits.bytes);
      expect(await leftovers()).toBe(0);
    }
  },
  30_000,
);

test.skipIf(!renderer)("a one-second GIF keeps its frame on screen for the whole second", async () => {
  const bytes = await ffmpeg.render(composition(1, 1), "gif", new AbortController().signal);
  const control = bytes.findIndex((byte, i) => byte === 0x21 && bytes[i + 1] === 0xf9 && bytes[i + 2] === 0x04);
  expect(control).toBeGreaterThan(0);
  expect((bytes[control + 4] ?? 0) | ((bytes[control + 5] ?? 0) << 8)).toBe(100);
});

test.skipIf(!renderer)("a composition past the scene or time limit is refused before FFmpeg starts", async () => {
  for (const input of [composition(300), composition(1, 2000)]) {
    await expect(ffmpeg.render(input, "mp4", new AbortController().signal)).rejects.toThrow("past its limits");
    expect(await leftovers()).toBe(0);
  }
});

test.skipIf(!renderer)(
  "a render past its CPU, time, size or memory, or canceled, fails and leaves nothing behind",
  async () => {
    const cases: [Partial<typeof limits>, number | null, StoryboardComposition, "mp4" | "gif"][] = [
      [{ cpuSeconds: 1, seconds: 3600 }, null, composition(300), "mp4"],
      [{ wallMs: 300 }, null, composition(5), "gif"],
      [{ bytes: 16 * 1024 }, null, composition(5), "gif"],
      [{ memoryBytes: 32 * 1024 * 1024 }, null, composition(5), "gif"],
      [{}, 200, composition(5), "gif"],
    ];
    try {
      for (const [tweak, abortAfter, input, format] of cases) {
        Object.assign(limits, defaults, tweak);
        const signal = abortAfter ? AbortSignal.timeout(abortAfter) : new AbortController().signal;
        const started = performance.now();
        await expect(ffmpeg.render(input, format, signal)).rejects.toThrow("storyboard");
        expect(performance.now() - started).toBeLessThan(10_000);
        expect(await leftovers()).toBe(0);
      }
    } finally {
      Object.assign(limits, defaults);
    }
  },
  60_000,
);
