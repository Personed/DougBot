/**
 * TALOS's Terms of Use and Privacy Policy are served in two languages at two addresses each (`/terms` and `/privacy`
 * in English, `/termos` and `/privacidade` in Portuguese, docs/adr/doug-0020-legal-pages.md). The server names one
 * address (`TERMS_URL`, `PRIVACY_URL`); the apps open the one in the language the person reads the app in, so a
 * Portuguese sign-up screen links the Portuguese document and every other language the English one.
 */
export type LegalKindName = "terms" | "privacy";

const PAGES: Record<LegalKindName, { en: string; pt: string }> = {
  terms: { en: "/terms", pt: "/termos" },
  privacy: { en: "/privacy", pt: "/privacidade" },
};

/**
 * The address to open for `kind`: `url` (what the server says) moved to the Portuguese or English page of TALOS's own
 * document when it is one of them on this server (`ownOrigin`), and left as it is otherwise (a page on another site,
 * or any other path of this one).
 */
export function legalLinkFor(
  url: string,
  kind: LegalKindName,
  language: string | undefined,
  ownOrigin: string,
): string {
  let address: URL;
  try {
    address = new URL(url, ownOrigin);
  } catch {
    return url;
  }
  const pages = PAGES[kind];
  if (address.origin !== new URL(ownOrigin).origin) return url;
  if (address.pathname !== pages.en && address.pathname !== pages.pt) return url;
  const path = language?.toLowerCase().startsWith("pt") ? pages.pt : pages.en;
  // A relative address stays relative.
  return /^https?:/i.test(url) ? `${address.origin}${path}` : path;
}
