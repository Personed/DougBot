import { expect, test } from "bun:test";
import { refreshEntry } from "../scripts/refresh-feed";

const FEED = `version: 0.8.20
files:
  - url: TALOS_0.8.20_universal.zip
    sha512: zip==
    size: 10
  - url: TALOS_0.8.20_universal.dmg
    sha512: old==
    size: 20
path: TALOS_0.8.20_universal.zip
sha512: zip==
`;

test("only the stapled .dmg's own digest and size change", () => {
  expect(refreshEntry(FEED, "TALOS_0.8.20_universal.dmg", "new==", 25)).toBe(
    FEED.replace("sha512: old==", "sha512: new==").replace("size: 20", "size: 25"),
  );
});

test("a file the manifest doesn't list is an error", () => {
  expect(() => refreshEntry(FEED, "Other.dmg", "x", 1)).toThrow("not in the manifest");
});

const SPLIT_FEED = `version: 0.9.0
files:
  - url: DougBot_0.9.0_x64.zip
    sha512: x64zip==
    size: 11
  - url: DougBot_0.9.0_arm64.zip
    sha512: armzip==
    size: 12
  - url: DougBot_0.9.0_x64.dmg
    sha512: x64old==
    size: 21
  - url: DougBot_0.9.0_arm64.dmg
    sha512: armold==
    size: 22
path: DougBot_0.9.0_x64.zip
sha512: x64zip==
`;

test("multi-arch macOS feed refreshes each .dmg entry independently", () => {
  const once = refreshEntry(SPLIT_FEED, "DougBot_0.9.0_arm64.dmg", "armnew==", 32);
  const both = refreshEntry(once, "DougBot_0.9.0_x64.dmg", "x64new==", 31);
  expect(both).toContain("url: DougBot_0.9.0_arm64.dmg\n    sha512: armnew==\n    size: 32");
  expect(both).toContain("url: DougBot_0.9.0_x64.dmg\n    sha512: x64new==\n    size: 31");
  expect(both).toContain("sha512: armzip==");
  expect(both).toContain("sha512: x64zip==");
});
