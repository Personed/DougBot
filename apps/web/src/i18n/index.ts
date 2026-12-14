import { type LocaleState, useLocaleSync } from "@talos/client/lib/locale-sync";
import { resources } from "@talos/i18n";
import { BRAND_NAME, brandName, brandTree } from "@talos/i18n/brand";
import { defaultLoadStrings, loadBootStrings, loadRestStrings, loadStrings } from "@talos/i18n/load";
import {
  type AppLocale,
  appLocale,
  DEFAULT_LOCALE,
  isAppLocale,
  LOCALE_CODES,
  localeInfo,
  readyLocales,
} from "@talos/i18n/locale";
import i18n, { type i18n as I18n, type InitOptions } from "i18next";
import { useEffect, useState } from "react";
import { initReactI18next, useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { observeDocumentTitle } from "@/lib/title-observer";

export type LocaleCode = AppLocale;
export { DEFAULT_LOCALE };

/** The languages people can pick, each by its own name (never translated). */
export const locales = readyLocales().map((l) => ({ code: l.code, label: l.native }));

/**
 * `<Trans>` props for values people typed (a name): interpolated escaped, then shown as the same text. The app's
 * `escapeValue: false` leaves escaping to React, but `<Trans>` parses the interpolated string first, so a typed
 * `<strong>` would become an element.
 */
export const TYPED_VALUES = {
  tOptions: { context: undefined, interpolation: { escapeValue: true } },
  shouldUnescape: true,
};

/** This browser's language choice: a code, or "auto" (the browser's own). */
const STORAGE_KEY = "agentes.locale";
/** "1" while a choice made signed out waits for the next sign-in to reach the server. */
const PENDING_KEY = "agentes.locale.pending";
/** The landing's language switch (TALOS), shared with the app's host. */
const LANDING_COOKIE = "agentes_locale";

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export function readLocaleState(): LocaleState {
  const v = read(STORAGE_KEY);
  return { stored: v === "auto" || isAppLocale(v) ? v : null, pending: read(PENDING_KEY) === "1" };
}

export function rememberLocale(store: AppLocale | "auto", pending: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, store);
    if (pending) localStorage.setItem(PENDING_KEY, "1");
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // Not persisted; still applies to this tab.
  }
}

/** The browser's own language among those people can pick ("pt-PT" → pt-BR, "en-GB" → en), else English. */
export const detectedLocale = (languages: readonly string[] = browserLanguages()): AppLocale =>
  appLocale(languages) ?? DEFAULT_LOCALE;

const cookieValue = (cookie: string, name: string) =>
  cookie
    .split(";")
    .map((c) => c.trim().split("="))
    .find(([k]) => k === name)?.[1];

/**
 * The language to start in: this browser's choice, else the one picked on the landing (its cookie), else the
 * browser's own, else English.
 */
export function savedLocale(
  languages: readonly string[] = browserLanguages(),
  cookie: string = typeof document === "undefined" ? "" : document.cookie,
): LocaleCode {
  const { stored } = readLocaleState();
  if (stored && stored !== "auto") return stored;
  if (stored === "auto") return detectedLocale(languages);
  return appLocale([cookieValue(cookie, LANDING_COOKIE)]) ?? detectedLocale(languages);
}

const retryOnce = <T>(load: () => Promise<T>) => load().catch(() => load());

const fullLocales = new WeakMap<I18n, Set<LocaleCode>>();
const loadingRest = new WeakMap<I18n, Map<LocaleCode, Promise<void>>>();
const sawMissing = new WeakSet<I18n>();

function markFull(instance: I18n, code: LocaleCode) {
  let set = fullLocales.get(instance);
  if (!set) {
    set = new Set();
    fullLocales.set(instance, set);
  }
  set.add(code);
}

/** Merges the deferred rest-of-app locale namespaces once downloaded, emitting a redraw only if a key missed. */
export function ensureFullLocale(instance: I18n, code: LocaleCode): Promise<void> {
  const loadRest = loadRestStrings[code];
  if (!loadRest || fullLocales.get(instance)?.has(code)) return Promise.resolve();
  let pending = loadingRest.get(instance);
  if (!pending) {
    pending = new Map();
    loadingRest.set(instance, pending);
  }
  const existing = pending.get(code);
  if (existing) return existing;
  const task = retryOnce(loadRest)
    .then((rest) => {
      const branded = brandName() === BRAND_NAME ? rest : brandTree(rest);
      instance.addResourceBundle(code, "translation", branded, true, false);
      markFull(instance, code);
      if (sawMissing.has(instance) && instance.language === code) {
        sawMissing.delete(instance);
        instance.emit("languageChanged", instance.language);
      }
    })
    .catch(() => {})
    .finally(() => {
      pending.delete(code);
    });
  pending.set(code, task);
  return task;
}

/** Downloads `code` into the instance without switching to it (a page shown in another language). */
export function loadLocale(code: LocaleCode, instance: I18n = i18n): Promise<void> {
  if (instance.hasResourceBundle(code, "translation")) {
    return ensureFullLocale(instance, code);
  }
  return retryOnce(loadStrings[code]).then((strings) => {
    instance.addResourceBundle(code, "translation", strings);
    markFull(instance, code);
  });
}

/** `t` in `lang` for a page shown in another language than the app's: the app's until `lang` has downloaded. */
export function usePageT(lang: LocaleCode) {
  const { i18n: instance } = useTranslation();
  const [loaded, setLoaded] = useState<LocaleCode | null>(null);
  useEffect(() => {
    loadLocale(lang, instance)
      .then(() => setLoaded(lang))
      .catch(() => {});
  }, [lang, instance]);
  return instance.getFixedT(loaded === lang ? lang : instance.language);
}

/** The language picked last (a slower download of an earlier pick must not win). */
let wanted: LocaleCode | null = null;

/** Shows the app in `code` once it has downloaded (if it can't, the language stays as it was). */
export function setLocale(code: LocaleCode, instance: I18n = i18n) {
  wanted = code;
  const apply = () => {
    if (wanted !== code) return;
    void instance.changeLanguage(code);
    if (typeof document !== "undefined") document.documentElement.lang = code;
  };
  if (instance.hasResourceBundle(code, "translation")) apply();
  else
    loadLocale(code, instance)
      .then(apply)
      .catch(() => {});
}

/** The person's pick in a language picker, kept on this browser (to send at the next sign-in when signed out). */
export function chooseLocale(choice: AppLocale | "auto", instance: I18n, signedIn: boolean): AppLocale {
  const code = choice === "auto" ? detectedLocale() : choice;
  rememberLocale(choice, !signedIn);
  setLocale(code, instance);
  return code;
}

/** What the server should keep for a pick in Settings: the language, or the browser's own and "auto". */
export const localePatch = (choice: AppLocale | "auto") =>
  choice === "auto" ? { locale: detectedLocale(), auto: true } : { locale: choice, auto: false };

/** The signed-in person's language on this browser and on the server, matched once their `/me` arrives (ADR 0122). */
export function useServerLocale(user: { id: string; locale?: string | null; localeAuto?: boolean } | undefined) {
  const { i18n: instance } = useTranslation();
  const api = useApi();
  useLocaleSync({
    user,
    read: readLocaleState,
    detected: () => detectedLocale(),
    apply: (code, store) => {
      rememberLocale(store, false);
      if (code !== instance.language) setLocale(code, instance);
    },
    send: (patch) => api.account.updateMe(patch),
  });
}

const options = (lng: LocaleCode): InitOptions => ({
  lng,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: LOCALE_CODES,
  load: "currentOnly",
  // `device`: this computer's name in the desktop app's words ("Use this Mac"; lib/desktop.ts sets it there).
  interpolation: { escapeValue: false, defaultVariables: { device: "Mac" } },
  initAsync: false,
  returnNull: false,
});

/**
 * The app's instance with only `lng` downloaded (index.html preloads it): a ready language holds every key (ADR 0122),
 * so English, every key's fallback, comes only with one that isn't ready.
 */
export async function loadI18n(lng: LocaleCode): Promise<I18n> {
  const codes = [...new Set<LocaleCode>(localeInfo(lng).ready ? [lng] : [lng, DEFAULT_LOCALE])];
  let bootOnly = false;
  const strings = await Promise.all(
    codes.map((code) => {
      const boot = loadStrings[code] === defaultLoadStrings[code] ? loadBootStrings[code] : undefined;
      if (boot) {
        bootOnly = true;
        return retryOnce(boot);
      }
      return retryOnce(loadStrings[code]);
    }),
  );
  const instance = i18n.createInstance();
  for (const code of codes) {
    if (loadStrings[code] !== defaultLoadStrings[code] || !loadBootStrings[code]) markFull(instance, code);
  }
  void instance.use(initReactI18next).init({
    ...options(lng),
    ...(bootOnly
      ? {
          saveMissing: true,
          missingKeyHandler: (_lngs: readonly string[], _ns: string, _key: string, fallbackValue: string) => {
            if (fallbackValue === "") return;
            const cur = instance.language as LocaleCode;
            if (loadRestStrings[cur] && !fullLocales.get(instance)?.has(cur)) {
              sawMissing.add(instance);
              void ensureFullLocale(instance, cur);
            }
          },
        }
      : {}),
    resources: Object.fromEntries(codes.map((code, i) => [code, { translation: strings[i] ?? {} }])),
  });
  return instance;
}

/** The name each instance's bundles were branded to, so a second call with the same one does nothing. */
const brandedTo = new WeakMap<I18n, string>();

/**
 * Every language already in the instance, renamed under the product's name as it is now (ADR doug-0032). The strings
 * are branded when they load (`loadStrings`), which is before the boot knows whether this server has a client: a
 * client's name has to reach the bundles that are already there too, or every string drawn before the next language
 * change would still say the build's. `brandTree` reads the same text twice the same, so a language loaded after the
 * name already carries it and this pass leaves it as it is.
 *
 * The bundle is replaced by a copy, never branded in place: the trees `loadStrings` builds share their unchanged
 * branches with the language files, which every instance of the app in this process reads (`resources`, another
 * instance in a test), and a name written into them would outlive this one. The store's own top level is replaced too,
 * since `createI18n` initializes an instance over `resources` itself.
 */
export function rebrandLoaded(instance: I18n) {
  const name = brandName();
  // A server with no client: the bundles came out of `loadStrings` with the build's name, so there is nothing to do.
  if (name === BRAND_NAME && !brandedTo.has(instance)) return;
  if (brandedTo.get(instance) === name) return;
  brandedTo.set(instance, name);
  let changed = false;
  const data = { ...instance.store.data };
  for (const code of Object.keys(data)) {
    const bundle = data[code]?.translation;
    if (!bundle) continue;
    // `brandTree` never writes into the tree it reads and hands back the same reference when nothing changes.
    const branded = brandTree(bundle);
    if (branded === bundle) continue;
    data[code] = { ...data[code], translation: branded };
    changed = true;
  }
  if (!changed) return;
  instance.store.data = data;
  // The screens on glass read their strings when they drew and listen for the language, not for the bundle (the hooks
  // bind `languageChanged`): the name's arrival is announced as one, so they draw again under it — and the tab's title
  // already written follows, since `translateTabTitle` listens to the same.
  instance.emit("languageChanged", instance.language);
}

/**
 * The tab's default title in the app's language (index.html's is English). A page with its own title puts back the
 * one it found when it goes, which may be an earlier language's default: that one is swapped for today's wherever it
 * shows, so a page's own title stays, and so does the unread count in front of the default.
 *
 * `title: false` leaves the tab's own title alone: a boot that hasn't learnt whether this server has a client (its
 * `GET /api/instance` in time, ADR doug-0032) writes nothing rather than the build's name over a page's, which a
 * client's server would have to correct anyway. A language change writes it from then on.
 */
export function translateTabTitle(instance: I18n, { title = true }: { title?: boolean } = {}) {
  const earlier = new Set<string>();
  let shown = instance.t("app.tabTitle");
  // A boot that wrote no title starts writing one from its first language change: the reader has the app's own by then.
  let writing = title;
  if (title) document.title = shown;
  const swap = () => {
    for (const was of earlier) if (document.title.includes(was)) document.title = document.title.replace(was, shown);
  };
  instance.on("languageChanged", () => {
    earlier.add(shown);
    shown = instance.t("app.tabTitle");
    earlier.delete(shown);
    writing = true;
    swap();
  });
  observeDocumentTitle(() => {
    if (writing) swap();
  });
}

/** An instance with every language loaded at once (tests). */
export function createI18n(lng: LocaleCode = DEFAULT_LOCALE): I18n {
  const instance = i18n.createInstance();
  void instance.use(initReactI18next).init({ ...options(lng), resources });
  return instance;
}
