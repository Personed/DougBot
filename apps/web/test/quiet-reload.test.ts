import { describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { mayReloadQuietly, mediaInUse, type QuietState } from "../src/lib/quiet-reload";

const ORG = "/org/org-1";
const away: QuietState = { hidden: true, pathname: `${ORG}/dm/agent/agent-1`, writing: 0, media: false, dialog: false };

describe("a new version loads while nobody looks", () => {
  test("a hidden conversation reloads", () => {
    expect(mayReloadQuietly(away)).toBe(true);
    for (const path of ["/c/geral", "/dm/person/x", "/threads/t1"])
      expect(mayReloadQuietly({ ...away, pathname: ORG + path })).toBe(true);
  });

  test("never in front of the person", () => {
    expect(mayReloadQuietly({ ...away, hidden: false })).toBe(false);
  });

  test("never over what a reload would lose or cut", () => {
    expect(mayReloadQuietly({ ...away, writing: 1 })).toBe(false);
    expect(mayReloadQuietly({ ...away, media: true })).toBe(false);
    expect(mayReloadQuietly({ ...away, dialog: true })).toBe(false);
  });

  test("only a conversation: another page may hold a form being filled", () => {
    for (const path of ["", "/settings", "/agents/x", "/drive/f1", "/issues"])
      expect(mayReloadQuietly({ ...away, pathname: ORG + path })).toBe(false);
    expect(mayReloadQuietly({ ...away, pathname: "/login" })).toBe(false);
  });

  test("a sound or video playing counts as media in use", () => {
    document.body.innerHTML = "<audio></audio>";
    expect(mediaInUse(document)).toBe(false);
    const audio = document.querySelector("audio") as HTMLAudioElement;
    Object.defineProperty(audio, "paused", { value: false });
    expect(mediaInUse(document)).toBe(true);
    document.body.innerHTML = "";
  });
});
