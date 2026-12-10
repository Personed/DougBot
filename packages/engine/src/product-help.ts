import { brandName, brandText } from "@dougbot/i18n/brand";
import { BRAND_SITE, docsUrl } from "@dougbot/i18n/docs";
import { HELP, HELP_PAGES, type HelpBlock, type HelpDocument, type HelpSlug } from "@dougbot/i18n/help";
import type { AppLocale } from "@dougbot/i18n/locale";
import { lineLocale } from "./requester";
import type { ToolDefinition, ToolSource } from "./tools/types";

type Edition = Exclude<(typeof HELP_PAGES)[HelpSlug], "both">;

/** At most this many sections per answer: enough to answer, little enough to stay cheap. */
const MAX_SECTIONS = 3;

/**
 * Blocks and addresses specific to the upstream project (mirror of `apps/web/src/docs/doug-docs.ts`):
 * - `THEIRS`: npm setup package (`@dougbot/`) or upstream registry image that DougBot does not publish;
 * - `INSTALL`: upstream installer URL replaced by this brand's `/install`.
 */
const THEIRS = /@dougbot\/|ghcr\.io\/agentes-chat\//;
const INSTALL = /https:\/\/agentes\.chat\/install/g;

const ours = (b: HelpBlock) => !THEIRS.test(typeof b === "string" ? b : "code" in b ? b.code : b.list.join("\n"));

const brandLine = (text: string) => brandText(text.replace(INSTALL, `${BRAND_SITE}/install`));

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1);

const blockText = (b: HelpBlock) =>
  typeof b === "string"
    ? brandLine(b)
    : "list" in b
      ? b.list.map((l) => `- ${brandLine(l)}`).join("\n")
      : `\`\`\`\n${b.code.replace(INSTALL, `${BRAND_SITE}/install`)}\n\`\`\``;

/** The pages' links between themselves, made public addresses on this brand's site an agent can hand a person. */
const publicLinks = (text: string, locale: AppLocale, slug: HelpSlug) =>
  text
    .replace(
      /\]\(\/help\/([a-z-]+)(?:#([\w-]+))?\)/g,
      (_, targetSlug: string, id?: string) => `](${docsUrl(locale, targetSlug, id)})`,
    )
    .replace(/\]\(#([\w-]+)\)/g, (_, id: string) => `](${docsUrl(locale, slug, id)})`)
    .replace(/\]\((\/[^)\s]*)\)/g, (_, path: string) => `](${BRAND_SITE}${path})`);

interface Hit {
  slug: HelpSlug;
  locale: AppLocale;
  title: string;
  section: HelpDocument["sections"][number];
  body: string;
  score: number;
}

/**
 * The help pages' best sections for `query`, in `locale` with English beside it (an agent may ask in either), each
 * with its public link. `page` keeps the search to one page. Only the pages `edition` reads: a Cloud agent never answers
 * from the self-host install, nor a self-hosted one from the Cloud's managed computer.
 * ponytail: a naive word match (prefix, rarer words weigh more, a heading's twice); the hybrid search in
 * `search.ts` over the pages if agents miss sections that are there.
 */
export function productHelp(query: string, locale: AppLocale, edition: Edition, page?: string): string {
  const wanted = [...new Set(wordsOf(query))];
  const all = (Object.keys(HELP_PAGES) as HelpSlug[]).filter(
    (s) => HELP_PAGES[s] === "both" || HELP_PAGES[s] === edition,
  );
  const slugs = all.includes(page as HelpSlug) ? [page as HelpSlug] : all;
  const sections = (locale === "en" ? ["en" as const] : [locale, "en" as const]).flatMap((at) =>
    slugs.flatMap((slug) => {
      const doc = HELP[at][slug];
      if (!doc) return [];
      const title = brandLine(doc.title);
      return doc.sections.flatMap((section) => {
        const blocks = section.blocks.filter(ours);
        if (blocks.length === 0) return [];
        const headingText = brandLine(section.heading);
        const body = blocks.map(blockText).join("\n\n");
        return [
          {
            slug,
            locale: at,
            title,
            section,
            body,
            heading: wordsOf(`${title} ${headingText}`),
            bodyWords: wordsOf(body),
          },
        ];
      });
    }),
  );
  const has = (words: string[], w: string) => words.some((x) => x.startsWith(w));
  // A word few sections hold says more about which one is meant ("VPS" more than "agent").
  const weight = new Map(
    wanted.map((w) => {
      const holding = sections.filter((s) => has(s.heading, w) || has(s.bodyWords, w)).length;
      return [w, 1 + Math.log((sections.length + 1) / (holding + 1))];
    }),
  );
  const best = new Map<string, Hit>();
  for (const { heading, bodyWords, ...hit } of sections) {
    const score = wanted.reduce(
      (sum, w) => sum + (weight.get(w) ?? 0) * (has(heading, w) ? 2 : has(bodyWords, w) ? 1 : 0),
      0,
    );
    const key = `${hit.slug}#${hit.section.id}`;
    // The person's language comes first, so it wins a tie with English.
    if (score > 0 && score > (best.get(key)?.score ?? 0)) best.set(key, { ...hit, score });
  }
  const hits = [...best.values()].sort((a, b) => b.score - a.score).slice(0, MAX_SECTIONS);
  if (!hits.length) {
    const pages = all.map((slug) => `${slug} (${brandLine(HELP.en[slug]?.title ?? slug)})`);
    return `Nothing in the help pages matches that. Try other words, or one page with \`page\`: ${pages.join(", ")}. If it isn't there, say you're not sure rather than guess.`;
  }
  return hits
    .map(({ slug, locale: at, title, section, body }) =>
      [
        `## ${title} › ${brandLine(section.heading)}`,
        `Link: ${docsUrl(at, slug, section.id)}`,
        publicLinks(body, at, slug),
      ].join("\n"),
    )
    .join("\n\n");
}

/**
 * The line "What you can do" gives every agent with `product_help`, the right hand included. The help pages are where
 * product facts live: a prompt points at them instead of copying them.
 */
export { productHelpGuidance } from "./product-help-guidance";
/** `product_help` (context:read): how the product itself works, from the help pages the server ships with. */
export function createProductHelpToolSource(edition: Edition): ToolSource {
  const name = brandName();
  const tools: ToolDefinition[] = [
    {
      name: "product_help",
      description: `Look up how ${name} itself works in its help pages: where a setting is, what a feature does, whether something is possible. Returns the best 2 or 3 sections with their public links. Query with the words a person would use, in their language or in English.`,
      scope: "context:read",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 2, maxLength: 300 },
          page: { type: "string", description: "One page's slug, to search only it." },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async execute(input, ctx) {
        const locale = await lineLocale(ctx.db, ctx.orgId, null, ctx.runId);
        return {
          content: productHelp(
            String(input.query ?? ""),
            locale,
            edition,
            typeof input.page === "string" ? input.page : undefined,
          ),
        };
      },
    },
  ];
  return { name: "product-help", tools: async () => tools };
}
