import { describe, expect, test } from "bun:test";
import { legalLinkFor } from "../src/lib/legal-links";

const HERE = "https://talos.app";

describe("legalLinkFor", () => {
  test("a Portuguese app opens the Portuguese document, any other language the English one", () => {
    for (const language of ["pt-BR", "pt", "PT-br"])
      expect(legalLinkFor(`${HERE}/terms`, "terms", language, HERE)).toBe(`${HERE}/termos`);
    for (const language of ["en", "es", "de", "ja", undefined])
      expect(legalLinkFor(`${HERE}/termos`, "terms", language, HERE)).toBe(`${HERE}/terms`);
    expect(legalLinkFor(`${HERE}/privacy`, "privacy", "pt-BR", HERE)).toBe(`${HERE}/privacidade`);
    expect(legalLinkFor(`${HERE}/privacidade`, "privacy", "fr", HERE)).toBe(`${HERE}/privacy`);
  });

  test("a relative address stays relative", () => {
    expect(legalLinkFor("/terms", "terms", "pt-BR", HERE)).toBe("/termos");
  });

  test("a page elsewhere, or another path of this server, is left as the operator wrote it", () => {
    expect(legalLinkFor("https://example.com/terms", "terms", "pt-BR", HERE)).toBe("https://example.com/terms");
    expect(legalLinkFor(`${HERE}/legal/tos`, "terms", "pt-BR", HERE)).toBe(`${HERE}/legal/tos`);
    // The other document's path under the wrong kind is not ours to move.
    expect(legalLinkFor(`${HERE}/privacy`, "terms", "pt-BR", HERE)).toBe(`${HERE}/privacy`);
    expect(legalLinkFor("not a url", "terms", "pt-BR", HERE)).toBe("not a url");
  });
});
