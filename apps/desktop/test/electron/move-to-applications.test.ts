/**
 * The offer to move the Mac app into Applications (move-to-applications.ts): only a packaged Mac app outside
 * Applications or translocated is asked, once per run and only with the person's labels; "Not now" holds it a week;
 * "Move" hands over to `app.moveToApplicationsFolder`, and a failed move says what to do by hand.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCALES } from "@talos/i18n/locale";
import { provideApi } from "../../electron/main/api";
import {
  HOLD_MS,
  held,
  moveTexts,
  needsMove,
  offerMove,
  resetMoveOffer,
  translocated,
} from "../../electron/main/move-to-applications";
import { menuLabels } from "../../src/control/menu-labels";
import { loadDesktopI18n } from "../../src/i18n";

const LABELS = {
  moveTitle: "Move TALOS to Applications?",
  moveBody: "Outside Applications…",
  moveAllow: "Move to Applications",
  moveNotNow: "Not now",
  moveFailed: "Couldn't move it.",
};
const TRANSLOCATED = "/private/var/folders/x/T/AppTranslocation/ABC/d/TALOS.app/Contents/MacOS/TALOS";

describe("needsMove", () => {
  const base = {
    platform: "darwin" as const,
    packaged: true,
    inApplications: true,
    execPath: "/Applications/TALOS.app/Contents/MacOS/TALOS",
  };
  test("a packaged Mac app in Applications is left alone", () => expect(needsMove(base)).toBe(false));
  test("outside Applications, or translocated even when macOS says it is there, it is asked", () => {
    expect(
      needsMove({ ...base, inApplications: false, execPath: "/Users/a/Downloads/TALOS.app/Contents/MacOS/TALOS" }),
    ).toBe(true);
    expect(needsMove({ ...base, execPath: TRANSLOCATED })).toBe(true);
    expect(translocated(TRANSLOCATED)).toBe(true);
  });
  test("never with TALOS_MOVE_OFFER=off (the release workflow's checks)", () => {
    expect(needsMove({ ...base, inApplications: false, offerOff: true })).toBe(false);
    expect(needsMove({ ...base, execPath: TRANSLOCATED, offerOff: true })).toBe(false);
  });
  test("never in development, on Windows or on Linux", () => {
    expect(needsMove({ ...base, inApplications: false, packaged: false })).toBe(false);
    expect(needsMove({ ...base, inApplications: false, platform: "win32" })).toBe(false);
    expect(needsMove({ ...base, inApplications: false, platform: "linux" })).toBe(false);
  });
  test("'Not now' holds a week", () => {
    expect(held(null, 0)).toBe(false);
    expect(held(1_000, 1_000 + HOLD_MS - 1)).toBe(true);
    expect(held(1_000, 1_000 + HOLD_MS)).toBe(false);
  });
});

describe("offerMove", () => {
  let dir: string;
  let asks: unknown[];
  let answer: number;
  let moved: boolean | Error;
  let inApplications: boolean;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "talos-move-test-"));
    asks = [];
    answer = 0;
    moved = true;
    inApplications = false;
    resetMoveOffer();
    Object.defineProperty(process, "platform", { value: "darwin" });
    provideApi({
      app: {
        isPackaged: true,
        isInApplicationsFolder: () => inApplications,
        moveToApplicationsFolder: () => {
          if (moved instanceof Error) throw moved;
          return moved;
        },
      },
      dialog: {
        showMessageBox: async (options: unknown) => {
          asks.push(options);
          return { response: answer, checkboxChecked: false };
        },
      },
    } as never);
  });
  afterEach(() => {
    provideApi(null);
    if (platform) Object.defineProperty(process, "platform", platform);
    rmSync(dir, { recursive: true, force: true });
  });

  test("waits for the labels, then asks once per run and moves", async () => {
    expect(await offerMove({}, 0, dir)).toBe("waiting");
    expect(asks).toHaveLength(0);
    expect(await offerMove(LABELS, 0, dir)).toBe("moved");
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      message: LABELS.moveTitle,
      buttons: [LABELS.moveAllow, LABELS.moveNotNow],
      cancelId: 1,
    });
    expect(await offerMove(LABELS, 0, dir)).toBe("not-needed");
    expect(asks).toHaveLength(1);
  });

  test("in Applications it never asks", async () => {
    inApplications = true;
    expect(await offerMove(LABELS, 0, dir)).toBe("not-needed");
    expect(asks).toHaveLength(0);
  });

  test("'Not now' is kept for a week across runs", async () => {
    answer = 1;
    expect(await offerMove(LABELS, 1_000, dir)).toBe("declined");
    resetMoveOffer();
    expect(await offerMove(LABELS, 1_000 + HOLD_MS - 1, dir)).toBe("held");
    resetMoveOffer();
    answer = 0;
    expect(await offerMove(LABELS, 1_000 + HOLD_MS, dir)).toBe("moved");
    expect(asks).toHaveLength(2);
  });

  test("a move that fails or throws says how to do it by hand", async () => {
    moved = false;
    expect(await offerMove(LABELS, 0, dir)).toBe("failed");
    expect(asks.at(-1)).toMatchObject({ message: LABELS.moveFailed });
    resetMoveOffer();
    moved = new Error("EPERM");
    expect(await offerMove(LABELS, 0, dir)).toBe("failed");
  });
});

test("every language has the dialog's texts, within the labels' limit", async () => {
  for (const { code } of LOCALES) {
    const texts = moveTexts(menuLabels((await loadDesktopI18n(code, "mac")).t));
    expect({ code, ok: texts !== null }).toEqual({ code, ok: true });
    for (const value of Object.values(texts ?? {})) {
      expect([...value].length).toBeLessThanOrEqual(120);
      expect(value).not.toContain("{{");
    }
  }
});
