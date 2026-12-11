import {
  EMAIL,
  emailTypoFix,
  isEmail,
  isStrictEmail,
  looksLikePassword,
  nameIsPassword,
  passwordState,
  STRICT_EMAIL,
  webmailOf,
} from "./auth-text";
import { plainLines } from "./markdown";

export {
  EMAIL,
  emailTypoFix,
  isEmail,
  isStrictEmail,
  looksLikePassword,
  nameIsPassword,
  passwordState,
  STRICT_EMAIL,
  webmailOf,
};

/** `Acme Saúde` → `acme-saude` (display only: the backend has no slug yet). */
export const slugify = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** `Íris B.` → `irisb`: an agent @handle (2–32 chars: a-z, 0-9, - or _; see HANDLE_PATTERN in the engine). */
export function handleFrom(name: string) {
  const base = name
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 32);
  return base.length >= 2 ? base : base.padEnd(2, "0");
}

/**
 * Addresses typed or pasted, in order, once each, in lower case, each marked valid or not. Read the way mail apps
 * and spreadsheets copy them: `Ana Silva <ana@x.com>`, `"ana@x.com"`, `mailto:ana@x.com`. Once the text has an
 * address in brackets, the bare words around it are names, not addresses to check; a quoted name
 * (`"Silva, Ana" <…>`) always is.
 */
export function addressesIn(text: string): { email: string; valid: boolean }[] {
  const named = /<[^<>]*@[^<>]*>/.test(text);
  const seen = new Set<string>();
  const out: { email: string; valid: boolean }[] = [];
  for (const piece of text.match(/<[^<>]*>|"[^"]*"|[^\s,;<>"]+/g) ?? []) {
    const email = piece
      .replace(/^[<"'([]+|[>"')\].]+$/g, "")
      .trim()
      .replace(/^mailto:/i, "")
      .toLowerCase();
    const name = !email.includes("@") && (named || piece.startsWith('"'));
    if (!email || name || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, valid: isEmail(email) });
  }
  return out;
}

/** `addressesIn` split into those that look right and those that don't, leaving out the ones in `already`. */
export function emailsFrom(text: string, already: readonly string[] = []): { valid: string[]; invalid: string[] } {
  const known = new Set(already.map((e) => e.toLowerCase()));
  const fresh = addressesIn(text).filter((a) => !known.has(a.email));
  return {
    valid: fresh.filter((a) => a.valid).map((a) => a.email),
    invalid: fresh.filter((a) => !a.valid).map((a) => a.email),
  };
}

/**
 * A JWT's claims, read as UTF-8 without checking its signature: never to trust them, only to tell what a token is
 * about. Undefined when it has none.
 */
export function jwtClaims(token: string): Record<string, unknown> | undefined {
  const payload = (token.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
  try {
    const binary = atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "="));
    const claims: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    return claims !== null && typeof claims === "object" ? (claims as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The address in a JWT's `email` claim (an ID token's): only to name the address a sign-in was refused for. Undefined
 * when there is none.
 */
export function jwtEmail(token: string): string | undefined {
  const email = jwtClaims(token)?.email;
  return typeof email === "string" && isEmail(email) ? email : undefined;
}

/**
 * The names the app's service has had in a compose file: today's, and the one of an install made before the TALOS
 * name (`LEGACY_APP_SERVICE` in the setup).
 */
export const APP_SERVICE_NAMES = ["talos", "agentes"] as const;

/**
 * The command that makes a new-password link on the server itself (ADR 0158), run in the installation's folder: for
 * the owner of a server that sends no email.
 */
export function passwordLinkCommand(email: string, service: string = APP_SERVICE_NAMES[0]) {
  const to = email.trim();
  const word = !to ? "<email>" : /^[\w@%+=:,./-]+$/.test(to) ? to : `'${to.replaceAll("'", `'\\''`)}'`;
  return `docker compose run --rm ${service} password-link ${word}`;
}

/**
 * The command as this server takes it: under the service name it says (`AuthConfig.composeService`), or, where it
 * doesn't say, under each name it has had, for the owner to pick by their compose file.
 */
export const passwordLinkCommands = (email: string, service: string | null | undefined) =>
  (service ? [service] : APP_SERVICE_NAMES).map((name) => passwordLinkCommand(email, name));

/** "40", "40,5", "40.5" → 40.5; anything else → NaN. */
export function parseAmount(value: string) {
  const normalized = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/** The text ended as a sentence: a full stop added unless it already ends with one, "!", "?" or "…". */
export const endSentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** `text` around the last `part` in it (a value put into a sentence): what comes before and after, or null. */
export function around(text: string, part: string): [before: string, after: string] | null {
  const at = part ? text.lastIndexOf(part) : -1;
  return at < 0 ? null : [text.slice(0, at), text.slice(at + part.length)];
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
/** Where `word` first stands as a whole word in `text` ("Max" in "Max está", not in "Maximizando"), or -1. */
export function wordIndex(text: string, word: string): number {
  if (!word) return -1;
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    if (!WORD_CHAR.test(text[at - 1] ?? "") && !WORD_CHAR.test(text[at + word.length] ?? "")) return at;
  }
  return -1;
}

/**
 * `text` cut where each of `names` first stands as a word (`wordIndex`), in order of where they stand: the plain
 * pieces as strings, each name found as its index in `names` (where a face goes before it). A name already used, or
 * inside an earlier one, is left as text.
 */
export function splitAtNames(text: string, names: readonly string[]): (string | number)[] {
  const found = names
    .map((name, i) => ({ i, at: wordIndex(text, name), len: name.length }))
    .filter((f) => f.at >= 0 && names.indexOf(names[f.i] ?? "") === f.i)
    .sort((a, b) => a.at - b.at || b.len - a.len);
  const out: (string | number)[] = [];
  let at = 0;
  for (const f of found) {
    if (f.at < at) continue;
    if (f.at > at) out.push(text.slice(at, f.at));
    out.push(f.i);
    at = f.at + f.len;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** Where a shortened text may stop with nothing added: a sentence's end, or a line's. */
const STOPS = /[.!?…](?=\s)|\n/g;

/**
 * The start of a Markdown text in plain words (`plainLines`), in at most `lines` lines and `max` characters:
 * whole lines and sentences while they fit, so a full stop is never followed by an ellipsis. A first sentence
 * longer than that is cut at a word, with "…".
 */
export function excerpt(text: string, max: number, lines = 3) {
  const whole = plainLines(text).slice(0, lines).join("\n");
  if (whole.length <= max) return whole;
  let end = 0;
  for (const stop of whole.matchAll(STOPS)) {
    const at = stop.index + (stop[0] === "\n" ? 0 : 1);
    if (at > max) break;
    end = at;
  }
  if (end > 0) return whole.slice(0, end).trimEnd();
  const cut = whole.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "")}…`;
}

/** A name as a person types it to confirm: NFKC, without Unicode format characters (Cf), spaces collapsed, lower case. */
const typedForm = (value: string) =>
  value
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/**
 * Whether what someone typed to confirm a permanent step is `name` (deleting a workspace or an agent): case, extra
 * spaces and width forms aside, pasted text works, and invisible characters put in the name can't make it untypeable,
 * so a name that is only those needs nothing typed.
 */
export const matchesName = (typed: string, name: string) => typedForm(typed) === typedForm(name);

/** Text made safe inside HTML, as text or as an attribute value (quoted either way). */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Controls, zero-width, bidi and tag characters: they change how text looks without being seen. */
const INVISIBLE: readonly [from: number, to: number][] = [
  [0x0, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xe0000, 0xe007f],
];

/** Text with every invisible character written out as `\u{…}`, so an address can't pass for another. */
export const visibleText = (text: string) =>
  [...text]
    .map((c) => {
      const code = c.codePointAt(0) ?? 0;
      return INVISIBLE.some(([from, to]) => code >= from && code <= to) ? `\\u{${code.toString(16)}}` : c;
    })
    .join("");

const oneSpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** From this length a text found word for word is the same text, wherever it was cut. */
const SURE_PIECE_CHARS = 40;

/**
 * Whether `whole` already holds `part` word for word (line breaks and extra spaces aside), as whole words: "Ok" is
 * not in "Okay", "Vou ver." is not in "Vou verificar". A long piece counts even cut mid-word: a stream's cuts fall there.
 */
export function holdsText(whole: string, part: string) {
  const w = oneSpaced(whole);
  const p = oneSpaced(part);
  if (p.length >= SURE_PIECE_CHARS && w.includes(p)) return true;
  for (let at = w.indexOf(p); at >= 0; at = w.indexOf(p, at + 1)) {
    if (!WORD_CHAR.test(w[at - 1] ?? "") && !WORD_CHAR.test(w[at + p.length] ?? "")) return true;
  }
  return false;
}
