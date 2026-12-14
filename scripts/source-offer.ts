/**
 * Builds the source archive a server offers its users (AGPL-3.0 section 13, docs/adr/doug-0125-source-offer.md).
 *
 *   bun scripts/source-offer.ts --in .source-offer --out source-offer --commit <DOUG_COMMIT>
 *
 * `<in>/commit.tar` is `git archive --format=tar <commit>`, made where git is, before the image's build: the build's
 * context has no `.git`, and packing the context's files would take whatever sits untracked in that checkout. Git's
 * archive holds the commit's own files and names the commit in its first header. Here the forbidden paths are left
 * out, what stays is searched for keys, house texts and denied names (a finding fails the build), and the result is `talos-source-<commit>.tar.gz`
 * with its SHA-256 and `source-offer.json`, which the server reads. With no export, `<out>` stays empty.
 *
 * Runs in the build stage of the Dockerfile with nothing installed: Node's modules, GNU tar and gzip only.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exemptFromNames, namesIn } from "./leak-names";

/** The top-level entries that go in: what building, running and changing this server takes, and its terms. */
export const INCLUDED = [
  ".dockerignore",
  ".editorconfig",
  ".gitattributes",
  ".gitignore",
  ".gitleaks.toml",
  ".source-offer",
  "CLA.md",
  "CODE_OF_CONDUCT.md",
  "COMMERCIAL.md",
  "CONTRIBUTING.md",
  "Dockerfile",
  "LICENSE",
  "NOTICE",
  "README.md",
  "SECURITY.md",
  "SELF_HOSTING.md",
  "SUPPORT.md",
  "TRADEMARKS.md",
  "apps",
  "biome.json",
  "bun.lock",
  "bunfig.toml",
  "clients",
  "deploy",
  "docker-compose.yml",
  "docs",
  "install.sh",
  "package.json",
  "packages",
  "patches",
  "scripts",
  "tsconfig.base.json",
];

/**
 * The top-level entries that stay out: the repository's own workings (CI, coding agents' notes, the sync notes) and
 * the example env file, which `bun run docs:env` writes again. A new top-level entry belongs to one of the two lists
 * (a test holds it); one in neither stays out.
 */
export const LEFT_OUT = [".claude", ".env.example", ".github", ".impeccable", "AGENTS.md", "CLAUDE.md", "SYNC-DOUG.md"];

/** Folders left out wherever the lists above would let them in: the phone's design boards, drawn with sample data. */
const LEFT_OUT_FOLDERS = ["apps/mobile/prancha/", "apps/mobile/prancha-src/"];

/** Of `clients/`, only the workspace's two files and the example: any other folder is one customer's. */
const CLIENTS_KEPT = new Set(["000-exemplo", "package.json", "tsconfig.json"]);

const FORBIDDEN_FOLDERS = new Set([
  ".git",
  ".vault",
  ".data",
  ".cache",
  ".turbo",
  ".expo",
  "__pycache__",
  "coverage",
  "dist",
  "node_modules",
  "doug-texts",
]);

const ANDROID_OUTPUT = /(^|\/)android\/(build|\.gradle|\.kotlin|\.cxx)\//;

const FORBIDDEN_FILES = [
  /^\.env($|\.)/,
  /\.env$/,
  /\.(pem|key|p8|p12|pfx|jks|keystore|crt|cer|der|mobileprovision|asc|gpg|kdbx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)($|\.)/,
  /^(credentials|google-services|service-account[\w-]*)\.json$/i,
  /^GoogleService-Info\.plist$/i,
  // The Doug team's texts, readable or sealed (docs/adr/doug-0063, doug-0136): never in the source offered.
  /^doug[\w-]*texts?[\w-]*\.(json|enc)$/i,
  /^texts\.enc$/i,
  /\.(log|dump|tsbuildinfo|pyc|class)$/,
  /\.(js|mjs|cjs|css|ts)\.map$/,
  /^\.DS_Store$/,
];

/** Why a path of the commit (`apps/server/src/main.ts`) stays out of the archive; null when it goes in. */
export function leftOut(path: string): string | null {
  const parts = path.split("/");
  const top = parts[0] as string;
  if (!INCLUDED.includes(top)) return "not part of the source offered";
  if (LEFT_OUT_FOLDERS.some((folder) => path.startsWith(folder))) return "design boards";
  if (top === "clients" && parts.length > 1 && !CLIENTS_KEPT.has(parts[1] as string)) return "a client's folder";
  if (parts.slice(0, -1).some((p) => FORBIDDEN_FOLDERS.has(p))) return "forbidden folder";
  // What Gradle writes beside an Android module, should it ever be committed: caches that name the machine.
  if (ANDROID_OUTPUT.test(path)) return "build output";
  if (FORBIDDEN_FILES.some((re) => re.test(parts.at(-1) as string))) return "forbidden file";
  return null;
}

/** Keys in their makers' formats, and private keys with a body. */
const SECRETS: readonly [string, RegExp][] = [
  ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY(?: BLOCK)?-----(?:\s|\\n|\\r)*[A-Za-z0-9+/=]{40,}/g],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/g],
  ["Anthropic key", /\bsk-ant-(?:api|oat|admin)\d{2}-[A-Za-z0-9_-]{80,}/g],
  ["OpenAI-style key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,}/g],
  ["OpenRouter key", /\bsk-or-v1-[a-f0-9]{64}/g],
  ["Slack token", /\bxox[abprs]-\d{8,}-[A-Za-z0-9-]{20,}/g],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["Google client secret", /\bGOCSPX-[A-Za-z0-9_-]{28}\b/g],
  ["Stripe live key", /\b[sr]k_live_[A-Za-z0-9]{24,}/g],
  ["Telegram bot token", /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g],
  ["Resend key", /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{24}\b/g],
  ["npm token", /\bnpm_[A-Za-z0-9]{36}\b/g],
];

/**
 * Made-up keys that tests of key detection, redaction and masking need, each read by a person and named here by the
 * first 16 hex digits of its SHA-256. A new one fails until it is read and listed: never list a key that ever worked.
 */
export const KNOWN_FIXTURES = new Set([
  "25d8aa0b887cae71", // the made-up sk-ant- key of the T3 Code runner's redaction test
  "1a5d44a2dca19669", // AWS's documented example access key
  "3c4df0d01486f40e",
  "6d6f4cba8ce207fe",
  "81d226820cde74d7",
  "84f779eff6ae79ca",
  "8841c2397d5af201", // the made-up ghp_ token of the local-apps masking test
  "97f768523f3c86bb", // the made-up sk-ant- key of the marketplace sync test
  "b8fc5f6fe63537cd",
  "dc983026fd00bc2e",
]);

export interface Finding {
  kind: string;
  line: number;
  /** First 16 hex digits of the value's SHA-256: the value itself is never printed. */
  fingerprint: string;
}

/** The keys a file's bytes hold that are no known fixture. */
export function secretsIn(bytes: Buffer): Finding[] {
  // latin1 keeps every byte as one character, so a binary file is searched like any other.
  const text = bytes.toString("latin1");
  const found: Finding[] = [];
  for (const [kind, re] of SECRETS)
    for (const match of text.matchAll(re)) {
      const fingerprint = createHash("sha256").update(match[0], "latin1").digest("hex").slice(0, 16);
      if (KNOWN_FIXTURES.has(fingerprint)) continue;
      found.push({ kind, line: text.slice(0, match.index).split("\n").length, fingerprint });
    }
  return found;
}

/**
 * The names the repository may not carry, in a file's path or text, each by its hash (`leak-names.ts`: the same list
 * and the same exemptions as the repository's guard). A binary file holds no words to read.
 */
export function clientNames(
  path: string,
  bytes: Buffer,
  cache?: Map<string, string>,
  denied?: ReadonlySet<string>,
): string[] {
  const found = namesIn(path, path, cache, denied);
  if (!exemptFromNames(path) && !bytes.includes(0)) found.push(...namesIn(path, bytes.toString("utf8"), cache, denied));
  return [...new Set(found)].map((leak) => leak.slice(0, 22));
}

/**
 * Whether a file carries the Doug team's material, which this repository never holds
 * (docs/adr/doug-0063-protected-house-material.md §5): a roster file with a text after its frontmatter.
 */
export function carriesHouseText(path: string, bytes: Buffer): boolean {
  if (!/^packages\/engine\/src\/doug-team\/(agents\/[^/]+\.md|skills\/.+\.md)$/.test(path)) return false;
  const text = bytes.toString("utf8");
  const frontmatter = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  return text.slice(frontmatter?.[0].length ?? 0).trim() !== "";
}

/** The commit and its time, from the header `git archive` writes first. */
export function readExportHeader(tar: string): { commit: string; time: number } {
  const head = Buffer.alloc(1024);
  const fd = openSync(tar, "r");
  try {
    readSync(fd, head, 0, 1024, 0);
  } finally {
    closeSync(fd);
  }
  const commit = /^\d+ comment=([0-9a-f]{40})\n/.exec(head.toString("latin1", 512, 1024))?.[1];
  // Byte 156 is the entry's type: `g`, a pax global header.
  if (head[156] !== "g".charCodeAt(0) || !commit)
    throw new Error("commit.tar is not `git archive --format=tar <commit>`: it names no commit");
  return { commit, time: Number.parseInt(head.toString("latin1", 136, 147), 8) };
}

export const archiveName = (commit: string) => `talos-source-${commit.slice(0, 12)}.tar.gz`;

function run(command: string[]) {
  const done = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
  if (done.exitCode !== 0) throw new Error(`${command[0]} failed: ${done.stderr.toString().slice(0, 2000)}`);
  return done.stdout.toString();
}

function* filesUnder(root: string, prefix = ""): Generator<{ path: string; regular: boolean }> {
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* filesUnder(root, path);
    else yield { path, regular: entry.isFile() };
  }
}

const rebuildNotes = (commit: string, date: string) => `# Source of this server

TALOS, licensed AGPL-3.0-only (LICENSE, with the term in NOTICE). This is the source of the commit the server that
offered it was built from.

commit: ${commit}
date: ${date}

## Build it

    bun install --frozen-lockfile
    bun run --filter '@talos/web' build
    docker build --build-arg DOUG_COMMIT=${commit} -t talos .

Self-hosting: SELF_HOSTING.md. To offer your modified version's source, commit your changes in a git repository of
yours and export that commit before the build (docs/adr/doug-0125-source-offer.md).

## Not in this archive

The repository's own workings (CI, coding agents' notes, design boards), env files, keys and certificates, other
customers' folders under clients/, and the house team's texts, which the server reads from outside its code
(docs/adr/doug-0063-protected-house-material.md).
`;

export interface Built {
  commit: string;
  file: string;
  sha256: string;
  bytes: number;
  files: number;
  /** What stayed out, by reason. */
  leftOut: Record<string, string[]>;
}

export async function buildSourceOffer(options: {
  input: string;
  out: string;
  commit: string;
  /** More denied words, by hash, than `leak-names.ts` has (a test's made-up one). */
  denied?: ReadonlySet<string>;
}): Promise<Built | null> {
  const out = resolve(options.out);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const exported = resolve(options.input, "commit.tar");
  if (!existsSync(exported)) {
    console.log("source offer: no commit.tar, this image carries no source archive");
    return null;
  }
  if (!options.commit) {
    console.warn("source offer: no DOUG_COMMIT, this image carries no source archive");
    return null;
  }
  const { commit, time } = readExportHeader(exported);
  if (commit !== options.commit)
    throw new Error(`source offer: commit.tar is of ${commit}, the image is of ${options.commit}`);

  const work = mkdtempSync(join(tmpdir(), "source-offer-"));
  try {
    const name = archiveName(commit);
    const folder = name.replace(/\.tar\.gz$/, "");
    const tree = join(work, folder);
    mkdirSync(tree);
    run(["tar", "-xf", exported, "-C", tree]);

    const dropped: Record<string, string[]> = {};
    const problems: string[] = [];
    const seen = new Map<string, string>();
    let files = 0;
    for (const { path, regular } of [...filesUnder(tree)]) {
      const why = leftOut(path);
      if (why) {
        dropped[why] ??= [];
        dropped[why].push(path);
        rmSync(join(tree, path), { force: true });
        continue;
      }
      // A link could point at anything on the machine that unpacks it.
      if (!regular) {
        problems.push(`${path}: not a regular file`);
        continue;
      }
      const bytes = readFileSync(join(tree, path));
      for (const f of secretsIn(bytes)) problems.push(`${path}:${f.line}: ${f.kind} (${f.fingerprint})`);
      if (carriesHouseText(path, bytes)) problems.push(`${path}: the house team's text`);
      for (const leak of clientNames(path, bytes, seen, options.denied))
        problems.push(`${path}: a denied name (${leak})`);
      files += 1;
    }
    if (problems.length)
      throw new Error(`source offer: refused, remove these (a made-up key may be listed):\n${problems.join("\n")}`);
    // Folders emptied by the filter leave with it.
    run(["find", tree, "-mindepth", "1", "-type", "d", "-empty", "-delete"]);
    writeFileSync(join(tree, "SOURCE-OFFER.md"), rebuildNotes(commit, new Date(time * 1000).toISOString()));

    // The same commit gives the same bytes: names in order, the commit's time, no owner, no time in gzip's header.
    const archive = join(out, name);
    run([
      "tar",
      "--sort=name",
      `--mtime=@${time}`,
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "--mode=u+rw,go=rX",
      "--format=gnu",
      "--use-compress-program=gzip -9 -n",
      "-cf",
      archive,
      "-C",
      work,
      folder,
    ]);
    const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
    const bytes = statSync(archive).size;
    writeFileSync(`${archive}.sha256`, `${sha256}  ${name}\n`);
    writeFileSync(join(out, "source-offer.json"), `${JSON.stringify({ commit, file: name, sha256, bytes })}\n`);
    return { commit, file: name, sha256, bytes, files, leftOut: dropped };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const arg = (name: string) => {
    const at = process.argv.indexOf(`--${name}`);
    return at > 0 ? (process.argv[at + 1] ?? "") : "";
  };
  try {
    const built = await buildSourceOffer({
      input: arg("in") || ".source-offer",
      out: arg("out") || "source-offer",
      commit: arg("commit"),
    });
    if (built) {
      console.log(`source offer: ${built.file}, ${built.files} files, ${built.bytes} bytes, sha256 ${built.sha256}`);
      for (const [why, paths] of Object.entries(built.leftOut)) console.log(`  left out (${why}): ${paths.length}`);
      for (const path of built.leftOut["a client's folder"] ?? []) console.warn(`  a client's file left out: ${path}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
