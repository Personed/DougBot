/**
 * The image's half of the Doug team's texts (docs/adr/doug-0063-protected-house-material.md, addendum 2026-12-03):
 *
 *   bun packages/engine/scripts/doug-team-image.ts <in> <out>   the build: `<in>/texts.json` into `<out>`
 *   bun packages/engine/scripts/doug-team-image.ts --check      the same verdict on a bundle from stdin
 *
 * The published image is public, so it only takes a bundle the cleaning made for it: marked with the cleaning's
 * version and the SHA-256 of its content, without the skills whose authorship is in doubt and without the lines the
 * cleaning replaces, with a text for every other template and house skill of the roster. Anything else (no file, a
 * broken or incomplete one, the original) leaves the image without the team: the build says why and goes on. What it
 * prints names files and rules, never the text. `<in>` is removed from the code tree either way, and `<out>` gets
 * `doug-team-texts.status`, the verdict in one line, beside `doug-team-texts.json` when it was taken.
 *
 * Sealed (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): a `<in>/texts.enc` already sealed
 * (`doug-team-seal.ts`) goes in as `doug-team-texts.enc` without being opened, and is preferred to a `texts.json`; with
 * `DOUG_TEAM_SEAL_KEY` set, an accepted `texts.json` is sealed into `doug-team-texts.enc` and never written readable.
 *
 * Runs before anything is installed: Node's modules, `texts.ts` and `sealed-bundle.ts` only.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSealedBundle, sealHouseBundle } from "../src/doug-team/sealed-bundle";
import { safeSkillFilePath, textsOfBundle } from "../src/doug-team/texts";

const ROSTER = join(import.meta.dir, "../src/doug-team");

export const CLEANING_VERSION = 1;

export interface ImageRules {
  /** House skills kept out of the public image while their authorship is in doubt. */
  withheld: readonly string[];
  /** SHA-256 of those skills' texts, white space collapsed: refused under any name. */
  textHashes: ReadonlySet<string>;
  /** SHA-256 of the lines the cleaning replaces, white space collapsed: a bundle that holds one wasn't cleaned. */
  lineHashes: ReadonlySet<string>;
}

export const IMAGE_RULES: ImageRules = {
  // The five once held back here are the owner's own texts (confirmed 2026-12-04): none is withheld now.
  withheld: [],
  textHashes: new Set(),
  lineHashes: new Set([
    "3dad79dd13a92ed5e9642184a7cbbc2f43bd23f4492d665c717be419cdb34f78",
    "b76e5e26ec0a14eeb0f3a72c8f73e5abdf1a5380a9c374693c6407a37e6dadd6",
    "d6a50356dbd4febd6ddbeb069808511519c7d8b682e5d49dc17732fd05e529bd",
    "2c77ba594c991cf67decb895b2d7dcb64dfd311e8fcd88a394a230b314be6a05",
    "bbb87dfd85b081e742f61e54a29898b9256c22c6c0c622a983aaa3a273ba8fee",
  ]),
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
export const normalized = (text: string) => text.replace(/\s+/g, " ").trim();
export const hashOf = (text: string) => sha256(normalized(text));

type Bundle = {
  agents: Record<string, string>;
  skills: Record<string, string>;
  skillFiles?: Record<string, Record<string, string>>;
};

/** The content's SHA-256 as the cleaning marks it: each text under its kind and name, in name order. */
export function contentDigest(bundle: Bundle) {
  const hash = createHash("sha256");
  for (const kind of ["agents", "skills"] as const)
    for (const name of Object.keys(bundle[kind]).sort()) hash.update(`${kind}/${name}\0${bundle[kind][name]}\0`);
  if (bundle.skillFiles) {
    for (const slug of Object.keys(bundle.skillFiles).sort()) {
      const files = bundle.skillFiles[slug];
      if (!files) continue;
      for (const path of Object.keys(files).sort()) hash.update(`skillFiles/${slug}/${path}\0${files[path]}\0`);
    }
  }
  return hash.digest("hex");
}

function rosterOf(roster: string) {
  const agents = readdirSync(join(roster, "agents"))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3));
  const skills = readdirSync(join(roster, "skills"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  return { agents, skills };
}

/** The roster's templates and house skills that have no text in the bundle. */
export function missingTexts(bundle: unknown, roster = ROSTER) {
  const texts = textsOfBundle(bundle);
  const all = rosterOf(roster);
  return [
    ...all.agents.filter((a) => !texts.agents[a]).map((a) => `agents/${a}`),
    ...all.skills.filter((s) => !texts.skills[s]).map((s) => `skills/${s}`),
  ].sort();
}

const isTexts = (v: unknown): v is Record<string, string> =>
  Boolean(v) &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.values(v as object).every((s) => typeof s === "string");

/** Why a bundle can't go into the public image, or null when it can. */
export function refusalOf(raw: string, roster = ROSTER, rules = IMAGE_RULES): string | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // The parser's message quotes the file: it never reaches a build's log.
    return "the file is not JSON";
  }
  const { agents, skills, skillFiles, cleaned, ...rest } = (value ?? {}) as Record<string, unknown>;
  if (!isTexts(agents) || !isTexts(skills) || Object.keys(rest).length > 0)
    return "the file is not a bundle of the texts ({ agents, skills, cleaned })";
  let validSkillFiles: Record<string, Record<string, string>> | undefined;
  if (skillFiles !== undefined && skillFiles !== null) {
    if (typeof skillFiles !== "object" || Array.isArray(skillFiles))
      return "the file is not a bundle of the texts ({ agents, skills, cleaned })";
    validSkillFiles = {};
    for (const [slug, files] of Object.entries(skillFiles as Record<string, unknown>)) {
      if (!isTexts(files)) return "the file is not a bundle of the texts ({ agents, skills, cleaned })";
      for (const [path, text] of Object.entries(files)) {
        if (!safeSkillFilePath(path)) return `skills/${slug}/${path} has an unsafe path`;
        if (text.split("\n").some((line) => rules.lineHashes.has(hashOf(line))))
          return `skills/${slug}/${path} holds a line the cleaning replaces`;
      }
      validSkillFiles[slug] = files;
    }
  }
  const bundle = { agents, skills };
  const held = rules.withheld.filter((s) => s in skills);
  if (held.length) return `it holds skills kept out of the public image: ${held.join(", ")}`;
  for (const [kind, texts] of Object.entries(bundle))
    for (const [name, text] of Object.entries(texts)) {
      const body = textsOfBundle({ agents: { it: text }, skills: {} }).agents.it ?? "";
      if (rules.textHashes.has(hashOf(body))) return `${kind}/${name} is a text kept out of the public image`;
      if (text.split("\n").some((line) => rules.lineHashes.has(hashOf(line))))
        return `${kind}/${name} holds a line the cleaning replaces`;
    }
  const mark = cleaned as { version?: unknown; sha256?: unknown } | undefined;
  if (!mark) return "it has no mark of the cleaning (`cleaned`): the original is never published";
  if (mark.version !== CLEANING_VERSION) return `it was cleaned by another version (this one is ${CLEANING_VERSION})`;
  const digestBundle: Bundle = validSkillFiles ? { ...bundle, skillFiles: validSkillFiles } : bundle;
  if (mark.sha256 !== contentDigest(digestBundle))
    return "its content is not what the cleaning marked (changed or cut)";
  const missing = missingTexts(bundle, roster).filter((m) => !rules.withheld.some((s) => m === `skills/${s}`));
  if (missing.length) return `it lacks the text of: ${missing.join(", ")}`;
  return null;
}

const WITHOUT = "WARNING: doug team: this image goes WITHOUT the Doug team";

const SEALED = "doug team: this image carries its sealed texts";

/** Writes a file of the image's texts, readable by the server's user. */
function place(target: string, bytes: string | Uint8Array) {
  writeFileSync(target, bytes);
  chmodSync(target, 0o644);
}

/**
 * Moves the context's bundle out of the code tree. Never throws on a bad file: the image goes without it. `sealKey`
 * (`DOUG_TEAM_SEAL_KEY`) seals an accepted plain bundle instead of carrying it readable.
 */
export function takeTexts(
  input: string,
  out: string,
  roster = ROSTER,
  rules = IMAGE_RULES,
  sealKey = process.env.DOUG_TEAM_SEAL_KEY,
) {
  mkdirSync(out, { recursive: true });
  chmodSync(out, 0o755);
  const file = join(input, "texts.json");
  const sealedFile = join(input, "texts.enc");
  let carried = false;
  let verdict = `${WITHOUT}: no texts in the context (.doug-texts/texts.json)`;
  let reading = ".doug-texts/texts.json";
  try {
    if (existsSync(sealedFile)) {
      reading = ".doug-texts/texts.enc";
      const bytes = readFileSync(sealedFile);
      if (!isSealedBundle(bytes)) verdict = `${WITHOUT}: .doug-texts/texts.enc refused: it is not a sealed bundle`;
      else {
        place(join(out, "doug-team-texts.enc"), bytes);
        carried = true;
        verdict = SEALED;
      }
    } else if (existsSync(file)) {
      const raw = readFileSync(file, "utf8");
      const refusal = refusalOf(raw, roster, rules);
      if (refusal) verdict = `${WITHOUT}: .doug-texts/texts.json refused: ${refusal}`;
      else if (sealKey?.trim()) {
        place(join(out, "doug-team-texts.enc"), sealHouseBundle(textsOfBundle(JSON.parse(raw)), sealKey));
        carried = true;
        verdict = SEALED;
      } else {
        place(join(out, "doug-team-texts.json"), raw);
        carried = true;
        verdict = "doug team: this image carries its texts";
      }
    }
  } catch (error) {
    // A system error's code only: no path of the file's content can come with it.
    verdict = `${WITHOUT}: ${reading} could not be read (${(error as { code?: string }).code ?? "error"})`;
  }
  rmSync(input, { recursive: true, force: true });
  const status = join(out, "doug-team-texts.status");
  writeFileSync(status, `${verdict}\n`);
  chmodSync(status, 0o644);
  return { carried, verdict };
}

if (import.meta.main) {
  const [input, out] = process.argv.slice(2);
  if (input === "--check") {
    const bytes = new Uint8Array(await Bun.stdin.arrayBuffer());
    if (isSealedBundle(bytes)) {
      console.log("accepted (sealed)");
      process.exit(0);
    }
    const refusal = refusalOf(Buffer.from(bytes).toString("utf8"));
    console.log(refusal ? `refused: ${refusal}` : "accepted");
    process.exit(refusal ? 3 : 0);
  }
  if (!input || !out) {
    console.error("usage: bun packages/engine/scripts/doug-team-image.ts <in> <out> | --check");
    process.exit(2);
  }
  console.log(takeTexts(input, out).verdict);
}
