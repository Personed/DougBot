/**
 * The bridge to the Tauri app (docs/adr/doug-0104-desktop-electron.md, "Self-update"): an installed Tauri app updates
 * itself only to a bundle signed with the minisign key built into it (key id `7A0F2B5B27AB4282`, public key in
 * `build/tauri-updater.pubkey`). The archived bridge uses `.sig`; the distinct Electron release identity uses
 * `.electron.sig` (doug-0190). This script checks each signature the way the Tauri updater would, before
 * anything is uploaded: the key id, the signature of the file (prehashed minisign, `ED`) and the signature of the
 * trusted comment.
 *
 *   bun scripts/bridge-sig.ts verify <file>...   (each `<file>.sig` beside it; the Tauri format: the .sig is base64)
 *   bun scripts/bridge-sig.ts key                prints the key id
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The key id every released build was signed with (the Tauri app's embedded `plugins.updater.pubkey`). */
export const BRIDGE_KEY_ID = "7A0F2B5B27AB4282";

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

const here = dirname(fileURLToPath(import.meta.url));
export const PUBKEY_FILE = join(here, "../build/tauri-updater.pubkey");
export const ELECTRON_PUBKEY_FILE = join(here, "../build/electron-release.pubkey");

export interface MinisignPublicKey {
  /** The key id as minisign prints it (the eight bytes, last first). */
  id: string;
  key: Buffer;
}

const keyIdOf = (bytes: Buffer) =>
  [...bytes]
    .reverse()
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();

/** The base64 text of a Tauri public key (`plugins.updater.pubkey`: base64 of minisign's two-line file), decoded. */
export function parsePublicKey(pubkey: string): MinisignPublicKey {
  const lines = Buffer.from(pubkey.trim(), "base64").toString("utf8").split(/\r?\n/);
  const raw = Buffer.from(lines[1] ?? "", "base64");
  if (raw.length !== 42 || raw.toString("latin1", 0, 2) !== "Ed") throw new Error("not a minisign public key");
  return { id: keyIdOf(raw.subarray(2, 10)), key: raw.subarray(10) };
}

interface ParsedSignature {
  prehashed: boolean;
  id: string;
  signature: Buffer;
  trustedComment: string;
  global: Buffer;
}

/** A `.sig` file as `tauri signer sign` writes it (base64 of minisign's four lines), or minisign's own four lines. */
export function parseSignature(text: string): ParsedSignature {
  const trimmed = text.trim();
  const plain = trimmed.startsWith("untrusted comment:") ? trimmed : Buffer.from(trimmed, "base64").toString("utf8");
  const lines = plain.split(/\r?\n/);
  const raw = Buffer.from(lines[1] ?? "", "base64");
  const trusted = lines[2] ?? "";
  if (raw.length !== 74 || !trusted.startsWith("trusted comment: ")) throw new Error("not a minisign signature");
  const algorithm = raw.toString("latin1", 0, 2);
  if (algorithm !== "Ed" && algorithm !== "ED") throw new Error(`unknown signature algorithm ${algorithm}`);
  const global = Buffer.from(lines[3] ?? "", "base64");
  if (global.length !== 64) throw new Error("the trusted comment is not signed");
  return {
    prehashed: algorithm === "ED",
    id: keyIdOf(raw.subarray(2, 10)),
    signature: raw.subarray(10),
    trustedComment: trusted.slice("trusted comment: ".length),
    global,
  };
}

const ed25519 = (key: Buffer) =>
  createPublicKey({ key: Buffer.concat([SPKI_ED25519, key]), format: "der", type: "spki" });

async function messageOf(path: string, prehashed: boolean): Promise<Buffer> {
  if (!prehashed) return readFileSync(path);
  const hash = createHash("blake2b512");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest();
}

/** Checks a file against its signature and the key like the Tauri updater: the key id, the file, the trusted comment. */
export async function verifyFile(path: string, signatureText: string, pubkey: string): Promise<string> {
  const key = parsePublicKey(pubkey);
  const sig = parseSignature(signatureText);
  if (sig.id !== key.id) throw new Error(`signed with key ${sig.id}, not ${key.id}`);
  const publicKey = ed25519(key.key);
  if (!verify(null, await messageOf(path, sig.prehashed), publicKey, sig.signature)) {
    throw new Error("the signature does not match the file");
  }
  const comment = Buffer.concat([sig.signature, Buffer.from(sig.trustedComment, "utf8")]);
  if (!verify(null, comment, publicKey, sig.global)) throw new Error("the trusted comment's signature does not match");
  return sig.trustedComment;
}

if (import.meta.main) {
  const [command, ...files] = process.argv.slice(2);
  const electron = command === "verify-electron";
  const pubkey = readFileSync(electron ? ELECTRON_PUBKEY_FILE : PUBKEY_FILE, "utf8");
  const suffix = electron ? ".electron.sig" : ".sig";
  if (command === "key") {
    console.log(parsePublicKey(pubkey).id);
  } else if ((command === "verify" || electron) && files.length > 0) {
    let failed = 0;
    for (const file of files) {
      try {
        const comment = await verifyFile(file, readFileSync(`${file}${suffix}`, "utf8"), pubkey);
        console.log(`ok   ${file}  (${comment})`);
      } catch (error) {
        failed += 1;
        console.error(`FAIL ${file}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (failed > 0) process.exit(1);
  } else {
    console.error("usage: bridge-sig.ts verify|verify-electron <file>... | key");
    process.exit(2);
  }
}
