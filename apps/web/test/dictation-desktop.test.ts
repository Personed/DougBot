import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";
import { browserRecognition } from "@/hooks/useDictation";

setupDom();

const w = () => window as unknown as Record<string, unknown>;

afterEach(() => {
  delete w().webkitSpeechRecognition;
  delete w().__agentesDesktop;
});

test("the browser's speech recognition dictates in a browser, never in the desktop app (its Chromium has no speech service)", () => {
  const Recognition = function Recognition() {};
  w().webkitSpeechRecognition = Recognition;
  expect(browserRecognition()).toBe(Recognition as never);
  w().__agentesDesktop = { engine: "electron" };
  expect(browserRecognition()).toBeNull();
});
