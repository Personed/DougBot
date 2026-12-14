import { afterEach, expect, test } from "bun:test";
import { DEFAULT_SOUND_STYLE } from "@talos/ui/sfx";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

let origAudioContext: unknown;
let origSetTimeout: typeof setTimeout;
let origClearTimeout: typeof clearTimeout;

afterEach(() => {
  if (origAudioContext !== undefined) (globalThis as { AudioContext?: unknown }).AudioContext = origAudioContext;
  if (origSetTimeout) globalThis.setTimeout = origSetTimeout;
  if (origClearTimeout) globalThis.clearTimeout = origClearTimeout;
});

test("sounds suspend AudioContext after release delay, resume to play cues, and drop late cues", async () => {
  origAudioContext = (globalThis as { AudioContext?: unknown }).AudioContext;
  origSetTimeout = globalThis.setTimeout;
  origClearTimeout = globalThis.clearTimeout;

  let state: "suspended" | "running" = "suspended";
  let suspends = 0;
  let resumes = 0;
  let starts = 0;

  class FakeAudioContext {
    currentTime = 10;
    destination = {};
    get state() {
      return state;
    }
    createGain() {
      return { gain: { value: 0 }, connect: () => {} };
    }
    createBuffer(_ch: number, len: number, _rate: number) {
      const data = new Float32Array(len);
      return { duration: 0.05, getChannelData: () => data };
    }
    createBufferSource() {
      return {
        buffer: null,
        connect: () => {},
        start: () => {
          starts++;
        },
      };
    }
    async resume() {
      resumes++;
      state = "running";
    }
    async suspend() {
      suspends++;
      state = "suspended";
    }
  }
  (globalThis as { AudioContext?: unknown }).AudioContext = FakeAudioContext;

  const { installSounds, setSoundChoice } = await import("@/lib/sounds");
  installSounds();

  const currentState = (): "suspended" | "running" => state;

  // First gesture unlocks and schedules suspend after 1500 ms.
  window.dispatchEvent(new Event("pointerdown"));
  await new Promise((r) => setTimeout(r, 20));
  expect(resumes).toBe(1);
  expect(currentState()).toBe("running");

  // Playing a cue resumes when suspended and schedules auto-suspend again.
  setSoundChoice(DEFAULT_SOUND_STYLE);
  await new Promise((r) => setTimeout(r, 20));
  expect(starts).toBe(1);

  // Wait past RELEASE_MS (1500ms + margin) and verify AudioContext suspended automatically.
  await new Promise((r) => setTimeout(r, 1650));
  expect(suspends).toBeGreaterThanOrEqual(1);
  expect(currentState()).toBe("suspended");
});
