import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { APP_PAGES } from "@talos/client/lib/app-pages";
import { sourceFiles, withoutComments } from "../../../packages/i18n/test/maker-words";

/**
 * The phone app opens its own server's screens itself: a row a person taps pushes a native screen, never the website
 * in a browser (docs/adr/doug-0070-native-chrome.md, ADR 0154). The ways out kept below are the ones the app cannot
 * take: a third party's sign-in or install, a payment on the web, the mail and phone apps, and a document or a live
 * block that is a page.
 */

const APP = join(import.meta.dir, "..");
const ROOTS = [join(APP, "src"), join(APP, "app")];

/** Every call (or tag) that would leave the app, with the name the allowlist below uses. */
const RULES: { id: Rule; pattern: RegExp }[] = [
  { id: "openOwnPage", pattern: /\bopenOwnPage\s*\(/ },
  { id: "openWebPath", pattern: /\bopenWebPath\s*\(/ },
  { id: "agentSite", pattern: /\b(?:openSitePath|useOpenAgentSite|agentSitePath|newAgentSitePath)\s*\(/ },
  { id: "openBrowserAsync", pattern: /\bopenBrowserAsync\s*\(/ },
  { id: "openAuthSessionAsync", pattern: /\bopenAuthSessionAsync\s*\(/ },
  { id: "Linking.openURL", pattern: /\bLinking\.openURL\s*\(/ },
  { id: "settingsUrl", pattern: /\b(?:webSettingsUrl|appsSettingsUrl)\s*\(/ },
  // A tap that hands the person's own server address to the system's browser instead of the app's screen.
  { id: "openLink", pattern: /\bopenLink(?:Async)?\s*\([^)\n]*\bserverUrl\s*\(/ },
  { id: "WebView", pattern: /<WebView\b/ },
];

type Rule =
  | "openOwnPage"
  | "openWebPath"
  | "agentSite"
  | "openBrowserAsync"
  | "openAuthSessionAsync"
  | "Linking.openURL"
  | "settingsUrl"
  | "openLink"
  | "WebView";

interface Exception {
  /** The file, from the package's root (`apps/mobile`). */
  file: string;
  /** The one line of it, as it is in the source. */
  snippet: string;
  /** Which rule it answers to. */
  rule: Rule;
  /** Why it stays. */
  why: string;
}

/**
 * The ways out that stay, each with why. A third party's sign-in or an app manifest runs in the system's browser
 * (the provider's own page, handed back to the app by its return address); the plan and the credits are paid on the
 * website, never inside the app (App Store guideline 3.1.3(f), `store-rules.ts`); the mail app opens a letter, and
 * a document or a live block is a page the app shows as it was made.
 */
const KEPT: Exception[] = [
  {
    file: "src/lib/open-link.ts",
    snippet: "openURL: (url) => Linking.openURL(url),",
    rule: "Linking.openURL",
    why: "the one helper every link tap goes through",
  },
  {
    file: "src/lib/open-link.ts",
    snippet: "openBrowser: (url) => openBrowserAsync(url),",
    rule: "openBrowserAsync",
    why: "the same helper, for a page that has no app of its own",
  },
  {
    file: "src/features/ai/parts.tsx",
    snippet: "export function openOwnPage(href: string) {",
    rule: "openOwnPage",
    why: "the one opener of this server's own page, kept in the in-app browser",
  },
  {
    file: "src/features/ai/parts.tsx",
    snippet: "setTimeout(() => void openBrowserAsync(href).catch(() => undefined), 0);",
    rule: "openBrowserAsync",
    why: "a page of our own website the system would hand back to the app, in a loop",
  },
  {
    file: "src/features/links/open-web.ts",
    snippet: "export function openWebPath(path: string) {",
    rule: "openWebPath",
    why: "the one opener of a server path: the app's screen first, the in-app browser only for what it has none of",
  },
  {
    file: "src/features/links/open-web.ts",
    snippet: "else openOwnPage(url);",
    rule: "openOwnPage",
    why: "the same, for the pages the app has no screen for (docs, the operator's)",
  },
  {
    file: "src/providers/push.tsx",
    snippet: 'setTimeout(() => (web ? openWebPath(web) : router.push(href ?? "/activity")), 0);',
    rule: "openWebPath",
    why: "a push's page: the app's screen first, the website for an external billing hold off iOS or an operator's request",
  },
  {
    file: "src/features/activity/ActivityScreen.tsx",
    snippet: "else if (web) openWebPath(web);",
    rule: "openWebPath",
    why: "the same, from a notification with no app screen (its own web address stays behind `webPathOpensHere`)",
  },
  {
    file: "src/features/island/NoticeIsland.tsx",
    snippet: "else if (web) openWebPath(web);",
    rule: "openWebPath",
    why: "the same, from the island's notice",
  },
  {
    file: "src/features/ai/OfferCard.tsx",
    snippet: "onAction={() => (here ? router.push(here as never) : web ? openWebPath(web) : undefined)}",
    rule: "openWebPath",
    why: 'the right hand\'s "Abrir" card: its app screen, and the website only for billing, the one page with no screen',
  },
  {
    file: "app/(app)/link.tsx",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the source's own line, matched as text
    snippet: 'if (foreign !== "/") openOwnPage(`${serverUrl()}${foreign}`);',
    rule: "openOwnPage",
    why: "a universal link to a workspace this account isn't in: the website alone can show it",
  },
  {
    file: "app/+native-intent.tsx",
    snippet: "openOwnPage(path);",
    rule: "openOwnPage",
    why: "a link the app was opened with that names a page it has no screen for (an OAuth return, a website-only action)",
  },
  {
    file: "src/features/auth/AuthFlow.tsx",
    snippet: "onPress={() => void Linking.openURL(mail.url)}",
    rule: "Linking.openURL",
    why: "the mail app, while signing in",
  },
  {
    file: "src/features/auth/AuthFlow.tsx",
    snippet: "onPress={() => void openBrowserAsync(url).catch(() => Linking.openURL(url))}",
    rule: "openBrowserAsync",
    why: "the sign-up's terms, read in a sheet before there is any session",
  },
  {
    file: "src/features/auth/AuthFlow.tsx",
    snippet: "onPress={() => void openBrowserAsync(url).catch(() => Linking.openURL(url))}",
    rule: "Linking.openURL",
    why: "the same line's fallback, for a phone with no in-app browser",
  },
  {
    file: "src/features/auth/EmailSteps.tsx",
    snippet: "onPress={() => void Linking.openURL(mailApp.url)}",
    rule: "Linking.openURL",
    why: "the mail app, for the confirmation letter",
  },
  {
    file: "src/features/auth/LinkSteps.tsx",
    snippet: "onPress={() => void Linking.openURL(mail.url)}",
    rule: "Linking.openURL",
    why: "the mail app, for the sign-in letter",
  },
  {
    file: "src/features/connectors/GitHubApp.tsx",
    snippet: "const result = await WebBrowser.openAuthSessionAsync(url, APP_RETURN_URL);",
    rule: "openAuthSessionAsync",
    why: "GitHub's own installation consent page, handed back by its return address",
  },
  {
    file: "src/features/connectors/GitHubApp.tsx",
    snippet: "const result = await WebBrowser.openAuthSessionAsync(startUrl, APP_RETURN_URL);",
    rule: "openAuthSessionAsync",
    why: "GitHub's own app manifest creation page for a self-hosted server's owner, handed back by its return address",
  },
  {
    file: "src/lib/auth.ts",
    snippet: "const opened = await WebBrowser.openAuthSessionAsync(start, back);",
    rule: "openAuthSessionAsync",
    why: "Google's sign-in through TALOS's relay, handed back to the app with a one-time code",
  },
  {
    file: "src/features/connectors/ConnectSheet.tsx",
    snippet: "const result = await WebBrowser.openAuthSessionAsync(authorizeUrl, APP_RETURN_URL);",
    rule: "openAuthSessionAsync",
    why: "the same, for the provider chosen in the connect sheet",
  },
  {
    file: "src/features/files/DocumentViewer.tsx",
    snippet: "<WebView",
    rule: "WebView",
    why: "a document the app reads as it was sent, with its own headers",
  },
  {
    file: "src/features/blocks/LiveBlock.tsx",
    snippet: "<WebView",
    rule: "WebView",
    why: "a live block: a page the agent made, drawn in the kit's own frame",
  },
  {
    file: "src/features/computer/ScreenPage.tsx",
    snippet: "<WebView",
    rule: "WebView",
    why: "the agent's screen, a noVNC page that only draws",
  },
  {
    file: "src/features/auth/HumanCheck.tsx",
    snippet: "<WebView",
    rule: "WebView",
    why: "the bot check the server answers, a third party's widget",
  },
  {
    file: "src/features/review/DesignPiece.tsx",
    snippet: "<WebView",
    rule: "WebView",
    why: "a design piece of the review, a page drawn from its model",
  },
];

/** A file's code without its comments; a `//` in a string or a URL stays, and so does `https://`. */
const code = (path: string) => withoutComments(readFileSync(path, "utf8"));

/** Every source file of the app, from its root. */
const files = ROOTS.flatMap((root) =>
  sourceFiles(root).map((path) => ({ path, file: relative(APP, path).split("\\").join("/") })),
);

const keptFor = (file: string, rule: Rule) => KEPT.filter((k) => k.file === file && k.rule === rule);

test("no screen leaves the app for its own server: every row pushes a native screen", () => {
  const strays: string[] = [];
  for (const { path, file } of files) {
    const source = code(path);
    source.split("\n").forEach((line, i) => {
      for (const { id: rule, pattern } of RULES) {
        if (!pattern.test(line)) continue;
        const kept = keptFor(file, rule).some((k) => line.includes(k.snippet));
        if (!kept) strays.push(`${file}:${i + 1} [${rule}] ${line.trim()}`);
      }
    });
  }
  expect(strays).toEqual([]);
});

test("no agent page opens on the website: there is no such call anywhere", () => {
  const found: string[] = [];
  for (const { path, file } of files) {
    const source = code(path);
    source.split("\n").forEach((line, i) => {
      if (/\b(?:openSitePath|useOpenAgentSite|agentSitePath|newAgentSitePath)\s*\(/.test(line))
        found.push(`${file}:${i + 1} ${line.trim()}`);
      if (/\b(?:webSettingsUrl|appsSettingsUrl)\s*\(/.test(line)) found.push(`${file}:${i + 1} ${line.trim()}`);
    });
    for (const pattern of [
      /\bopenLink(?:Async)?\s*\([\s\S]{0,200}?\bserverUrl\s*\(/g,
      /\b(?:openBrowserAsync|Linking\.openURL)\s*\([\s\S]{0,200}?\bserverUrl\s*\(/g,
    ]) {
      for (const match of source.matchAll(pattern)) {
        const line = source.slice(0, match.index ?? 0).split("\n").length;
        found.push(`${file}:${line} ${match[0].replace(/\s+/g, " ").trim()}`);
      }
    }
  }
  expect(found).toEqual([]);
});

test("every WebView of the app is one of the five pages it must draw, and a settings page is none", () => {
  const allowed = KEPT.filter((k) => k.rule === "WebView").map((k) => k.file);
  const used: string[] = [];
  for (const { path, file } of files)
    for (const line of code(path).split("\n")) if (/<WebView\b/.test(line) && !used.includes(file)) used.push(file);
  expect(used.sort()).toEqual([...allowed].sort());
  // Nothing that draws the website's own settings as a page.
  expect(used.some((f) => /settings|Settings|app\//.test(f))).toBe(false);
});

test("every exception is real: its file exists and still says its line", () => {
  const stale = KEPT.filter((k) => {
    const path = join(APP, k.file);
    const rule = RULES.find((r) => r.id === k.rule);
    if (!rule) return true;
    let source: string;
    try {
      source = code(path);
    } catch {
      return true;
    }
    return !source.split("\n").some((line) => line.includes(k.snippet) && rule.pattern.test(line));
  });
  expect(stale.map((k) => `${k.file} [${k.rule}] ${k.snippet}`)).toEqual([]);
});

test("every page the right hand can open has the app's own screen, but the plan's page", () => {
  const missing = Object.entries(APP_PAGES)
    .filter(([id]) => id !== "billing")
    .filter(([, page]) => page.phone === null)
    .map(([id]) => id);
  expect(missing).toEqual([]);
  // The plan's page has none: it is paid on the website, never inside the app (store-rules.ts).
  expect(APP_PAGES.billing.phone).toBeNull();
  // And each route the phone says it has is a path of this app.
  for (const [id, page] of Object.entries(APP_PAGES))
    if (page.phone !== null) expect([id, page.phone.startsWith("/")]).toEqual([id, true]);
});
