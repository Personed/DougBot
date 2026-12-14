/**
 * Builds TALOS to run without Docker (native mode, ADR 0060 §2):
 *
 *   bun scripts/native-package.ts folders [--out <dir>]
 *       <out>/agentes/<version>/: server/ (the bundled server and the packages with WebAssembly in them,
 *       the SQLite migrations), web/ (the web app and the runner bundle), bin/,
 *       LICENSE, NOTICE and licenses/. The desktop app carries server/ and web/ from here.
 *   bun scripts/native-package.ts packages [--out <dir>] [--targets darwin-arm64,linux-x64,…]
 *       The folders, plus one package per computer, `agentes-native-<version>-<os>-<arch>.tar.gz`,
 *       each with the pinned Bun for it (install.sh's version and SHA-256), and `native.json`, which
 *       the release signs (`native.json.sig`).
 *
 * The Doug team's texts go in sealed when `.doug-texts/texts.enc` (or `--doug-texts <file>`) is one: `server/doug-team-texts.enc`,
 * opened by the server with the key TALOS's wallet relay hands it (docs/adr/doug-0063-protected-house-material.md,
 * addendum 2026-12-06). `bun scripts/doug-texts-from-image.ts` takes them from the published image. Plain texts never go in.
 *
 * The server is JavaScript and WebAssembly, so one machine builds every package: only Bun differs.
 * Needs `unzip` and `tar`. The version is apps/server/package.json's unless `--version` says.
 */
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isSealedBundle } from "../packages/engine/src/doug-team/sealed-bundle";

const ROOT = resolve(import.meta.dir, "..");

/** Packages left out of the bundle: they load WebAssembly and data files of their own, next to their code. */
export const EXTERNAL = ["libpg-query", "@resvg/resvg-wasm"];

/** Package targets, and the name of Bun's build for each (install.sh pins the same ones). */
export const TARGETS = {
  "darwin-arm64": "darwin-aarch64",
  "darwin-x64": "darwin-x64-baseline",
  "linux-x64": "linux-x64-baseline",
  "linux-arm64": "linux-aarch64",
} as const;
export type Target = keyof typeof TARGETS;

/** The Bun version install.sh pins, and the SHA-256 of its zip for each of its builds. */
export function bunPins(installSh: string): { version: string; sha256: Record<string, string> } {
  const version = /^\s*BUN_VERSION=(\S+)$/m.exec(installSh)?.[1];
  if (!version) throw new Error("install.sh pins no BUN_VERSION");
  const sha256: Record<string, string> = {};
  for (const m of installSh.matchAll(/BUN_TARGET=(\S+)\s+BUN_SHA256=([0-9a-f]{64})/g))
    sha256[m[1] as string] = m[2] as string;
  return { version, sha256 };
}

export interface NativeManifest {
  version: string;
  storage: "sqlite";
  files: Partial<Record<Target, { name: string; sha256: string; size: number }>>;
}

/** Where the sealed texts are looked for when no `--doug-texts` says, the same file the image's build takes. */
export const DOUG_TEXTS_ENC = join(ROOT, ".doug-texts/texts.enc");

/**
 * Puts the sealed Doug team texts in `server/` and says so, or says why the build has none. Only a sealed bundle goes
 * in: the folders are published as downloads and the desktop app's resources, and plain texts would be readable there.
 */
export function shipDougTexts(server: string, from = DOUG_TEXTS_ENC): string {
  if (!existsSync(from)) return `no Doug team: there is no ${from} (bun scripts/doug-texts-from-image.ts makes it)`;
  const bytes = readFileSync(from);
  if (!isSealedBundle(bytes)) throw new Error(`${from} is not a sealed Doug team bundle: only a sealed one ships`);
  cpSync(from, join(server, "doug-team-texts.enc"));
  return `Doug team texts shipped sealed (${bytes.length} bytes)`;
}

export const packageName = (version: string, target: Target) => `agentes-native-${version}-${target}.tar.gz`;

/**
 * The launcher people and services run: the package's own Bun on its server, with the package's `bin/` first on the
 * PATH. Programs put there beside it (`agent-browser`, `firecrawl-local`, ffmpeg) are the server's own: it finds them
 * there by itself too (`nativeSidecars` in apps/server/src/native.ts, `findSidecar` in /adapters).
 */
export const LAUNCHER = `#!/bin/sh
# TALOS without Docker: this package's Bun runs its server.
here=$(cd "$(dirname "$0")" && pwd -P)
PATH="$here:$PATH"
export PATH
exec "$here/../runtime/bun" "$here/../server/native.js" "$@"
`;

/** Source maps (the web app's are most of its size) and drizzle-kit's schema snapshots aren't read at run time. */
const notAtRunTime = (file: string) => file.endsWith(".map") || /[\\/]meta[\\/]\d+_snapshot\.json$/.test(file);
const runtimeOnly = { recursive: true, filter: (file: string) => !notAtRunTime(file) };

/** The entry the launcher and the desktop app run; the bundle sits one folder down, like a package's src/. */
const ENTRY = `import { main } from "./lib/native.js";

process.exit(await main(process.argv.slice(2)));
`;

function sh(command: string[], cwd = ROOT) {
  const r = Bun.spawnSync(command, { cwd, stdout: "inherit", stderr: "inherit" });
  if (r.exitCode !== 0) throw new Error(`${command.join(" ")} failed (${r.exitCode})`);
}

/** Where `name` resolves from `from`, as Node finds it: the closest node_modules up the tree. */
function packageDir(name: string, from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) throw new Error(`${name} isn't installed (from ${from})`);
  }
}

/** A package and its runtime dependencies, into `<into>/node_modules`. */
function copyPackage(name: string, from: string, into: string, done = new Set<string>()) {
  if (done.has(name)) return;
  done.add(name);
  const dir = packageDir(name, from);
  cpSync(dir, join(into, "node_modules", name), { ...runtimeOnly, dereference: true });
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
  for (const dep of Object.keys(pkg.dependencies ?? {})) copyPackage(dep, dir, into, done);
}

/** The npm package a bundled file belongs to (`…/node_modules/<name>/…`), with its folder. */
function owningPackage(file: string): { name: string; dir: string } | null {
  const parts = file.split("/");
  const at = parts.lastIndexOf("node_modules");
  if (at < 0) return null;
  const scoped = parts[at + 1]?.startsWith("@");
  const name = parts.slice(at + 1, at + (scoped ? 3 : 2)).join("/");
  return { name, dir: parts.slice(0, at + (scoped ? 3 : 2)).join("/") };
}

/** Every bundled package's license text, in `licenses/npm/<name>/`. */
function copyLicenses(inputs: string[], into: string) {
  const seen = new Map<string, string>();
  for (const input of inputs) {
    const found = owningPackage(resolve(input));
    if (found && !seen.has(found.name)) seen.set(found.name, found.dir);
  }
  for (const [name, dir] of seen) {
    const target = join(into, "npm", name);
    mkdirSync(target, { recursive: true });
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string; license?: unknown };
    const texts = new Bun.Glob("{LICEN[CS]E,LICEN[CS]E.*,COPYING,COPYING.*,NOTICE,NOTICE.*}").scanSync({ cwd: dir });
    let any = false;
    for (const file of texts) {
      cpSync(join(dir, file), join(target, file));
      any = true;
    }
    if (!any) writeFileSync(join(target, "LICENSE"), `${name}@${pkg.version ?? ""}: ${String(pkg.license ?? "")}\n`);
  }
  return seen.size;
}

/** `<out>/agentes/<version>`: everything but Bun. */
export async function buildFolders(out: string, version: string, dougTexts = DOUG_TEXTS_ENC) {
  const base = join(out, "agentes", version);
  rmSync(base, { recursive: true, force: true });
  mkdirSync(base, { recursive: true });

  sh(["bun", "run", "--filter", "@talos/web", "build"]);
  cpSync(join(ROOT, "apps/web/dist"), join(base, "web"), runtimeOnly);
  // The program that connects a computer, which every server offers for download (as the image does).
  const runner = await Bun.build({
    entrypoints: [join(ROOT, "apps/server/runner/main.ts")],
    target: "node",
    banner: "#!/usr/bin/env node",
    outdir: join(base, "web/runner"),
    naming: "agentes-runner.mjs",
    metafile: true,
  });
  if (!runner.success) throw new AggregateError(runner.logs, "the runner didn't bundle");
  // Under TALOS's name too (apps/server/runner/names.ts): a computer's update fetches the one it runs as.
  cpSync(join(base, "web/runner/agentes-runner.mjs"), join(base, "web/runner/talos-runner.mjs"));

  const server = join(base, "server");
  const built = await Bun.build({
    // The freeze watch's thread is a file of its own, loaded beside `native.js` (`startFreezeWatch`).
    entrypoints: [join(ROOT, "apps/server/src/native.ts"), join(ROOT, "apps/server/src/freeze-watch-worker.ts")],
    target: "bun",
    outdir: join(server, "lib"),
    external: EXTERNAL,
    metafile: true,
  });
  if (!built.success) throw new AggregateError(built.logs, "the server didn't bundle");
  writeFileSync(join(server, "native.js"), ENTRY);
  // Read beside the bundle, as from the packages' own folders (`../migrations`, `../assets`).
  cpSync(join(ROOT, "packages/db/migrations-sqlite"), join(server, "migrations-sqlite"), runtimeOnly);
  cpSync(join(ROOT, "packages/engine/assets"), join(server, "assets"), { recursive: true });
  console.log(shipDougTexts(server, dougTexts));
  const from = {
    "libpg-query": join(ROOT, "packages/engine"),
    "@resvg/resvg-wasm": join(ROOT, "packages/engine"),
  } as Record<string, string>;
  for (const name of EXTERNAL) copyPackage(name, from[name] ?? join(ROOT, "packages/db"), server);

  mkdirSync(join(base, "bin"));
  writeFileSync(join(base, "bin/agentes-server"), LAUNCHER);
  chmodSync(join(base, "bin/agentes-server"), 0o755);
  for (const file of ["LICENSE", "NOTICE"]) cpSync(join(ROOT, file), join(base, file));
  cpSync(join(ROOT, "apps/desktop/resources/licenses/bun"), join(base, "licenses/bun"), { recursive: true });
  const inputs = [built, runner].flatMap((r) => Object.keys(r.metafile?.inputs ?? {}));
  const licensed = copyLicenses(inputs, join(base, "licenses"));
  console.log(`${relative(ROOT, base)}: server and web built, ${licensed} bundled packages' licenses`);
  return base;
}

async function sha256(file: string) {
  return createHash("sha256")
    .update(new Uint8Array(await Bun.file(file).arrayBuffer()))
    .digest("hex");
}

/** One package per target, each with its Bun, and the manifest naming them. */
export async function buildPackages(out: string, version: string, targets: Target[], dougTexts = DOUG_TEXTS_ENC) {
  const base = await buildFolders(out, version, dougTexts);
  const { version: bunVersion, sha256: pins } = bunPins(readFileSync(join(ROOT, "install.sh"), "utf8"));
  const manifest: NativeManifest = { version, ...builtDatabase(base), files: {} };
  const work = join(out, "work");
  for (const target of targets) {
    const bunTarget = TARGETS[target];
    const pin = pins[bunTarget];
    if (!pin) throw new Error(`install.sh pins no Bun for ${bunTarget}`);
    const zip = join(work, `bun-${bunTarget}.zip`);
    if (!existsSync(zip) || (await sha256(zip)) !== pin) {
      mkdirSync(work, { recursive: true });
      const url = `https://github.com/oven-sh/bun/releases/download/bun-v${bunVersion}/bun-${bunTarget}.zip`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      await Bun.write(zip, res);
      if ((await sha256(zip)) !== pin) throw new Error(`${url} isn't the Bun install.sh pins (SHA-256)`);
    }
    rmSync(join(work, `bun-${bunTarget}`), { recursive: true, force: true });
    sh(["unzip", "-q", "-o", zip, "-d", work]);
    rmSync(join(base, "runtime"), { recursive: true, force: true });
    mkdirSync(join(base, "runtime"));
    cpSync(join(work, `bun-${bunTarget}`, "bun"), join(base, "runtime/bun"));
    chmodSync(join(base, "runtime/bun"), 0o755);
    const name = packageName(version, target);
    sh(["tar", "-czf", join(out, name), "-C", out, `agentes/${version}`]);
    manifest.files[target] = { name, sha256: await sha256(join(out, name)), size: statSync(join(out, name)).size };
    console.log(`${name}: ${(statSync(join(out, name)).size / 1e6).toFixed(1)} MB`);
  }
  rmSync(join(base, "runtime"), { recursive: true, force: true });
  writeFileSync(join(out, "native.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** The built server's storage, as it says it itself (so it runs). */
function builtDatabase(base: string): { storage: "sqlite" } {
  const r = Bun.spawnSync(["bun", join(base, "server/native.js"), "version"], { stdout: "pipe", stderr: "inherit" });
  const said = r.exitCode === 0 ? (JSON.parse(r.stdout.toString()) as { storage?: unknown }) : {};
  if (said.storage !== "sqlite") throw new Error("the built server doesn't say SQLite storage");
  return { storage: "sqlite" };
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      out: { type: "string" },
      version: { type: "string" },
      targets: { type: "string" },
      "doug-texts": { type: "string" },
    },
  });
  const out = resolve(values.out ?? join(ROOT, "dist/native"));
  const version =
    values.version ??
    (JSON.parse(readFileSync(join(ROOT, "apps/server/package.json"), "utf8")) as { version: string }).version;
  const dougTexts = values["doug-texts"] ? resolve(values["doug-texts"]) : DOUG_TEXTS_ENC;
  const command = positionals[0] ?? "packages";
  if (command === "folders") await buildFolders(out, version, dougTexts);
  else if (command === "packages") {
    const targets = (values.targets?.split(",") ?? Object.keys(TARGETS)) as Target[];
    for (const t of targets)
      if (!(t in TARGETS)) throw new Error(`unknown target ${t}: ${Object.keys(TARGETS).join(", ")}`);
    console.log(JSON.stringify(await buildPackages(out, version, targets, dougTexts), null, 2));
  } else
    throw new Error(
      "usage: bun scripts/native-package.ts folders|packages [--out <dir>] [--version <v>] [--targets …] [--doug-texts <file>]",
    );
}
