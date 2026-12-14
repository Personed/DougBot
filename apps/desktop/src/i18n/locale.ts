import { type AppLocale, appLocale, DEFAULT_LOCALE, isAppLocale } from "@talos/i18n/locale";

export type { AppLocale };
export { DEFAULT_LOCALE };

/** This computer's choice in Preferences (`agentes.desktop.locale`, shared by every window): a code or "auto". */
export const LOCALE_PREF = "locale";

/** The system's languages (most preferred first) mapped to ours: "pt-PT" → pt-BR, "en-GB" → en, else English. */
export function pickLocale(tags: readonly (string | null | undefined)[]): AppLocale {
  return appLocale(tags) ?? DEFAULT_LOCALE;
}

export function detectedLocale(): AppLocale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  return pickLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

/** The language picked in Preferences, else the system's. */
export function systemLocale(): AppLocale {
  try {
    const raw = localStorage.getItem(`agentes.desktop.${LOCALE_PREF}`);
    const choice = raw ? JSON.parse(raw) : null;
    if (isAppLocale(choice)) return choice;
  } catch {
    // No storage: the system's language.
  }
  return detectedLocale();
}
