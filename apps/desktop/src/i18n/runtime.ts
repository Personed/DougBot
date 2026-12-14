import { loadStrings } from "@talos/i18n/load";
import { LOCALE_CODES, readyLocales } from "@talos/i18n/locale";
import { fillPluralGaps, type LocaleStrings } from "@talos/i18n/plurals";
import i18next, { type i18n as I18n, type InitOptions } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Platform } from "../control/platform";
import { deviceNameFromStrings, FALLBACK_DEVICE, loadDesktopStrings } from "./desktop-strings-lazy";
import { type AppLocale, DEFAULT_LOCALE, detectedLocale, LOCALE_PREF, pickLocale, systemLocale } from "./locale";

export type { AppLocale };
export { DEFAULT_LOCALE, detectedLocale, LOCALE_PREF, pickLocale, systemLocale };

/** The languages people can pick, each by its own name. */
export const locales = readyLocales().map((l) => ({ code: l.code, label: l.native }));

/** `{{device}}` is filled in for every string, so callers never pass it. */
export const i18nOptions = (lng: AppLocale, platform: Platform, device?: string): InitOptions => ({
  lng,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: LOCALE_CODES,
  load: "currentOnly",
  interpolation: { escapeValue: false, defaultVariables: { device: device ?? FALLBACK_DEVICE[platform] } },
  initAsync: false,
  returnNull: false,
});

/** One language's shared strings, downloaded, with the desktop's own under `desktop`. */
const bundleFor = (lng: AppLocale, webStrings: boolean) =>
  Promise.all([webStrings ? loadStrings[lng]() : Promise.resolve({}), loadDesktopStrings(lng)]).then(
    ([strings, desktop]) => ({
      ...strings,
      desktop: fillPluralGaps(lng, desktop),
    }),
  );

/** The app's instance with only `lng` and English (every key's fallback) loaded; English if `lng` can't load. */
export async function loadDesktopI18n(
  lng: AppLocale,
  platform: Platform,
  options?: { webStrings?: boolean },
): Promise<I18n> {
  const webStrings = options?.webStrings ?? true;
  const [en, own] = await Promise.all([
    bundleFor(DEFAULT_LOCALE, webStrings),
    lng === DEFAULT_LOCALE ? null : bundleFor(lng, webStrings).catch(() => null),
  ]);
  const use = own ? lng : DEFAULT_LOCALE;
  const active = own ?? en;
  const device = deviceNameFromStrings(active.desktop, platform);
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({
    ...i18nOptions(use, platform, device),
    resources: { [DEFAULT_LOCALE]: { translation: en }, ...(own ? { [lng]: { translation: own } } : {}) },
  });
  return instance;
}

/** The language picked last (a slower download of an earlier pick must not win). */
let wanted: AppLocale | null = null;

/** Shows `instance` in `lng`, with `{{device}}` in that language's words. */
export function switchDesktopLocale(
  instance: I18n,
  lng: AppLocale,
  platform: Platform,
  options?: { webStrings?: boolean },
) {
  wanted = lng;
  const webStrings = options?.webStrings ?? true;
  const apply = (device: string) => {
    if (wanted !== lng) return;
    const interpolation = instance.options.interpolation;
    if (interpolation) interpolation.defaultVariables = { device };
    void instance.changeLanguage(lng);
    document.documentElement.lang = lng;
  };
  const existing = instance.getResource(lng, "translation", "desktop") as LocaleStrings | undefined;
  if (instance.hasResourceBundle(lng, "translation")) {
    apply(deviceNameFromStrings(existing, platform));
  } else {
    bundleFor(lng, webStrings)
      .then((strings) => {
        instance.addResourceBundle(lng, "translation", strings);
        apply(deviceNameFromStrings(strings.desktop, platform));
      })
      .catch(() => {});
  }
}
