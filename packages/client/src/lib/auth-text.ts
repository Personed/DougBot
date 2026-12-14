/** No address has what mail apps and spreadsheets wrap addresses in (`<…>`, quotes, `mailto:`). */
export const EMAIL = /^[^\s@,;:<>()[\]"]+@[^\s@,;:<>()[\]"]+\.[^\s@,;:<>()[\]"]+$/;
export const isEmail = (value: string) => EMAIL.test(value.trim());

/**
 * The server's own address test (`z.email()` in the engine), mirrored here so a form refuses what it would: a comma
 * or a query (`a,victim@x.com`, `a@b.co?cc=x`) is never an address, and a bare word is never a domain.
 */
export const STRICT_EMAIL =
  /^(?:[A-Za-z0-9_+-]+\.)*[A-Za-z0-9_+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
export const isStrictEmail = (value: string) => value.trim().length <= 254 && STRICT_EMAIL.test(value.trim());

/** Password rules from Better Auth (8–128 characters, nothing else). */
export function passwordState(password: string): "empty" | "short" | "long" | "ok" {
  if (password.length === 0) return "empty";
  if (password.length < 8) return "short";
  if (password.length > 128) return "long";
  return "ok";
}

/**
 * A name step holding a password (typed there, or filled in by a password manager): 8 or more characters with no
 * space, a digit (any script's) and a symbol. Hyphens, apostrophes, periods and middle dots are name characters, so
 * "Jean-Luc", "O'Neil", "Gal·la" or "ジョン・スミス2世" pass.
 */
export function looksLikePassword(name: string) {
  const n = name.trim();
  return n.length >= 8 && !/\s/.test(n) && /\p{Nd}/u.test(n) && /[^\p{L}\p{M}\p{N}\s'’.·・-]/u.test(n);
}

/** The password chosen is the name typed a step before: the name step got the password. */
export function nameIsPassword(name: string, password: string) {
  const n = name.trim();
  return n !== "" && n === password.trim();
}

/** Common misspellings of webmail domains (the sign-in screen offers the fix). */
const DOMAIN_TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com",
  "gmai.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.com.br": "gmail.com",
  "hotmial.com": "hotmail.com",
  "hotmai.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "outlook.con": "outlook.com",
  "yaho.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "icloud.con": "icloud.com",
  "icoud.com": "icloud.com",
  "uol.com": "uol.com.br",
  "bol.com": "bol.com.br",
};

/** `ana@gmial.com` → `ana@gmail.com`; null when the domain looks right. */
export function emailTypoFix(email: string): string | null {
  const [user, domain, ...rest] = email.trim().toLowerCase().split("@");
  if (!user || !domain || rest.length) return null;
  const fixed = DOMAIN_TYPOS[domain];
  return fixed ? `${user}@${fixed}` : null;
}

/** Where to read the e-mail we just sent: the webmail of known domains ("Abrir o Gmail"). */
export function webmailOf(
  email: string,
): { name: "Gmail" | "Outlook" | "iCloud Mail" | "Yahoo Mail"; url: string } | null {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return { name: "Gmail", url: "https://mail.google.com" };
  if (["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.com.br", "hotmail.com.br"].includes(domain))
    return { name: "Outlook", url: "https://outlook.live.com/mail" };
  if (["icloud.com", "me.com", "mac.com"].includes(domain))
    return { name: "iCloud Mail", url: "https://www.icloud.com/mail" };
  if (domain.startsWith("yahoo.")) return { name: "Yahoo Mail", url: "https://mail.yahoo.com" };
  return null;
}
