import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import { LOCALES } from "@talos/i18n/locale";
import { checkLocale } from "@talos/i18n/testing";
import identical from "../../../packages/i18n/test/identical.json";
import { leaves as entries } from "../../../packages/i18n/test/leaves";
import { filesNamingMakers } from "../../../packages/i18n/test/maker-words";
import { unplainLeaves } from "../../../packages/i18n/test/plain-marks";
import { misplaced, staleLines } from "../../../packages/i18n/test/setups";
import {
  createDesktopI18n,
  DESKTOP_STRINGS,
  desktopStrings,
  loadDesktopI18n,
  pickLocale,
  switchDesktopLocale,
  withDesktopKeys,
} from "../src/i18n";
import { desktopEn } from "../src/i18n/keys.en";
import { desktopPtBR } from "../src/i18n/keys.pt-BR";

const BUILD = join(import.meta.dir, "../build");

/** The package's own settings (electron-builder.yml): what the bundle and the installer are made from. */
// biome-ignore lint/suspicious/noExplicitAny: a parsed YAML file, read for the few keys the tests name
const builder = async (): Promise<any> =>
  Bun.YAML.parse(await Bun.file(join(import.meta.dir, "../electron-builder.yml")).text());

/** Every leaf path of a strings tree. */
function leaves(tree: object, prefix = ""): string[] {
  return Object.entries(tree).flatMap(([k, v]) =>
    v && typeof v === "object" ? leaves(v as object, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}
function values(tree: object): string[] {
  return Object.values(tree).flatMap((v) => (v && typeof v === "object" ? values(v as object) : [String(v)]));
}

describe("desktop strings", () => {
  test("every language against English: keys, plural forms, placeholders, tags (ADR 0122)", () => {
    for (const { code, ready } of LOCALES.filter((l) => l.code !== "en")) {
      const same = (identical.desktop as Record<string, string[]>)[code] ?? [];
      // Both sides as the app shows them: under this instance's name (`brandTree`, DESKTOP_STRINGS).
      const problems = checkLocale({
        source: DESKTOP_STRINGS.en,
        target: DESKTOP_STRINGS[code],
        code,
        ready,
        identical: same,
      });
      expect({ code, problems }).toEqual({ code, problems: [] });
    }
    // A language with nothing yet reads English, its device names too.
    expect(desktopStrings("ja").device.windows).toBe(desktopEn.device.windows);
  });

  test("no empty strings and no internal names in the UI", () => {
    for (const s of [...values(desktopPtBR), ...values(desktopEn)]) {
      expect(s.trim().length).toBeGreaterThan(0);
      expect(s).not.toMatch(/\b(runner|MCP|protocol|protocolo|sidecar|Tauri|PGlite)\b/i);
    }
  });

  test("no semicolon, no em dash", () => {
    expect([desktopEn, desktopPtBR].flatMap((tree) => unplainLeaves(tree))).toEqual([]);
  });

  test("words true in every setup", () => {
    const desktop = (tree: object) => entries(tree).map(([k, v]): [string, string] => [`desktop.${k}`, String(v)]);
    const en = desktop(desktopEn);
    const pt = desktop(desktopPtBR);
    expect([...misplaced(en, "en"), ...misplaced(pt, "pt-BR")]).toEqual([]);
    const keys = [...en, ...pt].map(([k]) => k);
    expect(staleLines(keys, "desktop.")).toEqual([]);
  });

  test("Claude and ChatGPT, not their makers, in what the app shows", () => {
    const app = join(import.meta.dir, "..");
    expect(filesNamingMakers([join(app, "src")]).map((f) => relative(app, f))).toEqual([]);
  });

  test("a path to a setting stays on one line: no-break spaces around its ›", () => {
    for (const tree of [desktopPtBR, desktopEn]) {
      const paths = values(tree).filter((s) => s.includes("›"));
      expect(paths.length).toBeGreaterThanOrEqual(1);
      for (const s of paths)
        expect({ s, alone: s.split("\u00a0›\u00a0").join("").includes("›") }).toEqual({ s, alone: false });
    }
  });

  test("merged under desktop.* next to the shared strings", () => {
    const res = withDesktopKeys({ "pt-BR": { translation: { a: "1" } }, en: { translation: { a: "2" } } });
    expect(res.en?.translation?.desktop).toEqual(DESKTOP_STRINGS.en);
    expect(res["pt-BR"]?.translation?.a).toBe("1");
  });

  test("translates with plurals in both languages", () => {
    const pt = createDesktopI18n("pt-BR");
    expect(pt.t("desktop.orgCount", { count: 1 })).toBe("1 workspace");
    expect(pt.t("desktop.orgCount", { count: 2 })).toBe("2 workspaces");
    const en = createDesktopI18n("en");
    expect(en.t("desktop.tray.now")).toBe("Now");
  });

  test("the Mac lists only ready languages as the app's", async () => {
    const mac = (await builder()).mac;
    expect(mac.extendInfo.CFBundleLocalizations).toEqual(LOCALES.filter((l) => l.ready).map((l) => l.code));
    // The reference plist says the same (the package's `extendInfo` is what the bundle gets).
    const plist = await Bun.file(join(BUILD, "Info.plist")).text();
    const listed = plist.match(/<key>CFBundleLocalizations<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? "";
    expect([...listed.matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1])).toEqual(
      mac.extendInfo.CFBundleLocalizations,
    );
    expect(mac.extendInfo.CFBundleAllowMixedLocalizations).toBe(true);
  });

  test("the Mac's permission prompts in every language, each file in the bundle", async () => {
    const config = await builder();
    const info = config.mac.extendInfo as Record<string, unknown>;
    const prompts = Object.keys(info)
      .filter((key) => /^NS\w+UsageDescription$/.test(key))
      .sort();
    expect(prompts.length).toBe(7);
    // The reference plist and the package agree on every English prompt and on the Bonjour services.
    const plist = await Bun.file(join(BUILD, "Info.plist")).text();
    for (const key of prompts) {
      const english = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1];
      expect({ key, english }).toEqual({ key, english: info[key] as string });
    }
    const services = plist.match(/<key>NSBonjourServices<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? "";
    expect([...services.matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1])).toEqual(
      info.NSBonjourServices as string[],
    );
    // Each language's own prompts go to the bundle's Resources, where the Mac reads them (`mac.extraResources`).
    expect(config.mac.extraResources).toContainEqual({ from: "build/locales", to: "." });
    for (const { code } of LOCALES.filter((l) => l.ready && l.code !== "en")) {
      const path = join(BUILD, "locales", `${code}.lproj`, "InfoPlist.strings");
      const strings = [...(await Bun.file(path).text()).matchAll(/^"(\w+)" = "([^"]+)";$/gm)];
      expect({ code, keys: strings.map((m) => m[1]).sort() }).toEqual({ code, keys: prompts });
    }
    // The global resources are not replaced by the Mac's: electron-builder adds the two lists.
    const global = config.extraResources.map((r: { to: string }) => r.to);
    expect(global).toEqual(expect.arrayContaining(["icons", "licenses", "LICENSE", "NOTICE", "server", "web"]));
    // The runner and agent-browser are the platform's own, so the list of one never replaces another's.
    expect(global).not.toContain("bin");
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own macro, written as it is
    expect(config.win.extraResources).toEqual([{ from: "resources/binaries/${arch}", to: "bin" }]);
    expect(config.linux.extraResources).toEqual([{ from: "resources/binaries", to: "bin" }]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: electron-builder's own macro, written as it is
    expect(config.mac.extraResources).toContainEqual({ from: "resources/binaries/${arch}", to: "bin" });
  });

  test("the Windows installer has our words in each language it lists", async () => {
    const config = (await builder()).nsis;
    expect(config.include).toBe("build/installer/installer.nsh");
    const nsh = await Bun.file(join(BUILD, "installer/installer.nsh")).text();
    // Electron-builder's own template is the installer: nothing of the Tauri one's placeholders is left in ours.
    expect(nsh).not.toMatch(/\{\{|nsis_tauri_utils|MAINBINARYNAME/);
    for (const hook of ["customHeader", "customWelcomePage", "customPageAfterChangeDir", "customFinishPage"]) {
      expect(nsh).toContain(`!macro ${hook}`);
    }
    const lines = [...nsh.matchAll(/^LangString (\w+) \$\{LANG_(\w+)\} "[^"]+"$/gm)];
    const keysOf = (lang: string) =>
      lines
        .filter((m) => m[2] === lang)
        .map((m) => m[1])
        .sort();
    // electron-builder's names for the languages it lists (`SpanishInternational` for Spanish).
    const nsisName: Record<string, string> = {
      en_US: "ENGLISH",
      pt_BR: "PORTUGUESEBR",
      es_ES: "SPANISHINTERNATIONAL",
      fr_FR: "FRENCH",
      de_DE: "GERMAN",
      it_IT: "ITALIAN",
      nl_NL: "DUTCH",
      ja_JP: "JAPANESE",
      ko_KR: "KOREAN",
      zh_CN: "SIMPCHINESE",
      tr_TR: "TURKISH",
      ru_RU: "RUSSIAN",
    };
    const listed: string[] = config.installerLanguages;
    expect(config.multiLanguageInstaller).toBe(true);
    expect(listed.every((l) => nsisName[l])).toBe(true);
    // A LangString for a language the installer leaves out fails makensis (its LANG_ constant is undefined).
    expect([...new Set(lines.map((m) => m[2]))].sort()).toEqual(listed.map((l) => nsisName[l]).sort());
    const english = keysOf("ENGLISH");
    expect(english.length).toBe(11);
    for (const lang of listed) {
      expect({ lang, keys: keysOf(nsisName[lang] ?? "") }).toEqual({ lang, keys: english });
    }
    // Every language the installer lists is one of the app's ready ones.
    const ready = new Set(LOCALES.filter((l) => l.ready).map((l) => l.code.replace(/-.*/, "").toLowerCase()));
    for (const lang of listed) expect(ready.has(lang.slice(0, 2).toLowerCase())).toBe(true);
    // The pictures it names are the ones the CI step draws.
    expect([config.installerSidebar, config.uninstallerSidebar, config.installerHeader]).toEqual([
      "build/installer/side.bmp",
      "build/installer/side-done.bmp",
      "build/installer/header.bmp",
    ]);
    const art = await Bun.file(join(import.meta.dir, "../scripts/installer-art.ts")).text();
    for (const picture of ["side.bmp", "side-done.bmp", "header.bmp"])
      expect(art).toContain(`build/installer/${picture}`);
  });

  test("a window loads only its language and English, and the next one when picked", async () => {
    const i18n = await loadDesktopI18n("pt-BR", "windows");
    expect(i18n.t("desktop.place.goHere")).toBe("Preparar este PC");
    expect(Object.keys(i18n.store.data).sort()).toEqual(["en", "pt-BR"]);
    switchDesktopLocale(i18n, "ja", "windows");
    await new Promise<void>((done) => i18n.on("languageChanged", () => done()));
    expect(Object.keys(i18n.store.data).sort()).toEqual(["en", "ja", "pt-BR"]);
    expect(i18n.t("desktop.tray.now")).toBe("現在");
  });

  test("this computer's name fills {{device}} everywhere, by system and language", () => {
    expect(createDesktopI18n("pt-BR", "mac").t("desktop.tray.calmBody")).toBe(
      "Os agentes usam este Mac quando precisam.",
    );
    expect(createDesktopI18n("pt-BR", "windows").t("desktop.place.goHere")).toBe("Preparar este PC");
    expect(createDesktopI18n("pt-BR", "linux").t("desktop.link.chipHere")).toBe("Este computador");
    expect(createDesktopI18n("en", "linux").t("desktop.connect.httpRefused", { host: "192.168.1.20:3000" })).toBe(
      "192.168.1.20:3000 doesn't use a secure connection (https), and only servers on this computer may go without one. Use its https address or its Tailscale one.",
    );
    for (const s of [...values(desktopPtBR), ...values(desktopEn)]) {
      // "this Mac" always through {{device}}, so Windows and Linux read right.
      expect(s).not.toMatch(/\b(this|este|neste|deste) Mac\b/i);
    }
  });

  test("what the app shows in the Cloud names no computer", () => {
    const get = (tree: object, path: string) =>
      path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], tree);
    const cloudKeys = [
      ...leaves(desktopEn.first).map((k) => `first.${k}`),
      "servers.title",
      "servers.lead",
      "servers.cloud",
      "servers.cloudSub",
      "servers.open",
      "servers.openNow",
      "servers.add",
      "servers.manage",
      "servers.remove",
      "servers.removeTitle",
      "servers.removeBody",
      "tray.open",
      "tray.prefs",
      "tray.quit",
      "tray.label",
      "tray.waiting_one",
      "tray.waiting_other",
      "tray.nothingWaiting",
      "tray.unreachable",
      "cover.offline",
      "cover.unreachable",
      "cover.otherServer",
      "link.question",
      "link.questionSignIn",
      "link.questionClaim",
      "link.leave",
      "link.connect",
      "link.continue",
      "link.checking",
      "link.notALink",
      "prefs.nav.general",
      "prefs.nav.servers",
      "prefs.nav.updates",
      "prefs.general.title",
      "prefs.general.behavior",
      "prefs.general.launchTitle",
      "prefs.general.notifySiteTitle",
      "prefs.general.notifySiteDesc",
      "prefs.general.menuBarTitle",
      ...leaves(desktopEn.prefs.updates).map((k) => `prefs.updates.${k}`),
    ];
    for (const tree of [desktopEn, desktopPtBR]) {
      for (const key of cloudKeys) {
        const text = get(tree, key);
        expect({ key, text: typeof text }).toEqual({ key, text: "string" });
        expect({ key, text }).not.toEqual({
          key,
          text: expect.stringMatching(/\{\{device\}\}|\bMac\b|\bPC\b|computer|computador/i),
        });
      }
    }
  });

  test("picks the Mac's language", () => {
    expect(pickLocale(["pt-PT"])).toBe("pt-BR");
    expect(pickLocale(["en-GB", "pt-BR"])).toBe("en");
    expect(pickLocale(["xx-XX"])).toBe("en");
  });
});
