import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provideApi } from "../../electron/main/api";
import {
  ENTRY_NAME,
  entryText,
  execWord,
  launchCommand,
  registerLinkHandler,
  writeEntry,
} from "../../electron/main/protocol-client";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "talos-proto-"));
});
afterEach(() => {
  provideApi(null);
  rmSync(root, { recursive: true, force: true });
});

describe("the link handler of a copy no package registered", () => {
  test("quotes a word as the desktop entry spec asks", () => {
    expect(execWord("/home/ana/TALOS.AppImage")).toBe("/home/ana/TALOS.AppImage");
    expect(execWord("/home/ana/My Apps/Doug$Bot.AppImage")).toBe('"/home/ana/My Apps/Doug\\$Bot.AppImage"');
    expect(execWord('a"b`c%d')).toBe('"a\\"b\\`c%%d"');
  });

  test("the launcher takes the link as %U for both schemes", () => {
    expect(entryText(["/home/ana/TALOS.AppImage"])).toContain("Exec=/home/ana/TALOS.AppImage %U\n");
    const text = entryText(["/home/ana/My Apps/TALOS.AppImage"]);
    expect(text).toContain('Exec="/home/ana/My Apps/TALOS.AppImage" %U\n');
    expect(text).toContain("MimeType=x-scheme-handler/talos;x-scheme-handler/agenteschat;\n");
  });

  test("what starts the copy: the AppImage file, never its mount; the source's program and folder; else nothing", () => {
    expect(launchCommand({ APPIMAGE: "/home/ana/D.AppImage" }, false, "/tmp/.mount_x/talos", "/a")).toEqual([
      "/home/ana/D.AppImage",
    ]);
    expect(launchCommand({}, true, "/x/electron", "/a/b", "linux")).toEqual(["/x/electron", "/a/b"]);
    expect(launchCommand({}, false, "/opt/TALOS/talos", "/a", "linux")).toBeNull();
    expect(launchCommand({}, false, "/Applications/TALOS.app/Contents/MacOS/TALOS", "/a", "darwin")).toBeNull();
  });

  test("the installed Windows app registers its own exe: its installer's NSIS never reads `protocols`", () => {
    const exe = "C:\\Users\\Ana\\AppData\\Local\\Programs\\TALOS\\TALOS.exe";
    expect(launchCommand({}, false, exe, "C:\\x", "win32")).toEqual([exe]);
    // From the source on Windows: still the program and the app's folder.
    expect(launchCommand({}, true, "C:\\e\\electron.exe", "/a/b", "win32")).toEqual(["C:\\e\\electron.exe", "/a/b"]);
  });

  test("written once, again when the file moved, never over the .deb's own launcher", () => {
    const disk = {
      read: (p: string) => {
        try {
          return readFileSync(p, "utf8");
        } catch {
          return null;
        }
      },
      write: (p: string, t: string) => {
        require("node:fs").mkdirSync(join(p, ".."), { recursive: true });
        writeFileSync(p, t);
      },
      exists: (p: string) => disk.read(p) !== null,
    };
    const pkg = join(root, "pkg.desktop");
    expect(writeEntry(["/a/D.AppImage"], root, disk, pkg)).toBe(true);
    expect(readFileSync(join(root, "applications", ENTRY_NAME), "utf8")).toContain("Exec=/a/D.AppImage %U");
    expect(writeEntry(["/a/D.AppImage"], root, disk, pkg)).toBe(false);
    expect(writeEntry(["/b/D.AppImage"], root, disk, pkg)).toBe(true);
    writeFileSync(pkg, "");
    expect(writeEntry(["/c/D.AppImage"], root, disk, pkg)).toBe(false);
    expect(readFileSync(join(root, "applications", ENTRY_NAME), "utf8")).toContain("/b/D.AppImage");
  });

  test("packaged macOS reclaims dougbot:// and agenteschat:// unless already default", () => {
    const calls: unknown[][] = [];
    const setAsDefaultProtocolClient = (...args: unknown[]) => {
      calls.push(args);
      return true;
    };
    provideApi({
      app: {
        isDefaultProtocolClient: () => false,
        setAsDefaultProtocolClient,
      } as never,
    });
    registerLinkHandler("darwin", false);
    expect(calls).toEqual([["dougbot"], ["agenteschat"]]);

    calls.length = 0;
    provideApi({
      app: {
        isDefaultProtocolClient: (scheme: string) => scheme === "dougbot",
        setAsDefaultProtocolClient,
      } as never,
    });
    registerLinkHandler("darwin", false);
    expect(calls).toEqual([["agenteschat"]]);
  });

  test("packaged Linux without AppImage skips Electron protocol registration", () => {
    const calls: unknown[][] = [];
    provideApi({
      app: {
        isDefaultProtocolClient: () => false,
        setAsDefaultProtocolClient: (...args: unknown[]) => {
          calls.push(args);
          return true;
        },
      } as never,
    });
    registerLinkHandler("linux", false);
    expect(calls).toEqual([]);
  });
});
