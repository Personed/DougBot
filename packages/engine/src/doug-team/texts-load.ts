import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isSealedBundle, openHouseBundle } from "./sealed-bundle";
import { bodyOf, type DougTeamTexts, safeSkillFilePath, textsOfBundle } from "./texts";

/**
 * The texts the image carries when it was built with them (docs/adr/doug-0063-protected-house-material.md, addendum
 * 2026-12-03; `scripts/doug-team-image.ts`): outside the code tree, the web app and `FILES_DIR`, so no route serves it.
 */
export const BUNDLED_DOUG_TEAM_TEXTS = "/usr/local/share/talos/doug-team-texts.json";

/**
 * The same texts sealed (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): an image built with a sealing
 * key carries this instead, opened only in memory with `DOUG_TEAM_TEXTS_KEY` or the wallet relay's unlock.
 */
export const BUNDLED_DOUG_TEAM_TEXTS_ENC = "/usr/local/share/talos/doug-team-texts.enc";

/**
 * The sealed texts a server without Docker carries (docs/adr/doug-0063-protected-house-material.md, addendum
 * 2026-12-06): `scripts/native-package.ts` puts them in its `server/` folder, beside `lib/`, where the bundle reads its
 * migrations and assets. The desktop app's own server and the native packages have no `/usr/local/share/talos`.
 */
export const SHIPPED_DOUG_TEAM_TEXTS_ENC = fileURLToPath(new URL("../doug-team-texts.enc", import.meta.url));

/**
 * Where this server reads the texts from: what `DOUG_TEAM_TEXTS` says, nowhere when it says `off`, and without it the
 * file the image carries, the sealed one first, then the sealed one a server without Docker carries.
 */
export function dougTeamTextsSource(
  configured: string | undefined,
  bundled = BUNDLED_DOUG_TEAM_TEXTS,
  bundledEnc = BUNDLED_DOUG_TEAM_TEXTS_ENC,
  shippedEnc: string | null = SHIPPED_DOUG_TEAM_TEXTS_ENC,
) {
  const own = configured?.trim();
  if (own) return own.toLowerCase() === "off" ? null : own;
  if (existsSync(bundledEnc)) return bundledEnc;
  if (shippedEnc && existsSync(shippedEnc)) return shippedEnc;
  return existsSync(bundled) ? bundled : null;
}

/** The error a sealed bundle gives when this server has no key to open it: the boot may ask the relay for one. */
export class SealedTextsNeedKeyError extends Error {
  constructor() {
    super(
      "The Doug team's texts are an encrypted house craft bundle: opening it requires DOUG_TEAM_TEXTS_KEY or a relay unlock key",
    );
    this.name = "SealedTextsNeedKeyError";
  }
}

export interface LoadDougTeamTextsOptions {
  /** Bearer token for an `https://` source (`DOUG_TEAM_TEXTS_TOKEN`). */
  token?: string;
  /** The key a sealed bundle opens with (`DOUG_TEAM_TEXTS_KEY`). */
  key?: string;
  /** Asked for the key when a sealed bundle came and `key` is unset: TALOS's wallet relay's `craft/unlock`. */
  relayUnlock?: () => Promise<string | null>;
  fetch?: typeof fetch;
}

/**
 * Where the server gets the Doug team's texts at boot (`DOUG_TEAM_TEXTS`, docs/adr/doug-0063-protected-house-material.md
 * §5): an `https://` address answering the bundle as JSON (`{ "agents": {handle: text}, "skills": {slug: text} }`, read
 * with `DOUG_TEAM_TEXTS_TOKEN` as a bearer token, the way a private repository's raw file is), a `.json` file of that
 * bundle, or a folder laid out as the material is (`agents/<handle>.md`, `skills/<slug>/SKILL.md`). The text of a file
 * is its body: a frontmatter, when there is one, is the roster's and is left out. An address or a file may also answer
 * the bundle sealed (`.enc`, docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md), opened here in memory with
 * `key` or what `relayUnlock` gives; without either it is `SealedTextsNeedKeyError`.
 */
export async function loadDougTeamTexts(
  source: string,
  options: LoadDougTeamTextsOptions = {},
): Promise<DougTeamTexts> {
  if (/^https:\/\//i.test(source)) {
    const res = await (options.fetch ?? fetch)(source, {
      headers: {
        accept: "application/json, application/octet-stream",
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`The Doug team's texts answered ${res.status}`);
    return dougTeamTextsOfBytes(new Uint8Array(await res.arrayBuffer()), options);
  }
  if (!existsSync(source)) throw new Error("The Doug team's texts are not where DOUG_TEAM_TEXTS says");
  if (statSync(source).isFile()) return dougTeamTextsOfBytes(readFileSync(source), options);
  return textsOfFolder(source);
}

/**
 * A file's or an answer's bytes: a sealed bundle opened with its key, else the bundle as JSON. Also what a server with
 * no texts of its own opens once TALOS's wallet relay sent it the sealed bundle (`craft/bundle`, doug-0136 addendum
 * 2026-12-06).
 */
export async function dougTeamTextsOfBytes(
  bytes: Uint8Array,
  options: LoadDougTeamTextsOptions,
): Promise<DougTeamTexts> {
  if (isSealedBundle(bytes)) {
    const key = options.key?.trim() || (await options.relayUnlock?.())?.trim();
    if (!key) throw new SealedTextsNeedKeyError();
    return openHouseBundle(bytes, key);
  }
  return textsOfBundle(JSON.parse(Buffer.from(bytes).toString("utf8")));
}

/** A skill's other files that are text the model may read: its references and notes. */
const SKILL_FILE = /\.(md|txt|json)$/i;

/** Every file under `dir`, as paths relative to it with `/` between parts. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true, recursive: true }))
    if (d.isFile()) out.push(relative(dir, join(d.parentPath, d.name)).split(sep).join("/"));
  return out.sort();
}

/** The texts of a folder laid out as the material is; a skill's other text files become its `skillFiles`. */
export function textsOfFolder(dir: string): DougTeamTexts {
  const agents: Record<string, string> = {};
  const skills: Record<string, string> = {};
  const skillFiles: Record<string, Record<string, string>> = {};
  const agentsDir = join(dir, "agents");
  if (existsSync(agentsDir))
    for (const f of readdirSync(agentsDir))
      if (f.endsWith(".md")) agents[f.slice(0, -3)] = bodyOf(readFileSync(join(agentsDir, f), "utf8"));
  const skillsDir = join(dir, "skills");
  if (existsSync(skillsDir))
    for (const d of readdirSync(skillsDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const folder = join(skillsDir, d.name);
      const file = join(folder, "SKILL.md");
      if (!existsSync(file)) continue;
      skills[d.name] = bodyOf(readFileSync(file, "utf8"));
      const files: Record<string, string> = {};
      for (const path of filesUnder(folder))
        if (path !== "SKILL.md" && SKILL_FILE.test(path) && safeSkillFilePath(path))
          files[path] = readFileSync(join(folder, path), "utf8").replace(/\r\n?/g, "\n");
      if (Object.keys(files).length > 0) skillFiles[d.name] = files;
    }
  return Object.keys(skillFiles).length > 0 ? { agents, skills, skillFiles } : { agents, skills };
}
