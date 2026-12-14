import { expect, test } from "bun:test";
import { join } from "node:path";
import { FEED_URL } from "../electron/main/updater";

const desktop = join(import.meta.dir, "..");
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** The minisign key id inside a Tauri updater public key (base64 of "untrusted comment: minisign public key: <ID>\n<key>"). */
const keyId = (pubkey: string) =>
  Buffer.from(pubkey, "base64")
    .toString()
    .match(/public key: (\w+)/)?.[1];

test("the Tauri-to-Electron bridge keeps the key every released 0.8.4–0.8.19 build trusts (doug-0113)", async () => {
  const pubkey = (await Bun.file(join(desktop, "build/tauri-updater.pubkey")).text()).trim();
  expect(keyId(pubkey)).toBe("7A0F2B5B27AB4282");
});

test("Electron packaging identity, version, and update feed match the release channel", async () => {
  const pkg = (await Bun.file(join(desktop, "package.json")).json()) as {
    version: string;
    author?: { name?: string };
  };
  expect(pkg.version).toMatch(SEMVER);
  expect(pkg.author?.name).toBe("TALOS");

  const config = Bun.YAML.parse(await Bun.file(join(desktop, "electron-builder.yml")).text()) as {
    appId: string;
    productName: string;
    publish: { url: string };
  };
  expect(config.appId).toBe("app.talos.desktop");
  expect(config.productName).toBe("TALOS");
  expect(config.publish.url).toBe(FEED_URL);
});
