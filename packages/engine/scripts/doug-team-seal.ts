/**
 * Seals the Doug team's texts for an image or a server that should not hold them readable
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md):
 *
 *   bun packages/engine/scripts/doug-team-seal.ts seal <in.json|folder> <out.enc> [--key <key>]
 *   bun packages/engine/scripts/doug-team-seal.ts verify <in.enc> [--key <key>]
 *
 * The key is `--key`, else `DOUG_TEAM_TEXTS_KEY`. `verify` opens the bundle in memory and prints only counts and the
 * roster's templates and house skills it has no text for, never a word of the content. Neither prints the key.
 */
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { openHouseBundle, sealHouseBundle } from "../src/doug-team/sealed-bundle";
import { textsOfBundle } from "../src/doug-team/texts";
import { textsOfFolder } from "../src/doug-team/texts-load";
import { missingTexts } from "./doug-team-image";

const USAGE =
  "usage: bun packages/engine/scripts/doug-team-seal.ts seal <in.json|folder> <out.enc> [--key <key>]\n" +
  "       bun packages/engine/scripts/doug-team-seal.ts verify <in.enc> [--key <key>]";

/** The command's arguments with `--key` taken out, and the key from it or the environment. */
export function parseSealArgs(argv: readonly string[], env: Record<string, string | undefined> = process.env) {
  const rest: string[] = [];
  let key: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--key") key = argv[++i];
    else if (a.startsWith("--key=")) key = a.slice("--key=".length);
    else rest.push(a);
  }
  return { args: rest, key: key?.trim() || env.DOUG_TEAM_TEXTS_KEY?.trim() || undefined };
}

/** Reads a bundle (`.json`) or a folder laid out as the material, seals it and writes it readable by the server's user. */
export function sealFile(input: string, out: string, key: string) {
  if (!existsSync(input)) throw new Error(`nothing at ${input}`);
  const texts = statSync(input).isDirectory()
    ? textsOfFolder(input)
    : textsOfBundle(JSON.parse(readFileSync(input, "utf8")));
  writeFileSync(out, sealHouseBundle(texts, key));
  chmodSync(out, 0o644);
  return counts(texts);
}

/** What a sealed file holds, in numbers, and what of the roster it lacks; never the content. */
export function verifyFile(input: string, key: string, roster?: string) {
  const texts = openHouseBundle(readFileSync(input), key);
  return { ...counts(texts), missing: missingTexts(texts, roster) };
}

function counts(texts: ReturnType<typeof textsOfBundle>) {
  return {
    agents: Object.keys(texts.agents).length,
    skills: Object.keys(texts.skills).length,
    skillFiles: Object.values(texts.skillFiles ?? {}).reduce((n, files) => n + Object.keys(files).length, 0),
  };
}

if (import.meta.main) {
  const { args, key } = parseSealArgs(process.argv.slice(2));
  const [command, input, out] = args;
  if (!key) {
    console.error("no key: pass --key or set DOUG_TEAM_TEXTS_KEY");
    process.exit(2);
  }
  try {
    if (command === "seal" && input && out) {
      const c = sealFile(input, out, key);
      console.log(`sealed: ${c.agents} templates, ${c.skills} house skills, ${c.skillFiles} skill files -> ${out}`);
    } else if (command === "verify" && input) {
      const c = verifyFile(input, key);
      console.log(`opened: ${c.agents} templates, ${c.skills} house skills, ${c.skillFiles} skill files`);
      console.log(c.missing.length ? `missing: ${c.missing.join(", ")}` : "missing: none");
      process.exit(c.missing.length ? 3 : 0);
    } else {
      console.error(USAGE);
      process.exit(2);
    }
  } catch (error) {
    // The sealed format's errors and the file system's codes never carry the content; JSON's parser quotes it.
    const e = error as { name?: string; code?: string; message?: string };
    const own = e.name === "SealedBundleError" || /^(nothing at |The Doug team's texts )/.test(e.message ?? "");
    const said = own ? e.message : e.code ? `error ${e.code}` : "not a bundle of the texts";
    console.error(`failed: ${said}`);
    process.exit(1);
  }
}
