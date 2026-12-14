/**
 * The language the setup speaks, Brazilian Portuguese or English, and its words (docs/adr/doug-0044-talos-official-repo.md,
 * addendum 2026-12-04). One setup runs in one language, chosen once at its start (`setLang`); until then the library
 * speaks English. install.sh chooses the same way: a test holds the two alike.
 */
import { en, type Text } from "./text/en";
import { pt } from "./text/pt";

export const LANGS = ["pt", "en"] as const;
export type Lang = (typeof LANGS)[number];
export const TEXTS: Record<Lang, Text> = { pt, en };

type Env = Record<string, string | undefined>;

/** "pt", "pt-BR" or "pt_BR" is Portuguese, "en" or "en-US" English; null for anything else. */
export function parseLang(value: string): Lang | null {
  const match = /^(pt|en)(?:[-_][a-z]{2})?$/i.exec(value.trim());
  return match ? (match[1]?.toLowerCase() as Lang) : null;
}

/**
 * What this computer's locale asks for, read as POSIX does (LC_ALL, then LC_MESSAGES, then LANG): Portuguese for a
 * Portuguese one and for one that names no language (unset, C, POSIX: a new server often has no other), since the
 * people who install TALOS from talos.app are in Brazil; English for any other language.
 */
export function localeLang(env: Env): Lang {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  return /^$|^(C|POSIX)(\..*)?$/.test(locale) || /^pt/i.test(locale) ? "pt" : "en";
}

/** The language asked for by name: `--lang` (the last one given), else TALOS_SETUP_LANG, else TALOS_LANG. */
export function askedLang(argv: string[], env: Env): string | undefined {
  let flag: string | undefined;
  argv.forEach((arg, i) => {
    if (arg === "--lang") flag = argv[i + 1];
    else if (arg.startsWith("--lang=")) flag = arg.slice("--lang=".length);
  });
  return (
    flag?.trim() ||
    env.TALOS_SETUP_LANG?.trim() ||
    env.AGENTES_SETUP_LANG?.trim() ||
    env.TALOS_LANG?.trim() ||
    undefined
  );
}

/** The run's language: the one asked for, else the locale's (also where what was asked is no language it speaks). */
export const detectLang = (argv: string[], env: Env): Lang => parseLang(askedLang(argv, env) ?? "") ?? localeLang(env);

let current: Lang = "en";
export const setLang = (lang: Lang) => {
  current = lang;
};
export const currentLang = () => current;
/** The words of the run's language. */
export const t = (): Text => TEXTS[current];
