import { expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIDGE_KEY_ID, ELECTRON_PUBKEY_FILE, PUBKEY_FILE, parsePublicKey, verifyFile } from "../scripts/bridge-sig";

/** A minisign key pair and signer in the format `tauri signer sign` writes (prehashed, the .sig in base64). */
function keys() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const id = Buffer.from("82 42 AB 27 5B 2B 0F 7A".replaceAll(" ", ""), "hex");
  const pubkey = Buffer.from(
    `untrusted comment: minisign public key: ${BRIDGE_KEY_ID}\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n`,
  ).toString("base64");
  const sig = (data: Buffer, comment = "timestamp:1\tfile:x") => {
    const digest = createHash("blake2b512").update(data).digest();
    const signature = sign(null, digest, privateKey);
    const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
    const text =
      `untrusted comment: signature from tauri secret key\n` +
      `${Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64")}\n` +
      `trusted comment: ${comment}\n${global.toString("base64")}\n`;
    return Buffer.from(text).toString("base64");
  };
  return { pubkey, sig };
}

function file(content: string) {
  const path = join(mkdtempSync(join(tmpdir(), "bridge-sig-")), "TALOS_9.9.9_x64-setup.exe");
  writeFileSync(path, content);
  return path;
}

test("the repository's updater public key is the one every released Tauri build trusts", () => {
  expect(parsePublicKey(readFileSync(PUBKEY_FILE, "utf8")).id).toBe(BRIDGE_KEY_ID);
  expect(parsePublicKey(readFileSync(ELECTRON_PUBKEY_FILE, "utf8")).id).toBe("3DC4EBB760FB3A17");
});

test("a signature made the Tauri way verifies, and a changed file, comment, key or format does not", async () => {
  const { pubkey, sig } = keys();
  const path = file("installer bytes");
  const good = sig(Buffer.from("installer bytes"));
  await expect(verifyFile(path, good, readFileSync(ELECTRON_PUBKEY_FILE, "utf8"))).rejects.toThrow("not 3DC4");
  expect(await verifyFile(path, good, pubkey)).toBe("timestamp:1\tfile:x");
  await expect(verifyFile(file("other bytes"), good, pubkey)).rejects.toThrow("does not match the file");
  // The trusted comment is signed too: a swapped one fails.
  const text = Buffer.from(good, "base64").toString().replace("file:x", "file:y");
  await expect(verifyFile(path, Buffer.from(text).toString("base64"), pubkey)).rejects.toThrow("trusted comment");
  // Another key pair with the same key id still fails on the signature.
  await expect(verifyFile(path, good, keys().pubkey)).rejects.toThrow("does not match the file");
  await expect(verifyFile(path, "not a signature", pubkey)).rejects.toThrow();
});
