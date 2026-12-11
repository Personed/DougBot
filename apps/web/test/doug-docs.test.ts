import { expect, test } from "bun:test";
import { HELP_PAGES, helpDocument, helpInline } from "@talos/i18n/help";
import { readyLocales } from "@talos/i18n/locale";
import {
  ABOUT_SLUG,
  brandCode,
  DOC_GROUPS,
  type DocSlug,
  docInline,
  docPage,
  docSlug,
  docsWords,
} from "@/docs/doug-docs";

const ORIGIN = "https://doug.example";
const OLD = /agentes\.chat/;
const menu = DOC_GROUPS.flatMap((g) => g.pages);
const blocksOf = (slug: DocSlug, locale: string) =>
  docPage(slug, locale).sections.flatMap((s) =>
    s.blocks.flatMap((b) => (typeof b === "string" ? [b] : "list" in b ? b.list : [])).map((line) => ({ s, line })),
  );

test("the menu holds every help page once, and the open source page last", () => {
  expect([...menu].sort()).toEqual([...Object.keys(HELP_PAGES), ABOUT_SLUG].sort() as DocSlug[]);
  expect(menu.at(-1)).toBe(ABOUT_SLUG);
  expect(docSlug("ai-apps")).toBe("apps-de-ia");
  expect(docSlug("nope")).toBeUndefined();
});

test("no page says the original name in its words, in any language, but where the usage report goes", () => {
  for (const { code } of readyLocales()) {
    for (const slug of menu.filter((s) => s !== ABOUT_SLUG)) {
      const page = docPage(slug, code);
      expect(`${page.title} ${page.summary} ${page.sections.map((s) => s.heading).join(" ")}`).not.toMatch(OLD);
      for (const { s, line } of blocksOf(slug, code)) {
        const words = docInline(line, ORIGIN, s.named)
          .filter((p) => p.kind !== "code")
          .map((p) => p.text)
          .join("");
        if (s.named) expect(`${slug}#${s.id}`).toBe("install-on-a-server#data");
        else expect(words).not.toMatch(OLD);
      }
    }
  }
});

test("the installer's address is this server's, and a link between pages stays in the docs", () => {
  expect(brandCode("curl -fsSL https://agentes.chat/install | sh", ORIGIN)).toBe(`curl -fsSL ${ORIGIN}/install | sh`);
  const hrefs = blocksOf("run-on-your-computer", "pt-BR").flatMap(({ line }) =>
    docInline(line, ORIGIN).flatMap((p) => (p.kind === "link" ? [p.href] : [])),
  );
  expect(hrefs).toContain("/docs/install-on-a-server#choose");
  expect(hrefs.some((h) => h.startsWith("/help"))).toBe(false);
});

test("the other project's package and image are in no page", () => {
  for (const { code } of readyLocales()) {
    const blocks = docPage("install-on-a-server", code).sections.flatMap((s) => s.blocks);
    // The package (`@talos/…`), not the team's address (`dev@talos.app`).
    expect(JSON.stringify(blocks)).not.toMatch(/@talos\/|agentes-chat/);
    expect(blocks.some((b) => typeof b !== "string" && "code" in b && b.code.includes("/install | sh"))).toBe(true);
  }
});

/* The guide "Instalar o meu, grátis" opens in the apps. The launch is a server of one's own, or the team installing it. */
test("the install guide opens on a server of one's own and the team's help, in every language, with no Cloud", () => {
  for (const { code } of readyLocales()) {
    const [first, second] = docPage("install-on-a-server", code).sections;
    const command = first?.blocks.find((b) => typeof b !== "string" && "code" in b);
    expect({ code, id: first?.id, command }).toEqual({
      code,
      id: "install",
      command: { code: "curl -fsSL https://talos.app/install | sh" },
    });
    const links = (second?.blocks ?? []).flatMap((b) =>
      typeof b === "string" ? helpInline(b).flatMap((p) => (p.kind === "link" ? [p.href] : [])) : [],
    );
    expect({ code, id: second?.id, links }).toEqual({ code, id: "team", links: ["mailto:dev@talos.app"] });
    // "Cloudflare" is the backups' store, not the product.
    expect(JSON.stringify(docPage("install-on-a-server", code))).not.toMatch(/Cloud(?!flare)/);
  }
});

/* A paragraph naming something TALOS doesn't publish is left out whole, so one that also introduced a command left
   that command on the page with no explanation. */
test("the install guide shows every block it holds, in every language: no command loses the words before it", () => {
  for (const { code } of readyLocales()) {
    const shown = docPage("install-on-a-server", code).sections.flatMap((s) => s.blocks);
    const written = helpDocument("install-on-a-server", code).sections.flatMap((s) => s.blocks);
    expect({ code, hidden: written.filter((b) => !shown.includes(b)) }).toEqual({ code, hidden: [] });
    const at = shown.findIndex((b) => typeof b !== "string" && "code" in b && b.code.startsWith("docker run "));
    const before = shown[at - 1];
    expect({
      code,
      introduced:
        typeof before === "string" &&
        /image|imagem|imagen|Image|immagine|イメージ|이미지|镜像|imaj|obraz|образ/.test(before),
    }).toEqual({ code, introduced: true });
  }
});

test("the docs' menu puts a server of one's own before the Cloud, which says it is by invitation", () => {
  const order = DOC_GROUPS.map((g) => g.id);
  expect(order.indexOf("selfhost")).toBeLessThan(order.indexOf("cloud"));
  expect(docsWords("pt-BR").groups.cloud).toBe("TALOS Cloud (só por convite)");
  expect(docsWords("en").groups.cloud).toBe("TALOS Cloud (invitation only)");
});

test("the open source page names where the work comes from", () => {
  for (const locale of ["pt-BR", "en"]) {
    const text = blocksOf(ABOUT_SLUG, locale)
      .flatMap(({ line }) => helpInline(line).map((p) => p.text))
      .join(" ");
    expect(text).toContain("agentes.chat");
    expect(text).toContain("Codari Global, LLC");
    expect(text).toContain("AGPL-3.0");
  }
});
