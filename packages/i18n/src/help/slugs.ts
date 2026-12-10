import { docsUrl } from "../docs";
import type { AppLocale } from "../locale";

/** Each page and the edition it speaks to (tests hold a Cloud page to the Cloud's words). */
export const HELP_PAGES = {
  "install-on-a-server": "selfhost",
  "run-on-your-computer": "selfhost",
  "workspace-computer": "cloud",
  import: "both",
  wiki: "both",
  memory: "both",
  approvals: "both",
  "who-answers": "both",
  jev: "selfhost",
  "apps-de-ia": "both",
  "integration-apps": "both",
  computers: "both",
  "ai-plans": "both",
} as const;

export type HelpSlug = keyof typeof HELP_PAGES;

/** Where every self-hosted pointer sends a reader. */
export const INSTALL_PAGE = "install-on-a-server" satisfies HelpSlug;
export const INSTALL_DOCS_URL = docsUrl("en", INSTALL_PAGE);

export const isHelpSlug = (slug: string): slug is HelpSlug => Object.hasOwn(HELP_PAGES, slug);

/** Where an old `/help/<slug>` address goes now, without loading every translated page. */
export function helpDocsRedirect(
  slug: string | undefined,
  locale: AppLocale,
  hasLocale: (slug: HelpSlug) => boolean,
): string {
  if (!slug || !isHelpSlug(slug)) return docsUrl(locale);
  return docsUrl(hasLocale(slug as HelpSlug) ? locale : "en", slug as HelpSlug);
}
