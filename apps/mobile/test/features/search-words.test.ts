import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { searchHitText } from "@talos/client/lib/message-body";
import { translator } from "./fixtures";

const SEARCH = join(import.meta.dir, "../../src/features/search");

describe("what the phone's search shows of a message", () => {
  test("a line the server wrote reads in the person's language, never its English body", async () => {
    const t = await translator("pt-BR");
    const hit = {
      snippet: "Proposed a team from the «doug» template: Doug, Sony",
      meta: { bodyCode: "team_proposal", bodyParams: { names: "Doug, Sony" } },
    };
    expect(searchHitText(t, hit)).toBe("Propôs um time: Doug, Sony");
  });

  test("every result's words go through it: none draws a hit's raw snippet", () => {
    for (const file of readdirSync(SEARCH).filter((f) => f.endsWith(".tsx"))) {
      const source = readFileSync(join(SEARCH, file), "utf8");
      expect({ file, raw: /previewOf\((h\.snippet|hitText\()/.test(source) }).toEqual({ file, raw: false });
    }
    expect(readFileSync(join(SEARCH, "SearchResults.tsx"), "utf8")).toContain("searchHitText(t, h)");
  });
});
