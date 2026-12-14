/**
 * Server-side translations. Unlike `./index` (which holds every language for tests and tools),
 * each compressed locale is opened only when the server first writes in it: keeping every app
 * translation resident costs over a hundred MB in the server process.
 */
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { brandTree } from "./brand";
import type { AppLocale } from "./locale";
import type { LocaleStrings } from "./plurals";
import { SERVER_LOCALE_BUNDLES } from "./server-bundles.gen";

const loaded = new Map<AppLocale, LocaleStrings>();

function localeStrings(code: AppLocale): LocaleStrings {
  const cached = loaded.get(code);
  if (cached) return cached;
  const bundle = SERVER_LOCALE_BUNDLES[code] ?? SERVER_LOCALE_BUNDLES.en;
  if (!bundle) throw new Error("English server translations are missing");
  const strings = JSON.parse(brotliDecompressSync(readFileSync(bundle)).toString()) as LocaleStrings;
  const branded = brandTree(strings) as LocaleStrings;
  loaded.set(code, branded);
  return branded;
}

const leafAt = (tree: LocaleStrings, key: string): unknown =>
  key
    .split(".")
    .reduce<unknown>((node, k) => (node && typeof node === "object" ? (node as LocaleStrings)[k] : undefined), tree);

/**
 * A string the server writes itself in `code`, English where that language has none,
 * with `{{name}}` filled from `vars`. With `vars.count`, its plural form comes first.
 */
export function serverText(code: AppLocale, key: string, vars: Record<string, string> = {}): string {
  const forms =
    vars.count === undefined ? [] : [`${key}_${new Intl.PluralRules(code).select(Number(vars.count))}`, `${key}_other`];
  const localized = localeStrings(code);
  for (const k of [...forms, key]) {
    const raw = leafAt(localized, k) ?? leafAt(localeStrings("en"), k);
    if (typeof raw === "string") return raw.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, name: string) => vars[name] ?? m);
  }
  return key;
}
