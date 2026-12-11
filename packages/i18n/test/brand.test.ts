import { describe, expect, test } from "bun:test";
import { BRAND_NAME, brandText, brandTree, STRINGS } from "../src";
import { KEPT_KEYS, UPSTREAM_NAME } from "../src/brand";
import { appDocsUrl, BRAND_SITE, DOWNLOAD_URL } from "../src/docs";
import { loadStrings } from "../src/load";
import { LOCALE_CODES } from "../src/locale";

/** Every string of a tree, with where it is. */
function leaves(node: unknown, path = ""): [string, string][] {
  if (typeof node === "string") return [[path, node]];
  if (!node || typeof node !== "object") return [];
  return Object.entries(node).flatMap(([key, value]) => leaves(value, path ? `${path}.${key}` : key));
}

/**
 * Where the original project's name stays (`KEPT_KEYS`): the license's attribution, and agentes.chat's own import card,
 * which names that product as the one the file comes from.
 */
const kept = (path: string) => [...KEPT_KEYS].some((key) => path.endsWith(key));

describe("this instance's name (TALOS)", () => {
  test("the product's name becomes ours, as a word", () => {
    expect(BRAND_NAME).toBe("TALOS");
    expect(brandText("Welcome to agentes.chat")).toBe("Welcome to TALOS");
    expect(brandText("agentes.chat is ready. Open agentes.chat.")).toBe("TALOS is ready. Open TALOS.");
    expect(brandText("o app do agentes.chat, e o agentes.chat Cloud")).toBe("o app do TALOS, e o TALOS Cloud");
    expect(brandText("agentes.chat's servers (agentes.chat)")).toBe("TALOS's servers (TALOS)");
    expect(brandText("“agentes.chat”: `agentes.chat`")).toBe("“TALOS”: `TALOS`");
    expect(brandText("agentes.chat\nagentes.chat")).toBe("TALOS\nTALOS");
    // The hyphenated name is a word too, and a hyphen that glues a noun on is a word a person reads (`agentes.chat-Server`).
    expect(brandText("Setting up agentes-chat ({{version}}) ...")).toBe("Setting up TALOS ({{version}}) ...");
    expect(brandText("{{host}} ist kein agentes.chat-Server.")).toBe("{{host}} ist kein TALOS-Server.");
    expect(brandText("Di mana agentes.chat-mu?")).toBe("Di mana TALOS-mu?");
  });

  test("an address stays as written: it has to keep working", () => {
    for (const address of [
      "https://agentes.chat/install",
      "https://agentes.chat",
      "curl -fsSL https://agentes.chat/install | sh",
      "ping@agentes.chat",
      "TALOS <ping@agentes.chat>",
      "app.agentes.chat",
      "https://app.agentes.chat/api/push-relay/v1",
      "/Applications/agentes.chat.app/Contents/MacOS/agentes-runner",
      "agentes.chat/docs/memory",
      "github.com/agentes-chat/agentes.chat/pull/148",
      "ghcr.io/agentes-chat/speech:latest",
      "notagentes.chat",
    ])
      expect(brandText(address)).toBe(address);
    expect(brandText("Write to help@agentes.chat about agentes.chat.")).toBe("Write to help@agentes.chat about TALOS.");
  });

  test("a tree of words is renamed whole, and one with nothing to rename comes back as it was", () => {
    const tree = { a: "agentes.chat", b: { c: ["on agentes.chat", 3, null], d: (n: number) => `${n}` }, e: "plain" };
    const out = brandTree(tree);
    expect(out.a).toBe("TALOS");
    expect(out.b.c).toEqual(["on TALOS", 3, null]);
    expect(out.b.d).toBe(tree.b.d);
    expect(out.e).toBe("plain");
    const same = { a: "TALOS", b: { c: ["https://agentes.chat/install"] } };
    expect(brandTree(same)).toBe(same);
  });

  test("no string of the apps names the original project, in any language, but where it is kept", () => {
    for (const code of LOCALE_CODES) {
      const named = leaves(STRINGS[code]).filter(([path, text]) => !kept(path) && brandText(text) !== text);
      expect({ code, named }).toEqual({ code, named: [] });
    }
  });

  test("the strings an app loads come under our name too", async () => {
    for (const code of LOCALE_CODES) {
      const named = leaves(await loadStrings[code]()).filter(([path, text]) => !kept(path) && brandText(text) !== text);
      expect({ code, named }).toEqual({ code, named: [] });
    }
  });

  test("the apps' help and download links stay on this instance's site", () => {
    expect(BRAND_SITE).toBe("https://talos.app");
    expect(appDocsUrl()).toBe("https://talos.app/docs");
    expect(appDocsUrl("memory")).toBe("https://talos.app/docs/memory");
    expect(appDocsUrl("computers", "folders")).toBe("https://talos.app/docs/computers#folders");
    expect(DOWNLOAD_URL).toBe("https://talos.app/download");
    for (const url of [appDocsUrl("wiki"), DOWNLOAD_URL]) expect(url).not.toContain(UPSTREAM_NAME);
  });
});
