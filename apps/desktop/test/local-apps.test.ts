import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopOwnedBy, removeDesktopShortcut } from "../electron/main/local-apps/desktop";
import {
  addLocalAppToDesktop,
  cleanupInstalledLocalApps,
  type InstallerEnv,
  installLocalApp,
  listInstalledApps,
  removeLocalAppFromDesktop,
  uninstallLocalApp,
} from "../electron/main/local-apps/installer";
import { buildLocalAppLink, parseLocalAppLink } from "../electron/main/local-apps/link";
import { LAUNCHER_NAME_MAX, sanitizeLauncherName } from "../electron/main/local-apps/names";
import { routeLocalAppUrl } from "../electron/main/local-apps/windows";
import { checked } from "../electron/main/main-window";

const ORG = "11111111-1111-4111-8111-111111111111";
const APP = "la_AbCdEfGhIjKlMnOp";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "talos-local-apps-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function envFor(platform: NodeJS.Platform): InstallerEnv {
  const homeDir = join(root, platform, "home");
  const dataDir = join(root, platform, "data");
  const desktopDir = join(homeDir, "Desktop");
  mkdirSync(desktopDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return {
    platform,
    homeDir,
    dataDir,
    desktopDir,
    env: {
      HOME: homeDir,
      XDG_DATA_HOME: join(homeDir, ".local", "share"),
      APPDATA: join(dataDir, "roaming"),
    },
  };
}

describe("desktop local apps", () => {
  test("parses and validates talos:// and legacy agenteschat:// mini-app links", () => {
    const link = buildLocalAppLink({ orgId: ORG, appId: APP, window: true });
    expect(link).toBe(`talos://app/${ORG}/${APP}?window=1`);
    expect(parseLocalAppLink(link)).toEqual({ orgId: ORG, appId: APP, window: true });
    expect(parseLocalAppLink(`agenteschat://app/${ORG}/${APP}`)).toEqual({
      orgId: ORG,
      appId: APP,
      window: false,
    });

    expect(parseLocalAppLink("https://evil.example/app/1/2")).toBeNull();
    expect(parseLocalAppLink(`talos://other/${ORG}/${APP}`)).toBeNull();
    expect(parseLocalAppLink(`talos://app/bad org!/${APP}`)).toBeNull();
    expect(parseLocalAppLink(`talos://app/${ORG}/not_a_local_app`)).toBeNull();
    expect(parseLocalAppLink(`talos://app/${ORG}/${APP}/${"a".repeat(600)}`)).toBeNull();
  });

  test("sanitizes OS launcher names safely", () => {
    expect(sanitizeLauncherName("../../etc/passwd\u0000")).not.toContain("/");
    expect(sanitizeLauncherName("../../etc/passwd\u0000")).not.toContain("..");
    expect(sanitizeLauncherName("   CON  ")).not.toBe("CON");
    expect(sanitizeLauncherName("")).toBe("TALOS App");
    expect(sanitizeLauncherName("X".repeat(200)).length).toBeLessThanOrEqual(LAUNCHER_NAME_MAX);
  });

  test("installs launchers and manages Desktop shortcuts across macOS, Linux, and Windows in temp dirs", () => {
    for (const platform of ["linux", "darwin", "win32"] as const) {
      const env = envFor(platform);

      const installed = installLocalApp({ orgId: ORG, appId: APP, name: "Sales Tracker" }, env);
      expect(existsSync(installed.launcherPath)).toBe(true);
      expect(listInstalledApps(ORG, env)).toHaveLength(1);

      const withShortcut = addLocalAppToDesktop({ orgId: ORG, appId: APP, name: "Sales Tracker" }, env);
      const shortcutPath = withShortcut.desktopPath;
      expect(shortcutPath).toBeTruthy();
      if (!shortcutPath) throw new Error("no desktop shortcut");
      expect(existsSync(shortcutPath)).toBe(true);
      expect(desktopOwnedBy(env, shortcutPath, ORG, APP)).toBe(true);

      // Ownership guard: never deletes an unrelated user file placed on Desktop.
      const userFile = join(env.desktopDir, "notes.txt");
      writeFileSync(userFile, "keep me");
      expect(removeDesktopShortcut(env, userFile, ORG, APP)).toBe(false);
      expect(existsSync(userFile)).toBe(true);

      const removedShortcut = removeLocalAppFromDesktop(ORG, APP, env);
      expect(removedShortcut?.desktopPath).toBeNull();
      expect(existsSync(shortcutPath)).toBe(false);

      // Rename cleanly replaces prior launcher.
      const renamed = installLocalApp({ orgId: ORG, appId: APP, name: "Revenue Hub" }, env);
      expect(renamed.name).toBe("Revenue Hub");
      if (platform === "linux") {
        expect(readFileSync(renamed.launcherPath, "utf8")).toContain("X-TALOS-LocalApp=");
      }

      // Cleanup removes stale entries not in keepIds.
      expect(cleanupInstalledLocalApps(ORG, [], env)).toBe(1);
      expect(listInstalledApps(ORG, env)).toEqual([]);
      expect(uninstallLocalApp(ORG, APP, env)).toEqual({ removed: false });
    }
  });

  test("routes standalone mini-app URLs safely", () => {
    const site = new URL("https://chat.example.com");
    expect(routeLocalAppUrl(new URL(`https://chat.example.com/local-app/${ORG}/${APP}`), site, ORG, APP)).toBe("stay");
    expect(routeLocalAppUrl(new URL("blob:https://chat.example.com/123"), site, ORG, APP)).toBe("stay");
    expect(routeLocalAppUrl(new URL("data:text/html,<h1>Hi</h1>"), site, ORG, APP)).toBe("stay");
    expect(routeLocalAppUrl(new URL("about:blank"), site, ORG, APP)).toBe("stay");

    expect(routeLocalAppUrl(new URL("https://chat.example.com/org/other"), site, ORG, APP)).toBe("outside");
    expect(routeLocalAppUrl(new URL("https://example.com"), site, ORG, APP)).toBe("outside");
    expect(routeLocalAppUrl(new URL("mailto:test@example.com"), site, ORG, APP)).toBe("outside");

    expect(routeLocalAppUrl(new URL("file:///etc/passwd"), site, ORG, APP)).toBe("drop");
    expect(routeLocalAppUrl(new URL("javascript:alert(1)"), site, ORG, APP)).toBe("drop");
  });

  test("main-window checked() validates localApp IPC commands", () => {
    expect(checked({ kind: "localAppOpenWindow", orgId: ORG, appId: APP, title: "Demo" })).toEqual({
      kind: "localAppOpenWindow",
      orgId: ORG,
      appId: APP,
      title: "Demo",
    });
    expect(checked({ kind: "localAppAddToDesktop", orgId: ORG, appId: APP, name: "Demo" })).toEqual({
      kind: "localAppAddToDesktop",
      orgId: ORG,
      appId: APP,
      name: "Demo",
    });
    expect(checked({ kind: "localAppCleanup", orgId: ORG, keepIds: [APP, "bad-ignored"] })).toEqual({
      kind: "localAppCleanup",
      orgId: ORG,
      keepIds: [APP],
    });

    expect(() => checked({ kind: "localAppInstall", orgId: "bad org!", appId: APP, name: "Demo" })).toThrow();
    expect(() => checked({ kind: "localAppInstall", orgId: ORG, appId: "bad", name: "Demo" })).toThrow();
  });
});
