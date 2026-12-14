/**
 * Takes the Doug team's sealed texts out of the published image, for a build without Docker (the desktop app's own
 * server and the native packages, docs/adr/doug-0063-protected-house-material.md, addendum 2026-12-06):
 *
 *   bun scripts/doug-texts-from-image.ts [--image ghcr.io/talosapp/talos:latest] [--out .doug-texts/texts.enc]
 *
 * The image is public, so it is read from its registry with an anonymous pull token, without Docker: the layer that
 * holds `/usr/local/share/talos/doug-team-texts.enc` (the Dockerfile's last stage) is small and near the end, so the
 * layers are read from the last one back, the large ones skipped. Only a sealed bundle is written; the image's plain
 * `.json`, when an image has one, is left where it is. Exits 1 with the reason when the image carries no sealed texts.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isSealedBundle } from "../packages/engine/src/doug-team/sealed-bundle";

const ROOT = resolve(import.meta.dir, "..");

/** Where the image keeps them (`BUNDLED_DOUG_TEAM_TEXTS_ENC`), as a path inside a layer. */
export const IN_LAYER = "usr/local/share/talos/doug-team-texts.enc";

/** Layers above this are the system's and the server's, never the texts' (a few MB). */
export const LARGEST_LAYER = 64 * 1024 * 1024;

const ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

export interface ImageRef {
  registry: string;
  repository: string;
  reference: string;
}

/** `ghcr.io/owner/name:tag` (or `@sha256:…`) in its parts; a name with no registry is refused. */
export function parseImage(image: string): ImageRef {
  const m = /^([^/]+\.[^/]+)\/([^:@]+)(?::([^@]+))?(?:@(sha256:[0-9a-f]{64}))?$/.exec(image.trim());
  if (!m) throw new Error(`not an image with its registry: ${image}`);
  return { registry: m[1] as string, repository: (m[2] as string).toLowerCase(), reference: m[4] ?? m[3] ?? "latest" };
}

interface Descriptor {
  digest: string;
  size: number;
  mediaType?: string;
  platform?: { os?: string; architecture?: string };
}

/** The Linux manifest of an index (any architecture carries the same texts), or null for a single manifest. */
export function linuxManifest(index: { manifests?: Descriptor[] }): string | null {
  if (!index.manifests) return null;
  const linux = index.manifests.find((m) => m.platform?.os === "linux");
  if (!linux) throw new Error("the image has no Linux manifest");
  return linux.digest;
}

/** The layers to look in, the last first, without the ones too large to be the texts'. */
export function layersToSearch(manifest: { layers?: Descriptor[] }): Descriptor[] {
  return [...(manifest.layers ?? [])].reverse().filter((l) => l.size <= LARGEST_LAYER);
}

async function pullToken(ref: ImageRef) {
  const res = await fetch(`https://${ref.registry}/token?scope=repository:${ref.repository}:pull`);
  if (!res.ok) throw new Error(`the registry gave no pull token (${res.status})`);
  return ((await res.json()) as { token: string }).token;
}

async function registry(ref: ImageRef, token: string, path: string, accept?: string) {
  const res = await fetch(`https://${ref.registry}/v2/${ref.repository}/${path}`, {
    headers: { authorization: `Bearer ${token}`, ...(accept ? { accept } : {}) },
  });
  if (!res.ok) throw new Error(`the registry answered ${res.status} for ${path}`);
  return res;
}

/** The sealed texts the image carries, or null when none of its layers has them. */
export async function sealedTextsOf(image: string): Promise<Uint8Array | null> {
  const ref = parseImage(image);
  const token = await pullToken(ref);
  let manifest = (await (await registry(ref, token, `manifests/${ref.reference}`, ACCEPT)).json()) as {
    manifests?: Descriptor[];
    layers?: Descriptor[];
  };
  const linux = linuxManifest(manifest);
  if (linux) manifest = (await (await registry(ref, token, `manifests/${linux}`, ACCEPT)).json()) as typeof manifest;
  const work = mkdtempSync(join(tmpdir(), "doug-texts-"));
  try {
    for (const layer of layersToSearch(manifest)) {
      const blob = join(work, "layer.tar.gz");
      writeFileSync(blob, new Uint8Array(await (await registry(ref, token, `blobs/${layer.digest}`)).arrayBuffer()));
      const listed = Bun.spawnSync(["tar", "-tzf", blob], { stdout: "pipe", stderr: "ignore" });
      if (!listed.success || !listed.stdout.toString().split("\n").includes(IN_LAYER)) continue;
      const out = join(work, "out");
      mkdirSync(out);
      const taken = Bun.spawnSync(["tar", "-xzf", blob, "-C", out, IN_LAYER], { stderr: "inherit" });
      if (!taken.success) throw new Error(`couldn't take ${IN_LAYER} out of ${layer.digest}`);
      return new Uint8Array(readFileSync(join(out, IN_LAYER)));
    }
    return null;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: { image: { type: "string" }, out: { type: "string" } },
  });
  const image = values.image ?? "ghcr.io/talosapp/talos:latest";
  const out = resolve(values.out ?? join(ROOT, ".doug-texts/texts.enc"));
  const bytes = await sealedTextsOf(image);
  if (!bytes) {
    console.error(`${image} carries no sealed Doug team texts (${IN_LAYER})`);
    process.exit(1);
  }
  if (!isSealedBundle(bytes)) {
    console.error(`${image}'s ${IN_LAYER} is not a sealed bundle`);
    process.exit(1);
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes, { mode: 0o600 });
  console.log(`${out}: the sealed Doug team texts of ${image} (${bytes.length} bytes)`);
}
