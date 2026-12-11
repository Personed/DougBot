import { brandTree } from "./brand";
import type { AppLocale } from "./locale";
import { fillPluralGaps, type LocaleStrings } from "./plurals";

/** TALOS: each language leaves under this instance's name (`brandTree`), as `STRINGS` does. */
const json = (code: AppLocale, load: () => Promise<{ default: LocaleStrings }>) => () =>
  load().then((m) => brandTree(fillPluralGaps(code, m.default)));

/** Each language as its own download: an app loads only the one in use (and English, the fallback). */
export const loadStrings: Record<AppLocale, () => Promise<LocaleStrings>> = {
  en: () => import("./en").then((m) => brandTree(m.en)),
  "pt-BR": () => import("./pt-BR").then((m) => brandTree(fillPluralGaps("pt-BR", m.ptBR))),
  es: json("es", () => import("./locales/es.json")),
  fr: json("fr", () => import("./locales/fr.json")),
  de: json("de", () => import("./locales/de.json")),
  it: json("it", () => import("./locales/it.json")),
  nl: json("nl", () => import("./locales/nl.json")),
  ja: json("ja", () => import("./locales/ja.json")),
  ko: json("ko", () => import("./locales/ko.json")),
  "zh-Hans": json("zh-Hans", () => import("./locales/zh-Hans.json")),
  id: json("id", () => import("./locales/id.json")),
  tr: json("tr", () => import("./locales/tr.json")),
  pl: json("pl", () => import("./locales/pl.json")),
  ru: json("ru", () => import("./locales/ru.json")),
};

/** Default references of `loadStrings` so callers can tell when a test replaces `loadStrings[code]`. */
export const defaultLoadStrings: Record<AppLocale, () => Promise<LocaleStrings>> = { ...loadStrings };

/** Initial-paint namespace subset for first boot, keeping full locale strings lazy until needed or idle. */
export const loadBootStrings: Partial<Record<AppLocale, () => Promise<LocaleStrings>>> = {
  en: () => import("./en-boot").then((m) => brandTree(m.enBoot)),
  "pt-BR": () => import("./pt-BR-boot").then((m) => brandTree(fillPluralGaps("pt-BR", m.ptBRBoot))),
};

/** Remaining non-boot namespaces merged into i18next after first paint or upon navigation. */
export const loadRestStrings: Partial<Record<AppLocale, () => Promise<LocaleStrings>>> = {
  en: () => import("./en-rest").then((m) => brandTree(m.enRest)),
  "pt-BR": () => import("./pt-BR-rest").then((m) => brandTree(fillPluralGaps("pt-BR", m.ptBRRest))),
};
