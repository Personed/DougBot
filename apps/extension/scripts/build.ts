/**
 * Builds the extension into `dist/` (load it unpacked at chrome://extensions), and with `--zip` packs
 * `dist/talos-extension-<version>.zip` for the Chrome Web Store (docs/adr/doug-0078-browser-extension.md).
 * The version is this package's; every script is bundled in, since Manifest V3 runs no code from elsewhere.
 */
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { deflateRawSync } from "node:zlib";

async function collectFiles(dir: string, root = dir): Promise<{ name: string; full: string }[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: { name: string; full: string }[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await collectFiles(full, root)));
    } else if (entry.isFile() && !entry.name.endsWith(".zip")) {
      out.push({ name: relative(root, full).split("\\").join("/"), full });
    }
  }
  return out;
}

/** Standard PKZIP writer (DEFLATE + CRC32) with zero external CLI dependencies. */
function buildZipArchive(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = new TextEncoder().encode(name);
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = Bun.hash.crc32(data) >>> 0;

    const local = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(local);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename
    lv.setUint16(8, 8, true); // DEFLATE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true); // fixed DOS date for reproducible zip
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressed.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(local, 30).set(nameBytes);

    localParts.push(new Uint8Array(local), compressed);

    const central = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(central);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 8, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressed.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(central, 46).set(nameBytes);

    centralParts.push(new Uint8Array(central));
    offset += 30 + nameBytes.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const all = [...localParts, ...centralParts, new Uint8Array(eocd)];
  const total = all.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of all) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

const here = join(import.meta.dir, "..");
const dist = join(here, "dist");
const pkg = (await Bun.file(join(here, "package.json")).json()) as { version: string };

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
const built = await Bun.build({
  entrypoints: ["background.ts", "panel.ts", "options.ts", "onboarding.ts", "mic.ts"].map((f) => join(here, "src", f)),
  outdir: dist,
  target: "browser",
  format: "esm",
  minify: true,
});
if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}
// Content scripts: page-status.js injected into any page via `chrome.scripting.executeScript`, x-replies.js registered
// on x.com once the person allows it (docs/adr/doug-0148-x-replies.md);
// bundled as a self-contained classic IIFE so it never depends on ESM imports inside a host page.
const pageStatus = await Bun.build({
  entrypoints: ["page-status.ts", "x-replies.ts"].map((f) => join(here, "src", "content", f)),
  outdir: dist,
  target: "browser",
  format: "iife",
  minify: true,
});
if (!pageStatus.success) {
  for (const log of pageStatus.logs) console.error(log);
  process.exit(1);
}
await cp(join(here, "static"), dist, { recursive: true });
// TALOS's identity tokens and faces, from the packages the app uses (no remote stylesheet in Manifest V3).
await cp(join(here, "../../packages/ui/src/styles/talos-tokens.css"), join(dist, "tokens.css"));
// The glass's fine grain (docs/adr/doug-0055-redesign-vidro.md), the same tile the app lays over its gradients.
await cp(join(here, "../../packages/ui/src/styles/vidro-grain.png"), join(dist, "vidro-grain.png"));
await mkdir(join(dist, "fonts"), { recursive: true });
const faces = join(here, "../web/node_modules/@fontsource-variable");
for (const [pkg, file] of <[string, string][]>[
  ["geist", "geist-latin-wght-normal.woff2"],
  ["geist", "geist-latin-ext-wght-normal.woff2"],
  ["space-grotesk", "space-grotesk-latin-wght-normal.woff2"],
  ["space-grotesk", "space-grotesk-latin-ext-wght-normal.woff2"],
]) {
  await cp(join(faces, pkg, "files", file), join(dist, "fonts", file));
}
// The faces' own license (SIL Open Font License), which travels with them.
for (const pkg of ["geist", "space-grotesk"])
  await cp(join(faces, pkg, "LICENSE"), join(dist, "fonts", `${pkg}-LICENSE.txt`));
const manifest = (await Bun.file(join(dist, "manifest.json")).json()) as Record<string, unknown>;
manifest.version = pkg.version;
await Bun.write(join(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

if (process.argv.includes("--zip")) {
  // The Chrome Web Store gives the extension its own key: the store package carries none,
  // while `dist/manifest.json` keeps `key` so unpacked testing still uses the fixed ID.
  const { key: _key, ...forStore } = manifest;
  const storeManifestBytes = new TextEncoder().encode(`${JSON.stringify(forStore, null, 2)}\n`);
  const files = await collectFiles(dist);
  const entries = await Promise.all(
    files.map(async (f) => ({
      name: f.name,
      data: f.name === "manifest.json" ? storeManifestBytes : new Uint8Array(await Bun.file(f.full).arrayBuffer()),
    })),
  );
  const zip = `talos-extension-${pkg.version}.zip`;
  await Bun.write(join(dist, zip), buildZipArchive(entries));
  console.log(`dist/${zip}`);
} else console.log("dist/");
