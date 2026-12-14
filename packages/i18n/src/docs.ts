import type { AppLocale } from "./locale";

/**
 * The site of the project TALOS is based on: only the "based on" line of the About screens and the landing's
 * credits link to it (the attribution of the NOTICE). Nothing else sends a person there (docs/adr/doug-0044-talos-official-repo.md).
 */
export const DOCS_SITE = "https://agentes.chat";

/** MausBot (OpenMausBot, Apache-2.0): some of its code is in TALOS, changed, credited beside agentes.chat (NOTICE). */
export const MAUSBOT_SITE = "https://mausbot.com";

/**
 * TALOS: this instance's own site, where a person is sent to read. Its app serves the same help pages under its own
 * name (`/docs`, `/docs/<page>`) and its own download page (`/download`), so the apps' links stay here instead of
 * leaving for the original project's site. `DOCS_SITE` above stays only for the "based on" line of the About screens.
 */
export const BRAND_SITE = "https://talos.app";

/** A help page on this instance's site (the index without `slug`), at a section: the page reads the reader's language. */
export const appDocsUrl = (slug?: string, section?: string) =>
  `${BRAND_SITE}/docs${slug ? `/${slug}` : ""}${section ? `#${section}` : ""}`;

/** A docs page (the index without `slug`), at a section: this instance's own, which reads the reader's language. */
export const docsUrl = (_locale: AppLocale, slug?: string, section?: string) => appDocsUrl(slug, section);

/** The desktop app's download page, on this instance's site. */
export const DOWNLOAD_URL = `${BRAND_SITE}/download`;
