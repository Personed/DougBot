import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dougBoot, dougFavicon, dougOutageIcon, dougOutageMark } from "../../../packages/ui/src/brand/talos-files";

// The places that can't run the identity's code are written from it (packages/ui/scripts/talos-files.ts):
// a new talos-avatar.js shows up here until they are written again. No image files: the mark is SVG from code.
const web = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(web, p), "utf8").replace(/\r\n/g, "\n");

describe("TALOS's files", () => {
  test("the tab's icon is the Doug close up, as the code draws it", () => {
    expect(read("public/favicon.svg")).toBe(dougFavicon());
  });
  test("the boot screen draws the Doug inline, as the code draws him, and no image", () => {
    const html = read("index.html");
    expect(html).toContain(`<!-- talos:boot -->${dougBoot()}<!-- /talos:boot -->`);
    expect(html).not.toMatch(/<img[^>]+doug/);
    expect(html).toContain("<title>TALOS</title>");
  });
  test("the page shown while the server is away carries the Doug in its tab and asleep in its middle", () => {
    const html = read("public/unavailable.html");
    expect(html).toContain(dougOutageIcon());
    expect(html).toContain(dougOutageMark());
    // The mark is decoration there (the title says the product), and the page stays free of what Compose reads.
    expect(dougOutageMark()).toStartWith('<svg class="doug" ');
    expect(dougOutageMark()).toContain('aria-hidden="true"');
    expect(dougOutageIcon() + dougOutageMark()).not.toContain("$");
  });
});
