import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CLEANING_VERSION,
  contentDigest,
  hashOf,
  IMAGE_RULES,
  type ImageRules,
  missingTexts,
  refusalOf,
  takeTexts,
} from "../scripts/doug-team-image";
import { BUNDLED_DOUG_TEAM_TEXTS, dougTeamTextsSource, loadDougTeamTexts } from "../src/doug-team/texts-load";
import { TEST_DOUG_TEAM_TEXTS } from "./doug-team-texts";

/*
 * The Doug team's texts carried by the image (docs/adr/doug-0063-protected-house-material.md, addendum 2026-12-03),
 * with the tests' stand-ins: never the real ones.
 */

const root = resolve(import.meta.dir, "../../..");
const temp = () => mkdtempSync(join(tmpdir(), "doug-image-"));

describe("where the server reads the texts", () => {
  test("its own value, nothing for `off`, else the image's file when there is one", async () => {
    const dir = temp();
    try {
      const bundled = join(dir, "doug-team-texts.json");
      expect(dougTeamTextsSource(undefined, bundled)).toBeNull();
      writeFileSync(bundled, JSON.stringify(TEST_DOUG_TEAM_TEXTS));
      expect(dougTeamTextsSource(undefined, bundled)).toBe(bundled);
      expect(dougTeamTextsSource("", bundled)).toBe(bundled);
      expect(dougTeamTextsSource("off", bundled)).toBeNull();
      expect(dougTeamTextsSource(" OFF ", bundled)).toBeNull();
      expect(dougTeamTextsSource("https://example.com/t.json", bundled)).toBe("https://example.com/t.json");
      expect(Object.keys((await loadDougTeamTexts(bundled)).agents).length).toBeGreaterThan(0);
      // A broken file is a thrown error, which the boot logs and goes on without the team.
      writeFileSync(bundled, "{ broken");
      await expect(loadDougTeamTexts(bundled)).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the image's file is outside the code tree, the web app and the files", () => {
    expect(BUNDLED_DOUG_TEAM_TEXTS.startsWith("/usr/local/share/")).toBe(true);
    const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
    expect(dockerfile).toContain("COPY --from=build /doug-texts/ /usr/local/share/talos/");
    // Taken out of the build's code tree; the server image copies only named artifacts, never the tree whole.
    expect(dockerfile.indexOf("doug-team-image.ts .doug-texts /doug-texts")).toBeGreaterThan(0);
    expect(dockerfile).not.toContain("COPY --from=build /app /app");
  });
});

describe("the build takes the context's texts out of the code tree", () => {
  const withheld = "fora";
  const rules: ImageRules = {
    withheld: [withheld],
    textHashes: new Set([hashOf("texto proibido de teste")]),
    lineHashes: new Set([hashOf("linha trocada de teste")]),
  };
  const bundle = { agents: { ana: "a" }, skills: { uma: "b" } };
  const cleaned = (b: typeof bundle | { agents: object; skills: object }) =>
    JSON.stringify({ ...b, cleaned: { version: CLEANING_VERSION, sha256: contentDigest(b as typeof bundle) } });

  /** A roster of one template, a house skill and one kept out of the public image; `file` is the context's. */
  function build(file: string | null) {
    const dir = temp();
    const roster = join(dir, "roster");
    mkdirSync(join(roster, "agents"), { recursive: true });
    mkdirSync(join(roster, "skills/uma"), { recursive: true });
    mkdirSync(join(roster, `skills/${withheld}`), { recursive: true });
    writeFileSync(join(roster, "agents/ana.md"), "---\nhandle: ana\n---\n");
    const input = join(dir, "in");
    const out = join(dir, "out");
    if (file !== null) {
      mkdirSync(input);
      writeFileSync(join(input, "texts.json"), file);
    }
    try {
      const done = takeTexts(input, out, roster, rules);
      const target = join(out, "doug-team-texts.json");
      expect(existsSync(input)).toBe(false);
      expect(existsSync(target)).toBe(done.carried);
      if (done.carried) expect(statSync(target).mode & 0o777).toBe(0o644);
      expect(readFileSync(join(out, "doug-team-texts.status"), "utf8")).toBe(`${done.verdict}\n`);
      return done;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const refused = (file: string, why: string) => {
    const done = build(file);
    expect(done.carried).toBe(false);
    expect(done.verdict).toStartWith("WARNING: doug team: this image goes WITHOUT the Doug team:");
    expect(done.verdict).toContain(why);
    return done.verdict;
  };

  test("the cleaned bundle goes in, readable by the server's user", () => {
    expect(build(cleaned(bundle))).toEqual({ carried: true, verdict: "doug team: this image carries its texts" });
  });

  test("without a file the image goes without the team, and says so", () => {
    const done = build(null);
    expect(done.carried).toBe(false);
    expect(done.verdict).toContain("WITHOUT the Doug team: no texts in the context");
  });

  test("the original is refused: no mark, a skill kept out, its text under another name, a line not replaced", () => {
    refused(JSON.stringify(bundle), "the original is never published");
    refused(cleaned({ ...bundle, skills: { uma: "b", [withheld]: "c" } }), `kept out of the public image: ${withheld}`);
    const renamed = refused(
      cleaned({ ...bundle, skills: { uma: "texto   proibido\nde teste" } }),
      "skills/uma is a text kept out",
    );
    expect(renamed).not.toContain("proibido de teste");
    const line = refused(
      cleaned({ agents: { ana: "x\nlinha trocada de teste\ny" }, skills: { uma: "b" } }),
      "agents/ana",
    );
    expect(line).not.toContain("linha trocada");
  });

  test("a broken, changed or incomplete file leaves the image without the team, without quoting it", () => {
    expect(refused("segredo {", "not JSON")).not.toContain("segredo");
    refused(JSON.stringify({ agents: { ana: "a" } }), "not a bundle");
    refused(cleaned(bundle).replace('"b"', '"cortado"'), "not what the cleaning marked");
    refused(cleaned({ agents: { ana: "a" }, skills: {} }), "lacks the text of: skills/uma");
  });

  test("every house skill goes in now: the rules hold none back, and an uncleaned bundle is still refused", () => {
    expect(IMAGE_RULES.withheld).toEqual([]);
    expect(IMAGE_RULES.textHashes.size).toBe(0);
    expect(refusalOf(JSON.stringify(TEST_DOUG_TEAM_TEXTS))).not.toBeNull();
    expect(refusalOf(cleaned(TEST_DOUG_TEAM_TEXTS))).toBeNull();
  });

  test("the repository's roster is covered by the stand-ins' shape", () => {
    expect(missingTexts({ agents: {}, skills: {} }).length).toBeGreaterThanOrEqual(19 + 45);
  });
});

describe("the texts never reach git or the source offered", () => {
  test("git ignores them", () => {
    const ignored = Bun.spawnSync(["git", "check-ignore", "--quiet", ".doug-texts/texts.json"], { cwd: root });
    // A source tree with no repository (the source offered) has only the file's line to hold.
    if (ignored.exitCode !== 128) expect(ignored.exitCode).toBe(0);
    expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("\n.doug-texts/\n");
  });

  // docs/adr/doug-0125-source-offer.md: the archive is git's export of the commit, filtered once more.
  const offer = join(root, "scripts/source-offer.ts");
  test.if(existsSync(offer))("the source archive leaves the file out even if a commit held it", async () => {
    const { leftOut } = (await import(offer)) as { leftOut: (path: string) => string | null };
    expect(leftOut(".doug-texts/texts.json")).not.toBeNull();
    expect(leftOut("packages/engine/.doug-texts/doug-team-texts.json")).not.toBeNull();
  });
});
