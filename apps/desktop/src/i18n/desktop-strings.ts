import { brandTree } from "@talos/i18n/brand";
import type { LocaleStrings } from "@talos/i18n/plurals";
import { deepMerge } from "@talos/i18n/tree";
import type { Platform } from "../control/platform";
import { type DesktopTranslations, desktopEn } from "./keys.en";
import { desktopPtBR } from "./keys.pt-BR";
import { type AppLocale, DEFAULT_LOCALE, detectedLocale, LOCALE_PREF, pickLocale, systemLocale } from "./locale";
import de from "./locales/de.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import id from "./locales/id.json";
import it from "./locales/it.json";
import ja from "./locales/ja.json";
import ko from "./locales/ko.json";
import nl from "./locales/nl.json";
import pl from "./locales/pl.json";
import ru from "./locales/ru.json";
import tr from "./locales/tr.json";
import zhHans from "./locales/zh-Hans.json";

export type { AppLocale };
export { DEFAULT_LOCALE, detectedLocale, LOCALE_PREF, pickLocale, systemLocale };

// ponytail: the desktop's own strings (about 25 KB a language) are all in the bundle, for the cover page to read
// synchronously; the shared ones (about 500 KB a language) load one language at a time (`loadDesktopI18n`).
// TALOS: the app's own strings leave under this instance's name too (`brandTree`), as the shared ones do.
export const DESKTOP_STRINGS: Record<AppLocale, LocaleStrings> = brandTree({
  en: desktopEn,
  "pt-BR": desktopPtBR,
  es,
  fr,
  de,
  it,
  nl,
  ja,
  ko,
  "zh-Hans": zhHans,
  id,
  tr,
  pl,
  ru,
});

/** A language's desktop strings with English under every key it lacks (the cover page reads them without i18next). */
export const desktopStrings = (lng: AppLocale): DesktopTranslations =>
  deepMerge(DESKTOP_STRINGS.en as DesktopTranslations, DESKTOP_STRINGS[lng]);

/** This computer's name in `lng` ("Mac", "PC", "computador"). */
export const deviceName = (lng: AppLocale, platform: Platform) => desktopStrings(lng).device[platform];
