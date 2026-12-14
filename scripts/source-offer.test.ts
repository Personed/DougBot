import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { nameHash } from "./leak-names";
import {
  archiveName,
  buildSourceOffer,
  carriesHouseText,
  clientNames,
  INCLUDED,
  LEFT_OUT,
  leftOut,
  secretsIn,
} from "./source-offer";

const root = resolve(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "talos-source-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const identity = {
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function run(cwd: string, command: string[]): string {
  const done = Bun.spawnSync(command, { cwd, env: { ...process.env, ...identity } });
  if (done.exitCode !== 0) throw new Error(`${command.join(" ")}: ${done.stderr.toString()}`);
  return done.stdout.toString().trim();
}

/** Made at run time, so no key in a maker's format is written in this repository. */
const madeUpKey = () => ["sk", "ant", "api03", "Q".repeat(95)].join("-");

const REQUIRED = [
  "LICENSE",
  "NOTICE",
  "Dockerfile",
  ".source-offer/README.md",
  "package.json",
  "bun.lock",
  "apps/server/src/main.ts",
  "packages/engine/src/vault/items.ts",
  "packages/engine/src/doug-team/agents/doug.md",
  "scripts/source-offer.ts",
  "scripts/leak-names.ts",
  "apps/desktop/build/Info.plist",
  "apps/mobile/modules/x/android/build.gradle",
  "deploy/publish-image.sh",
  "docs/adr/0001.md",
  "clients/package.json",
  "clients/000-exemplo/config.json",
  "patches/a.patch",
];

const FORBIDDEN = [
  ".env",
  ".env.example",
  "apps/server/.env.local",
  "apps/web/dist/index.html",
  "apps/web/public/app.js.map",
  "apps/mobile/modules/x/android/build/tmp/A.class",
  "apps/mobile/modules/x/android/build/kotlin/caches.tab",
  "apps/mobile/modules/x/android/.gradle/8/file.bin",
  "packages/ui/src/styles/doug.css.map",
  "packages/db/node_modules/x/index.js",
  ".vault/talos.env",
  "deploy/prod.env",
  "deploy/server.pem",
  "apps/mobile/AuthKey.p8",
  "apps/mobile/release.keystore",
  "apps/mobile/google-services.json",
  "scripts/id_ed25519",
  "docs/doug-team-texts.json",
  "docs/doug-texts/agents/doug.md",
  "apps/server/server.log",
  "scripts/__pycache__/a.pyc",
  "clients/064-cliente/client.ts",
  "apps/mobile/prancha-src/telas.tsx",
  "CLAUDE.md",
  ".claude/skills/x/SKILL.md",
  ".github/workflows/ci.yml",
  "novo-topo/segredo.txt",
];

let repos = 0;
/** A repository holding every file named, committed, and its export as a build gets it. */
function exported(files: Record<string, string>) {
  repos += 1;
  const repo = join(dir, `repo-${repos}`);
  const input = join(dir, `in-${repos}`);
  mkdirSync(input, { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  run(repo, ["git", "init", "--quiet"]);
  run(repo, ["git", "add", "--force", "-A"]);
  run(repo, ["git", "commit", "--quiet", "-m", "first"]);
  const commit = run(repo, ["git", "rev-parse", "HEAD"]);
  run(repo, ["git", "archive", "--format=tar", `--output=${join(input, "commit.tar")}`, "HEAD"]);
  return { repo, input, commit, out: join(dir, `out-${repos}`) };
}

const tree = (paths: string[]) =>
  Object.fromEntries(paths.map((p) => [p, p.endsWith("doug.md") ? "---\nname: Doug\n---\n" : `// ${p}\n`]));

describe("scripts/source-offer.ts", () => {
  test("packs the commit: what rebuilding takes goes in, what must never does, and it says its commit", async () => {
    const at = exported(tree([...REQUIRED, ...FORBIDDEN]));
    // Untracked in the checkout: git's export never has it.
    writeFileSync(join(at.repo, "apps/untracked.txt"), "mine");
    const built = await buildSourceOffer(at);
    if (!built) throw new Error("no archive");
    expect(built.file).toBe(archiveName(at.commit));
    expect(built.file).toContain(at.commit.slice(0, 12));

    const archive = join(at.out, built.file);
    const folder = built.file.replace(".tar.gz", "");
    const listed = run(dir, ["tar", "-tzf", archive])
      .split("\n")
      .filter((p) => !p.endsWith("/"))
      .map((p) => p.slice(folder.length + 1))
      .sort();
    expect(listed).toEqual([...REQUIRED, "SOURCE-OFFER.md"].sort());
    expect(run(dir, ["tar", "-xzOf", archive, `${folder}/SOURCE-OFFER.md`])).toContain(`commit: ${at.commit}`);
    expect(built.leftOut["a client's folder"]).toEqual(["clients/064-cliente/client.ts"]);

    const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
    expect(built.sha256).toBe(sha256);
    expect(readFileSync(`${archive}.sha256`, "utf8")).toBe(`${sha256}  ${built.file}\n`);
    expect(JSON.parse(readFileSync(join(at.out, "source-offer.json"), "utf8"))).toEqual({
      commit: at.commit,
      file: built.file,
      sha256,
      bytes: built.bytes,
    });
    // The same commit gives the same bytes.
    expect((await buildSourceOffer({ ...at, out: `${at.out}-again` }))?.sha256).toBe(sha256);
  });

  test("a key in the commit refuses the archive and never prints the key", async () => {
    const key = madeUpKey();
    const at = exported({ ...tree(["LICENSE"]), "apps/server/src/config.ts": `\nconst k = "${key}";\n` });
    const refused = await buildSourceOffer(at).catch((e: Error) => e.message);
    expect(refused).toContain("apps/server/src/config.ts:2: Anthropic key (");
    expect(refused).not.toContain(key);
    expect(readdirSync(at.out)).toEqual([]);
  });

  test("each kind of key is found", () => {
    const keys = [
      ["-----BEGIN ", "PRIVATE KEY-----\n", "M".repeat(64)].join(""),
      ["AK", "IA", "Z".repeat(16)].join(""),
      ["gh", "p_", "a".repeat(36)].join(""),
      madeUpKey(),
      ["sk-", "proj-", "b".repeat(48)].join(""),
      ["AI", "za", "c".repeat(35)].join(""),
      ["sk_", "live_", "d".repeat(24)].join(""),
    ];
    for (const key of keys) expect(secretsIn(Buffer.from(`x = ${key}\n`)).length).toBeGreaterThan(0);
  });

  test("the house team's text in a roster file refuses the archive", async () => {
    const path = "packages/engine/src/doug-team/skills/resolver/SKILL.md";
    expect(carriesHouseText(path, Buffer.from("---\nname: resolver\n---\n"))).toBe(false);
    const at = exported({ [path]: "---\nname: resolver\n---\nO texto da casa.\n" });
    expect(buildSourceOffer(at)).rejects.toThrow("the house team's text");
  });

  test("no .git, env file, source map, build output or module gets in, wherever it sits", () => {
    for (const path of [
      ".git/config",
      "apps/.git/HEAD",
      "apps/web/x.js.map",
      "apps/x/dist/a.js",
      "packages/x/.env.production",
    ])
      expect(leftOut(path)).not.toBeNull();
  });

  test("a denied name in a file or in its path refuses the archive, said by its hash alone", async () => {
    // A made-up word, denied for this test alone: no real name is written anywhere.
    const word = ["zz", "cliente", "inventado"].join("");
    const denied = new Set([nameHash(word)]);
    for (const files of [{ "docs/a.md": `Feito para a ${word}.\n` }, { [`docs/${word}.md`]: "nada\n" }]) {
      const at = exported(files);
      const refused = await buildSourceOffer({ ...at, denied }).catch((e: Error) => e.message);
      expect(refused).toContain(`a denied name (1-gram:${nameHash(word).slice(0, 15)})`);
      expect(readdirSync(at.out)).toEqual([]);
    }
  });

  test("the export must be of the image's commit; without one, or without the commit, no archive", async () => {
    const at = exported(tree(["LICENSE"]));
    expect(buildSourceOffer({ ...at, commit: "0".repeat(40) })).rejects.toThrow("commit.tar is of");
    expect(await buildSourceOffer({ ...at, commit: "" })).toBeNull();
    expect(await buildSourceOffer({ ...at, input: join(dir, "nothing") })).toBeNull();
    expect(readdirSync(at.out)).toEqual([]);
  });
});

describe("this repository", () => {
  const tracked = run(root, ["git", "ls-files", "-z"]).split("\0").filter(Boolean);

  test("every top-level entry is decided: in the source offered, or left out", () => {
    const tops = new Set(tracked.map((p) => p.split("/")[0] as string));
    expect([...tops].filter((t) => !INCLUDED.includes(t) && !LEFT_OUT.includes(t))).toEqual([]);
  });

  test("holds no key, house text or denied name the image's build would refuse", () => {
    const hits: string[] = [];
    const seen = new Map<string, string>();
    for (const path of tracked) {
      if (leftOut(path) || !Bun.file(join(root, path)).size) continue;
      const bytes = readFileSync(join(root, path));
      for (const f of secretsIn(bytes)) hits.push(`${path}:${f.line}: ${f.kind} (${f.fingerprint})`);
      if (carriesHouseText(path, bytes)) hits.push(`${path}: house text`);
      for (const leak of clientNames(path, bytes, seen)) hits.push(`${path}: ${leak}`);
    }
    expect(hits).toEqual([]);
  }, 180_000);

  test("the only client folder is the example", () => {
    const folders = new Set(tracked.filter((p) => /^clients\/[^/]+\//.test(p)).map((p) => p.split("/")[1]));
    expect([...folders]).toEqual(["000-exemplo"]);
  });

  test("the Dockerfile builds the archive from the export and the final image takes only the result", () => {
    const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
    expect(dockerfile).toContain('RUN bun tool/source-offer.ts --in in --out out --commit "$DOUG_COMMIT"');
    expect(dockerfile).toContain("COPY scripts/source-offer.ts scripts/leak-names.ts tool/");
    expect(dockerfile).toContain("COPY --from=source-offer /offer/out /app/source-offer");
    expect(dockerfile).toContain("RUN rm -rf .source-offer");
  });
});
