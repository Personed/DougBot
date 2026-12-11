/**
 * Regression test for macOS tray icon sizing: template PNGs from `scripts/icons.ts` are 36×36 (18 pt @2x), so `icon()`
 * on macOS must pass `{ scaleFactor: 2 }` to `nativeImage.createFromBuffer` and mark them as template images, while
 * keeping `color` and non-macOS tray icons unscaled and non-template.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provideApi } from "../../electron/main/api";
import { configurePaths } from "../../electron/main/paths";
import { icon, resetTray } from "../../electron/main/tray";

interface RecordedCall {
  buffer: Buffer;
  options: { scaleFactor?: number } | undefined;
  argCount: number;
  templateCalls: boolean[];
}

const dirs: string[] = [];

function setupFakeTray(platform: NodeJS.Platform) {
  const dir = mkdtempSync(join(tmpdir(), "talos-tray-test-"));
  dirs.push(dir);
  const trayDir = join(dir, "icons", "tray");
  mkdirSync(trayDir, { recursive: true });
  for (const name of ["idle", "update", "color"] as const) {
    writeFileSync(join(trayDir, `${name}.png`), Buffer.from(`png:${name}`));
  }

  configurePaths({ home: dir, platform, env: {}, resources: dir });

  const calls: RecordedCall[] = [];
  provideApi({
    nativeImage: {
      createFromBuffer: ((...args: [Buffer, { scaleFactor?: number }?]) => {
        const templateCalls: boolean[] = [];
        const record: RecordedCall = {
          buffer: args[0],
          options: args[1],
          argCount: args.length,
          templateCalls,
        };
        calls.push(record);
        return {
          setTemplateImage: (flag: boolean) => {
            templateCalls.push(flag);
          },
        };
      }) as never,
    } as never,
  });

  return calls;
}

afterEach(() => {
  resetTray();
  provideApi(null);
  configurePaths(null);
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("tray icon scaleFactor and template handling", () => {
  test("on darwin, template state icons pass { scaleFactor: 2 }, setTemplateImage(true), and are cached", () => {
    const calls = setupFakeTray("darwin");

    const firstIdle = icon("idle");
    const updateImg = icon("update");
    const cachedIdle = icon("idle");

    expect(cachedIdle).toBe(firstIdle);
    expect(updateImg).not.toBe(firstIdle);
    expect(calls).toHaveLength(2);

    expect(calls[0]?.buffer).toEqual(Buffer.from("png:idle"));
    expect(calls[0]?.argCount).toBe(2);
    expect(calls[0]?.options).toEqual({ scaleFactor: 2 });
    expect(calls[0]?.templateCalls).toEqual([true]);

    expect(calls[1]?.buffer).toEqual(Buffer.from("png:update"));
    expect(calls[1]?.argCount).toBe(2);
    expect(calls[1]?.options).toEqual({ scaleFactor: 2 });
    expect(calls[1]?.templateCalls).toEqual([true]);
  });

  test("on darwin, color icon is loaded without scaleFactor and without setTemplateImage", () => {
    const calls = setupFakeTray("darwin");

    icon("color");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.buffer).toEqual(Buffer.from("png:color"));
    expect(calls[0]?.argCount).toBe(1);
    expect(calls[0]?.options).toBeUndefined();
    expect(calls[0]?.templateCalls).toEqual([]);
  });

  test("on linux and win32, tray icons load without scaleFactor and without setTemplateImage", () => {
    for (const platform of ["linux", "win32"] as const) {
      resetTray();
      const calls = setupFakeTray(platform);

      icon("color");
      icon("idle");

      expect(calls).toHaveLength(2);
      for (const call of calls) {
        expect(call.argCount).toBe(1);
        expect(call.options).toBeUndefined();
        expect(call.templateCalls).toEqual([]);
      }
    }
  });
});
