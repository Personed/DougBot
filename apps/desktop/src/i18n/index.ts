import { resources as shared } from "@talos/i18n";
import { isAppLocale } from "@talos/i18n/locale";
import { fillPluralGaps } from "@talos/i18n/plurals";
import i18next, { type i18n as I18n } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Platform } from "../control/platform";
import { DESKTOP_STRINGS, desktopStrings, deviceName } from "./desktop-strings";
import {
  type AppLocale,
  DEFAULT_LOCALE,
  detectedLocale,
  i18nOptions,
  LOCALE_PREF,
  loadDesktopI18n,
  locales,
  pickLocale,
  switchDesktopLocale,
  systemLocale,
} from "./runtime";

export type { AppLocale };
export {
  DEFAULT_LOCALE,
  DESKTOP_STRINGS,
  desktopStrings,
  detectedLocale,
  deviceName,
  LOCALE_PREF,
  loadDesktopI18n,
  locales,
  pickLocale,
  switchDesktopLocale,
  systemLocale,
};

/**
 * The shared resources (locale → namespace → strings) with the app's own strings under `desktop`
 * in every namespace, so `t("desktop.tray.now")` works next to the shared keys.
 */
export function withDesktopKeys(resources: Record<string, Record<string, object>>) {
  const out: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const [locale, namespaces] of Object.entries(resources)) {
    const desktop = isAppLocale(locale) ? fillPluralGaps(locale, DESKTOP_STRINGS[locale]) : {};
    const merged: Record<string, Record<string, unknown>> = {};
    for (const [ns, strings] of Object.entries(namespaces)) merged[ns] = { ...(strings as object), desktop };
    out[locale] = merged;
  }
  return out;
}

/** An instance with every language loaded at once (tests). */
export function createDesktopI18n(lng: AppLocale = systemLocale(), platform: Platform = "mac"): I18n {
  const instance = i18next.createInstance();
  void instance
    .use(initReactI18next)
    .init({ ...i18nOptions(lng, platform, deviceName(lng, platform)), resources: withDesktopKeys(shared) });
  return instance;
}
