/**
 * The app's page for a shared bot's or skill's link (`/s/<shareId>`, doug-0114 addendum 2026-12-10), with the link's own
 * title and description in the tags a chat app or a social network reads for its preview. The rest of the page is the
 * app as built; the app then draws the item itself.
 */

const escapeAttr = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** One line, cut at a word near `max` characters, for a preview's description. */
export function previewLine(text: string, max = 200): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

export function withSharedPreview(html: string, page: { title: string; description: string; url: string }): string {
  const title = escapeAttr(page.title);
  const description = escapeAttr(page.description);
  const url = escapeAttr(page.url);
  const meta = (attr: "name" | "property", key: string, value: string) => (out: string) =>
    out.replace(
      new RegExp(`<meta ${attr}="${key}" content="[^"]*"\\s*/?>`),
      `<meta ${attr}="${key}" content="${value}" />`,
    );
  const steps = [
    (out: string) => out.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`),
    meta("name", "description", description),
    meta("property", "og:url", url),
    meta("property", "og:title", title),
    meta("property", "og:description", description),
    meta("name", "twitter:title", title),
    meta("name", "twitter:description", description),
  ];
  return steps.reduce((out, step) => step(out), html);
}
