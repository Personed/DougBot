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
