import { loadStrings } from "@talos/i18n/load";
import { LOCALE_CODES, readyLocales } from "@talos/i18n/locale";
import { fillPluralGaps } from "@talos/i18n/plurals";
import i18next, { type i18n as I18n, type InitOptions } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Platform } from "../control/platform";
import {
  type AppLocale,
  DEFAULT_LOCALE,
  DESKTOP_STRINGS,
  desktopStrings,
  detectedLocale,
  deviceName,
  LOCALE_PREF,
  pickLocale,
  systemLocale,
} from "./desktop-strings";

export type { AppLocale };
export {
  DEFAULT_LOCALE,
  DESKTOP_STRINGS,
  desktopStrings,
  detectedLocale,
  deviceName,
  LOCALE_PREF,
  pickLocale,
  systemLocale,
};

/** The languages people can pick, each by its own name. */
export const locales = readyLocales().map((l) => ({ code: l.code, label: l.native }));

/** `{{device}}` is filled in for every string, so callers never pass it. */
export const i18nOptions = (lng: AppLocale, platform: Platform): InitOptions => ({
  lng,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: LOCALE_CODES,
  load: "currentOnly",
  interpolation: { escapeValue: false, defaultVariables: { device: deviceName(lng, platform) } },
  initAsync: false,
  returnNull: false,
});

/** One language's shared strings, downloaded, with the desktop's own under `desktop`. */
const bundleFor = (lng: AppLocale) =>
  loadStrings[lng]().then((strings) => ({ ...strings, desktop: fillPluralGaps(lng, DESKTOP_STRINGS[lng]) }));

/** The app's instance with only `lng` and English (every key's fallback) loaded; English if `lng` can't load. */
export async function loadDesktopI18n(lng: AppLocale, platform: Platform): Promise<I18n> {
  const [en, own] = await Promise.all([
    bundleFor(DEFAULT_LOCALE),
    lng === DEFAULT_LOCALE ? null : bundleFor(lng).catch(() => null),
  ]);
  const use = own ? lng : DEFAULT_LOCALE;
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({
    ...i18nOptions(use, platform),
    resources: { [DEFAULT_LOCALE]: { translation: en }, ...(own ? { [lng]: { translation: own } } : {}) },
  });
  return instance;
}

/** The language picked last (a slower download of an earlier pick must not win). */
let wanted: AppLocale | null = null;

/** Shows `instance` in `lng`, with `{{device}}` in that language's words. */
export function switchDesktopLocale(instance: I18n, lng: AppLocale, platform: Platform) {
  wanted = lng;
  const apply = () => {
    if (wanted !== lng) return;
    const interpolation = instance.options.interpolation;
    if (interpolation) interpolation.defaultVariables = { device: deviceName(lng, platform) };
    void instance.changeLanguage(lng);
    document.documentElement.lang = lng;
  };
  if (instance.hasResourceBundle(lng, "translation")) apply();
  else
    bundleFor(lng)
      .then((strings) => {
        instance.addResourceBundle(lng, "translation", strings);
        apply();
      })
      .catch(() => {});
}
