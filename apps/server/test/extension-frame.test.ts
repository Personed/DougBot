import { expect, test } from "bun:test";
import { extensionFrameCsp } from "../src/app";

// docs/adr/doug-0078-browser-extension.md: only the named extensions frame the app's pages; no site ever does.
test("the side panel's extensions, and nobody else, may frame the app", () => {
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const csp = extensionFrameCsp([id], false);
  expect(csp).toStartWith(`frame-ancestors chrome-extension://${id}; `);
  expect(csp?.split(";")[0]).not.toContain("https:");
  expect(csp).toContain("base-uri 'self'");
  expect(extensionFrameCsp([], false)).toBeNull();
  expect(extensionFrameCsp(undefined, false)).toBeNull();
  // Development: any extension loaded unpacked (its id comes from its folder).
  expect(extensionFrameCsp(undefined, true)).toStartWith("frame-ancestors chrome-extension:; ");
});

test("TALOS's own extension frames the app by default: the store's id and the one its manifest's key gives", async () => {
  const { TALOS_EXTENSION_ID, TALOS_STORE_EXTENSION_ID, envVars } = await import("@talos/config");
  expect(envVars.BROWSER_EXTENSION_IDS.schema.parse(undefined)).toEqual([TALOS_STORE_EXTENSION_ID, TALOS_EXTENSION_ID]);
  const manifest = (await Bun.file(new URL("../../extension/static/manifest.json", import.meta.url)).json()) as {
    key: string;
  };
  const digest = new Bun.CryptoHasher("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  const id = [...digest].map((c) => String.fromCharCode(97 + Number.parseInt(c, 16))).join("");
  expect(id).toBe(TALOS_EXTENSION_ID);
});
