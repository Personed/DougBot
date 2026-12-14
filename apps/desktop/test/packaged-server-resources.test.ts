import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EXTERNAL } from "../../../scripts/native-package";

const REPO = resolve(import.meta.dir, "../../..");
const DESKTOP = join(REPO, "apps/desktop");

interface FileMatcherLike {
  from: string;
  to: string;
}

interface FileMatcherModule {
  getFileMatchers: (
    config: Record<string, unknown>,
    name: "extraResources",
    defaultDestination: string,
    options: {
      macroExpander: (pattern: string) => string;
      customBuildOptions: Record<string, unknown>;
      globalOutDir: string;
      defaultSrc: string;
    },
  ) => FileMatcherLike[] | null;
  copyFiles: (matchers: FileMatcherLike[] | null) => Promise<void>;
}

function loadFileMatcher(): FileMatcherModule {
  const fromDesktop = createRequire(join(DESKTOP, "package.json"));
  const fromBuilder = createRequire(fromDesktop.resolve("electron-builder"));
  return fromBuilder("app-builder-lib/out/fileMatcher") as FileMatcherModule;
}

describe("packaged server node_modules resources", () => {
  test("electron-builder extraResources copies server/node_modules for mac, win, and linux", async () => {
    const { getFileMatchers, copyFiles } = loadFileMatcher();
    const config = Bun.YAML.parse(readFileSync(join(DESKTOP, "electron-builder.yml"), "utf8")) as Record<
      string,
      unknown
    >;

    const root = mkdtempSync(join(tmpdir(), "talos-extra-res-"));
    try {
      const stage = join(root, "stage");
      const nativeServer = join(stage, "resources/native/server");
      mkdirSync(join(stage, "resources/icons"), { recursive: true });
      mkdirSync(join(stage, "resources/licenses"), { recursive: true });
      mkdirSync(join(stage, "resources/binaries/arm64"), { recursive: true });
      mkdirSync(join(stage, "resources/binaries/x64"), { recursive: true });
      mkdirSync(join(stage, "resources/native/web/assets"), { recursive: true });
      mkdirSync(join(stage, "resources/native/licenses/npm"), { recursive: true });
      mkdirSync(join(stage, "build/locales"), { recursive: true });
      writeFileSync(join(root, "LICENSE"), "license");
      writeFileSync(join(root, "NOTICE"), "notice");
      // Minimal placeholder structure matching what electron-builder resolves from projectDir.
      mkdirSync(join(root, "apps/desktop"), { recursive: true });
      mkdirSync(join(nativeServer, "lib"), { recursive: true });
      mkdirSync(join(nativeServer, "migrations-sqlite"), { recursive: true });
      writeFileSync(join(nativeServer, "native.js"), "import './lib/native.js';\n");
      writeFileSync(join(nativeServer, "lib/native.js"), "export async function main() { return 0; }\n");
      writeFileSync(join(nativeServer, "migrations-sqlite/0000.sql"), "SELECT 1;\n");

      for (const pkg of EXTERNAL) {
        const pkgDir = join(nativeServer, "node_modules", pkg);
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: pkg, version: "0.0.0" }));
      }

      // Copy icons/licenses/binaries stubs under stage directly and point defaultSrc at stage so nothing mutates REPO.
      writeFileSync(join(stage, "resources/icons/app.png"), "png");
      writeFileSync(join(stage, "resources/licenses/LICENSE.txt"), "lic");
      writeFileSync(join(stage, "resources/native/web/index.html"), "<html></html>");
      writeFileSync(join(stage, "resources/native/web/assets/app.js"), "console.log(1);");
      for (const ext of ["gz", "br", "zst"]) {
        writeFileSync(join(stage, `resources/native/web/assets/app.js.${ext}`), ext);
      }
      writeFileSync(join(stage, "resources/native/licenses/npm/pkg.txt"), "npm");
      writeFileSync(join(stage, "resources/binaries/arm64/agentes-runner"), "bin-arm64");
      writeFileSync(join(stage, "resources/binaries/x64/agentes-runner"), "bin-x64");
      writeFileSync(join(stage, "resources/binaries/x64/agentes-runner.exe"), "exe");
      writeFileSync(join(stage, "build/locales/InfoPlist.strings"), "");

      for (const [platformKey, arch] of [
        ["mac", "arm64"],
        ["mac", "x64"],
        ["win", "x64"],
        ["linux", "x64"],
      ] as const) {
        const outDir = join(root, "out", `${platformKey}-${arch}`);
        const dest = join(outDir, "resources");
        const platformConfig = (config[platformKey] ?? {}) as Record<string, unknown>;
        const matchers = getFileMatchers(config, "extraResources", dest, {
          // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own arch macro
          macroExpander: (p) => p.replaceAll("${arch}", arch),
          customBuildOptions: platformConfig,
          globalOutDir: outDir,
          defaultSrc: stage,
        });
        await copyFiles(matchers);

        expect(existsSync(join(dest, "server/native.js"))).toBe(true);
        expect(existsSync(join(dest, "server/lib/native.js"))).toBe(true);
        expect(existsSync(join(dest, "server/migrations-sqlite/0000.sql"))).toBe(true);
        for (const pkg of EXTERNAL) {
          expect(existsSync(join(dest, "server/node_modules", pkg, "package.json"))).toBe(true);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("desktop.yml checks server/node_modules and verifies the server from inside the packaged app", () => {
    const yml = readFileSync(join(REPO, ".github/workflows/desktop.yml"), "utf8");

    // login-check must run against the packaged app's resources across all 3 OSes, never the pre-pack staging dir.
    expect(yml).not.toMatch(/login-check\.ts[^\n]*apps\/desktop\/resources\/native/);
    expect(yml).toMatch(/login-check\.ts\s+"\$RES\/bin\/agentes-runner"\s+"\$RES"\s+"\$APP\/Contents\/MacOS\/TALOS"/);
    expect(yml).toMatch(
      /login-check\.ts\s+"\$RES\/bin\/agentes-runner\.exe"\s+"\$RES"[\s\\]+apps\/desktop\/release\/win-unpacked\/TALOS\.exe --pointer/,
    );
    expect(yml).toMatch(/@koromix\/koffi-win32-\$\{arch\}\/win32_\$\{arch\}\/koffi\.node/);
    expect(yml).toMatch(
      /login-check\.ts[\s\\]+"\$dir\/squashfs-root\/resources\/bin\/agentes-runner"\s+"\$dir\/squashfs-root\/resources"\s+"\$APPIMAGE"/,
    );

    // Every packaged artifact check must require the SQLite migrations and the bundled native packages.
    expect(yml).toContain('"$RES/server/migrations-sqlite/0000_sqlite_baseline.sql"');
    expect(yml).toContain('"$R/server/migrations-sqlite/0000_sqlite_baseline.sql"');
    expect(yml).toContain("/resources/server/migrations-sqlite/0000_sqlite_baseline.sql");
    expect(yml).toContain('"$dir/squashfs-root/resources/server/migrations-sqlite/0000_sqlite_baseline.sql"');
    expect(yml).toContain("libpg-query/package.json");
    expect(yml).not.toContain("@electric-sql/pglite");

    // Linux must also smoke-test the server directly from the extracted AppImage resources.
    expect(yml).toContain(
      'bun apps/desktop/scripts/server-smoke.ts "$dir/squashfs-root/resources/bin/agentes-runner" "$dir/squashfs-root/resources"',
    );

    // macOS builds are split per CPU architecture (arm64 + x64) rather than universal.
    expect(yml).toContain("electron-builder --mac --arm64 --x64 --publish never");
    expect(yml).not.toContain("--mac --universal");
    expect(yml).toContain("name: desktop-macos-arm64");
    expect(yml).toContain("name: desktop-macos-x64");
    expect(yml).toContain("Stamp build version");
    expect(yml).toContain("name: desktop-macos-arm64-dmg");
  });

  test("login-check and server-smoke disable Bun global cache/auto-install and reject missing server/node_modules", () => {
    for (const rel of ["apps/desktop/scripts/login-check.ts", "apps/desktop/scripts/server-smoke.ts"]) {
      const src = readFileSync(join(REPO, rel), "utf8");
      expect(src).toContain("--install=disable");
      expect(src).toContain("BUN_INSTALL");
      expect(src).toContain("BUN_INSTALL_CACHE_DIR");
      expect(src).toContain("USERPROFILE");
      expect(src).toContain("cwd: data");
    }

    // Prove directly that with isolated env + --install=disable, Bun cannot mask missing server/node_modules.
    const root = mkdtempSync(join(tmpdir(), "talos-no-bun-cache-"));
    try {
      const emptyHome = join(root, "home");
      const emptyBun = join(root, "bun");
      const emptyCache = join(root, "bun-cache");
      const dataDir = join(root, "data");
      const serverLib = join(root, "packaged/resources/server/lib");
      mkdirSync(emptyHome, { recursive: true });
      mkdirSync(emptyBun, { recursive: true });
      mkdirSync(emptyCache, { recursive: true });
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(serverLib, { recursive: true });
      const entry = join(serverLib, "probe.js");
      writeFileSync(entry, 'import "@resvg/resvg-wasm";\n');

      const res = Bun.spawnSync([process.execPath, "--install=disable", entry], {
        cwd: dataDir,
        env: {
          PATH: process.env.PATH ?? "",
          BUN_BE_BUN: "1",
          HOME: emptyHome,
          USERPROFILE: emptyHome,
          BUN_INSTALL: emptyBun,
          BUN_INSTALL_CACHE_DIR: emptyCache,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(res.exitCode).not.toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
